/**
 * ==========================================================================
 * PIKKO AI — MAIN AI MANAGER (ai-manager.js)
 * Central AI Orchestration Layer for Multi-Provider Routing, Failover,
 * Context Preparation, Request Deadlines, and Normalized Responses.
 * ==========================================================================
 */

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.AiManager = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    // --------------------------------------------------------------------------
    // Default Configuration
    // --------------------------------------------------------------------------
    const DEFAULT_CONFIG = {
        providerOrder: ['Gemini', 'Groq', 'Cerebras', 'Mistral'],
        overallTimeoutMs: 28000,
        providerTimeouts: {
            Gemini: 12000,
            Groq: 10000,
            Cerebras: 10000,
            Mistral: 10000
        },
        maxHistoryTurns: 12,
        maxCharsPerTurn: 2000,
        maxMediaSizeBytes: 4 * 1024 * 1024 // 4MB
    };

    let activeConfig = Object.assign({}, DEFAULT_CONFIG);
    let tokenResolver = null;
    let externalDiagnosticLogger = null;
    const registeredAdapters = {};

    function normalizeProviderName(name) {
        if (!name) return 'Unknown';
        const lower = String(name).toLowerCase();
        if (lower === 'gemini') return 'Gemini';
        if (lower === 'groq') return 'Groq';
        if (lower === 'cerebras') return 'Cerebras';
        if (lower === 'mistral') return 'Mistral';
        return name;
    }

    // --------------------------------------------------------------------------
    // Security & Redaction Helpers
    // --------------------------------------------------------------------------
    function redactSecrets(text) {
        return String(text || '')
            .replace(/([?&]key=)[^&\s]+/gi, '$1***')
            .replace(/AIza[\w-]+/g, '***')
            .replace(/gsk_[\w]+/gi, 'gsk_***')
            .replace(/csk-[\w]+/gi, 'csk-***')
            .replace(/Bearer\s+[\w.-]+/gi, 'Bearer ***')
            .replace(/x-goog-api-key['"]?\s*:\s*['"]?[^'",\s}]+/gi, 'x-goog-api-key: ***');
    }

    function classifyError(status, err) {
        if (status === 401 || status === 403) return 'auth_error';
        if (status === 429) return 'rate_limit';
        if (status === 408) return 'timeout';
        if (status === 400 || status === 404) return 'bad_request';
        if (status === 503) return 'service_unavailable';
        if (status >= 500 && status < 600) return 'server_error';
        if (status === 0) return 'network_error';
        if (err && (err.name === 'AbortError' || String(err).includes('aborted'))) return 'timeout';
        return 'unknown_error';
    }

    function isRetryableError(status, category) {
        return status === 503 || status === 429 || status === 408 || category === 'service_unavailable' || category === 'rate_limit' || category === 'network_error';
    }

    function logDiagnostic(data) {
        const payload = Object.assign({
            timestamp: new Date().toISOString()
        }, data);

        if (payload.error) {
            payload.error = redactSecrets(payload.error);
        }

        if (typeof externalDiagnosticLogger === 'function') {
            try {
                externalDiagnosticLogger(payload);
            } catch (_) {}
        } else if (typeof console !== 'undefined' && console.warn) {
            console.warn('[AI Manager Diagnostic]', payload);
        }
    }

    // --------------------------------------------------------------------------
    // Key Retrieval & Validation
    // --------------------------------------------------------------------------
    function getApiKey(provider) {
        const p = normalizeProviderName(provider);
        const keyMap = {
            Gemini: 'nizhal_gemini_key',
            Groq: 'nizhal_groq_key',
            Cerebras: 'nizhal_cerebras_key',
            Mistral: 'nizhal_mistral_key'
        };

        const keyName = keyMap[p];
        if (!keyName) return null;

        if (typeof tokenResolver === 'function') {
            try {
                const token = tokenResolver(keyName);
                if (token && typeof token === 'string' && token.trim()) return token.trim();
            } catch (_) {}
        }

        if (typeof localStorage !== 'undefined') {
            try {
                const item = localStorage.getItem(keyName);
                if (item && typeof item === 'string' && item.trim()) return item.trim();
            } catch (_) {}
        }

        return null;
    }

    function validateApiKey(provider, key) {
        const p = normalizeProviderName(provider);
        if (!key || typeof key !== 'string' || !key.trim()) {
            return { valid: false, error: 'API key is missing' };
        }
        if (p === 'Gemini') {
            if (key.startsWith('AQ.')) {
                return {
                    valid: false,
                    error: 'Gemini API key starts with AQ. Key must start with AIzaSy from Google AI Studio.'
                };
            }
        }
        return { valid: true };
    }

    function hasConfiguredKey(provider) {
        const key = getApiKey(provider);
        return validateApiKey(provider, key).valid;
    }

    function getConfiguredProviders() {
        return activeConfig.providerOrder.filter(provider => hasConfiguredKey(provider));
    }

    // --------------------------------------------------------------------------
    // Media & Payload Validation
    // --------------------------------------------------------------------------
    const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

    function validateMediaAttachment(media) {
        if (!media) return { valid: true };

        if (media.size && media.size > activeConfig.maxMediaSizeBytes) {
            return {
                valid: false,
                error: 'File size (' + (media.size / (1024 * 1024)).toFixed(1) + 'MB) exceeds maximum 4MB limit for browser AI requests.'
            };
        }

        if (media.type && !ALLOWED_IMAGE_TYPES.includes(media.type) && !media.type.startsWith('video/')) {
            return {
                valid: false,
                error: 'Unsupported media format (' + media.type + '). Please upload a JPEG, PNG, WEBP, or GIF image.'
            };
        }

        return { valid: true };
    }

    // --------------------------------------------------------------------------
    // Context & History Formatting
    // --------------------------------------------------------------------------
    function prepareGeminiContents(historyList, currentParts) {
        const contents = [];
        const past = (historyList || []).slice(0, -1).slice(-activeConfig.maxHistoryTurns);

        for (const msg of past) {
            if (!msg || !msg.text) continue;
            const role = msg.sender === 'user' ? 'user' : 'model';
            const trimmed = String(msg.text).trim().slice(0, activeConfig.maxCharsPerTurn);
            if (!trimmed) continue;

            if (contents.length === 0 && role === 'model') {
                continue; // Gemini conversation cannot start with model turn
            }

            const last = contents[contents.length - 1];
            if (last && last.role === role) {
                last.parts[0].text += '\n' + trimmed;
            } else {
                contents.push({ role, parts: [{ text: trimmed }] });
            }
        }

        if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
            contents.pop(); // Avoid consecutive user turns
        }

        contents.push({ role: 'user', parts: currentParts });
        return contents;
    }

    function prepareOpenAiMessages(historyList, userText, systemPromptText = '') {
        const messages = [];
        if (systemPromptText) {
            messages.push({ role: 'system', content: String(systemPromptText) });
        }

        const past = (historyList || []).slice(0, -1).slice(-activeConfig.maxHistoryTurns);
        for (const msg of past) {
            if (!msg || !msg.text) continue;
            const role = msg.sender === 'user' ? 'user' : 'assistant';
            const trimmed = String(msg.text).trim().slice(0, activeConfig.maxCharsPerTurn);
            if (!trimmed) continue;

            const last = messages[messages.length - 1];
            if (last && last.role === role && last.role !== 'system') {
                last.content += '\n' + trimmed;
            } else {
                messages.push({ role, content: trimmed });
            }
        }

        if (messages.length > 1 && messages[messages.length - 1].role === 'user') {
            messages.pop();
        }

        messages.push({ role: 'user', content: String(userText || '') });
        return messages;
    }

    // --------------------------------------------------------------------------
    // Normalized Response Factory
    // --------------------------------------------------------------------------
    function createNormalizedResponse({
        success,
        text,
        provider = 'none',
        model = 'none',
        errorCode = null,
        status = 0,
        retryable = false,
        requestId = '',
        attempted = [],
        functionCall = null,
        rawParts = null
    }) {
        return {
            success: Boolean(success),
            text: String(text || ''),
            provider: normalizeProviderName(provider),
            model: String(model),
            errorCode: errorCode,
            status: Number(status) || 0,
            retryable: Boolean(retryable),
            requestId: String(requestId),
            attempted: Array.isArray(attempted) ? attempted : [],
            functionCall: functionCall || null,
            rawParts: rawParts || null
        };
    }

    // --------------------------------------------------------------------------
    // Provider Adapter Registration
    // --------------------------------------------------------------------------
    function registerAdapter(providerName, adapterFn) {
        if (typeof adapterFn !== 'function') {
            throw new Error('Adapter for ' + providerName + ' must be a function');
        }
        const p = normalizeProviderName(providerName);
        registeredAdapters[p] = adapterFn;
    }

    // --------------------------------------------------------------------------
    // Orchestration & Execution Engine
    // --------------------------------------------------------------------------
    async function execute(requestBody, options = {}) {
        const requestId = 'req-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
        const parentSignal = options.parentSignal || null;
        const overallTimeoutMs = options.overallTimeoutMs || activeConfig.overallTimeoutMs;

        // Overall AbortController for bounded request execution
        const overallController = new AbortController();
        const overallTimeoutId = setTimeout(() => {
            logDiagnostic({ requestId, provider: 'orchestrator', status: 408, category: 'timeout', error: 'Overall request deadline (' + overallTimeoutMs + 'ms) reached' });
            overallController.abort();
        }, overallTimeoutMs);

        let abortListener = null;
        if (parentSignal) {
            if (parentSignal.aborted) overallController.abort();
            else {
                abortListener = () => overallController.abort();
                parentSignal.addEventListener('abort', abortListener, { once: true });
            }
        }

        try {
            return await runOrchestrationLoop(requestBody, requestId, overallController.signal, options);
        } finally {
            clearTimeout(overallTimeoutId);
            if (parentSignal && abortListener) {
                parentSignal.removeEventListener('abort', abortListener);
            }
        }
    }

    async function runOrchestrationLoop(requestBody, requestId, signal, options) {
        const attemptedProviders = [];
        const configuredProviders = getConfiguredProviders();

        // 1. Guard: Missing Keys
        if (configuredProviders.length === 0) {
            const geminiKey = getApiKey('Gemini');
            if (geminiKey && geminiKey.startsWith('AQ.')) {
                return createNormalizedResponse({
                    success: false,
                    text: '⚠️ Thappaana Gemini Key! Gemini keys must start with AIzaSy from Google AI Studio. Settings-la sariyaana key podunga.',
                    errorCode: 'auth_error',
                    status: 401,
                    retryable: false,
                    requestId,
                    attempted: []
                });
            }

            return createNormalizedResponse({
                success: false,
                text: '⚠️ API Key illa! Settings-la poi unga Gemini allathu Groq API Key-a paste panni Save kudunga.',
                errorCode: 'auth_error',
                status: 401,
                retryable: false,
                requestId,
                attempted: []
            });
        }

        // 2. Validate multi-modal input
        const contents = requestBody.contents || [];
        const hasMedia = contents.some(c => c.parts && c.parts.some(p => p.inlineData));
        const systemInstructionText = requestBody.systemInstruction?.parts?.[0]?.text || '';
        const generationConfig = requestBody.generationConfig || {};
        const tools = requestBody.tools || null;

        // Extract raw query text for OpenAI compatible adapters
        const userTurn = contents.find(c => c.role === 'user');
        const userText = (userTurn?.parts || []).map(p => p.text).filter(Boolean).join('\n') || '';

        const providerOrder = (options.providerOrder || activeConfig.providerOrder).map(normalizeProviderName);
        let lastErrorCategory = 'unknown_error';
        let lastStatus = 0;

        for (const provider of providerOrder) {
            if (signal.aborted) break;

            // Skip unconfigured providers
            if (!hasConfiguredKey(provider)) {
                continue;
            }

            // Verify provider adapter exists
            const adapter = registeredAdapters[provider];
            if (typeof adapter !== 'function') {
                logDiagnostic({ requestId, provider, status: 0, category: 'internal_error', error: 'No adapter registered for provider: ' + provider });
                continue;
            }

            // If request has media and provider is text-only, skip provider
            if (hasMedia && provider !== 'Gemini') {
                attemptedProviders.push({
                    provider,
                    model: 'text-only',
                    status: 415,
                    category: 'unsupported_media',
                    retries: 0
                });
                continue;
            }

            const apiKey = getApiKey(provider);

            let res = null;
            let retried = 0;

            try {
                res = await adapter({
                    provider,
                    apiKey,
                    contents,
                    userText,
                    systemInstructionText,
                    generationConfig,
                    tools,
                    requestId,
                    signal
                });
            } catch (err) {
                const isTimeout = err.name === 'AbortError' || signal.aborted;
                res = {
                    success: false,
                    status: isTimeout ? 408 : 0,
                    category: isTimeout ? 'timeout' : 'network_error',
                    error: redactSecrets(err.message || String(err)),
                    model: 'unknown'
                };
            }

            // If adapter handled its own retries, grab retries if reported
            if (res && typeof res.retries === 'number') {
                retried = res.retries;
            }

            // Success path: validate and normalize
            if (res && res.success && (res.text || res.functionCall)) {
                logDiagnostic({
                    requestId,
                    provider,
                    model: res.model || provider,
                    status: 200,
                    category: 'success'
                });

                return createNormalizedResponse({
                    success: true,
                    text: res.text,
                    provider,
                    model: res.model || provider,
                    errorCode: null,
                    status: 200,
                    retryable: false,
                    requestId,
                    attempted: attemptedProviders,
                    functionCall: res.functionCall || null,
                    rawParts: res.rawParts || null
                });
            }

            // Failure recording
            lastStatus = res ? res.status : 0;
            lastErrorCategory = res ? (res.category || classifyError(lastStatus, res.error)) : 'unknown_error';

            attemptedProviders.push({
                provider,
                model: res?.model || provider,
                status: lastStatus,
                category: lastErrorCategory,
                retries: retried
            });

            logDiagnostic({
                requestId,
                provider,
                model: res?.model || provider,
                status: lastStatus,
                category: lastErrorCategory,
                error: res?.error
            });

            // Do not attempt remaining fallback providers if request itself was malformed (400)
            if (lastStatus === 400) {
                break;
            }
        }

        // 3. Fallback Failure Report
        if (signal.aborted) {
            lastErrorCategory = 'timeout';
            lastStatus = 408;
        }

        const attemptedSummary = attemptedProviders.map(p => {
            const retryNote = p.retries > 0 ? (' (retried ' + p.retries + 'x)') : '';
            return p.provider + ' [HTTP ' + (p.status || 'ERR') + ' ' + (p.category || 'unknown') + retryNote + ']';
        }).join(', ');

        const unconfigured = activeConfig.providerOrder.filter(p => !hasConfiguredKey(p));
        const unconfiguredNote = unconfigured.length > 0 ? ('\n(Not configured in Settings: ' + unconfigured.join(', ') + ')') : '';

        let userMsg = '';
        if (hasMedia && attemptedProviders.some(p => p.category === 'unsupported_media')) {
            userMsg = '⚠️ Multi-modal image analysis failed on Gemini. Multi-modal inputs are only supported by Gemini.';
        } else if (lastErrorCategory === 'service_unavailable' || lastErrorCategory === 'server_error') {
            userMsg = '⚠️ AI Service Unavailable (HTTP 503). Google Gemini servers are overloaded.\nAttempted: ' + (attemptedSummary || 'Gemini') + '.' + unconfiguredNote + '\nTip: Configure a Groq or Cerebras API key in Settings for instant automatic fallback.';
        } else if (lastErrorCategory === 'auth_error') {
            userMsg = '⚠️ Authentication Error (HTTP 401/403). API key is invalid or unauthorized.\nAttempted: ' + (attemptedSummary || 'API Key') + '.\nSettings-la sariyaana API key podunga.';
        } else if (lastErrorCategory === 'rate_limit') {
            userMsg = '⚠️ Rate limit reach aayiduchu (Quota exceeded / 429).\nAttempted: ' + attemptedSummary + '.\nKonjam neram kazhichu try pannunga.';
        } else if (lastErrorCategory === 'timeout') {
            userMsg = '⚠️ AI Request timed out.\nAttempted: ' + (attemptedSummary || 'AI Gateway') + '.\nInternet connection check panni thirumba try pannunga.';
        } else if (lastStatus === 404) {
            userMsg = '⚠️ AI Model not available (HTTP 404). Selected model is not accessible with this API account.\nAttempted: ' + (attemptedSummary || 'Gemini') + '.' + unconfiguredNote;
        } else if (lastErrorCategory === 'bad_request') {
            userMsg = '⚠️ Request format thavaraaga irukku (Bad Request).\nAttempted: ' + attemptedSummary + '.';
        } else {
            userMsg = '⚠️ Ella AI models-um busy-ah irukku.\nAttempted: ' + (attemptedSummary || 'Providers') + '.' + unconfiguredNote;
        }

        return createNormalizedResponse({
            success: false,
            text: userMsg,
            provider: attemptedProviders[attemptedProviders.length - 1]?.provider || 'none',
            model: attemptedProviders[attemptedProviders.length - 1]?.model || 'none',
            errorCode: lastErrorCategory,
            status: lastStatus,
            retryable: isRetryableError(lastStatus, lastErrorCategory),
            requestId,
            attempted: attemptedProviders
        });
    }

    // --------------------------------------------------------------------------
    // Public API Interface
    // --------------------------------------------------------------------------
    return {
        init: function (options = {}) {
            if (typeof options.getAppToken === 'function') tokenResolver = options.getAppToken;
            if (typeof options.logger === 'function') externalDiagnosticLogger = options.logger;
            if (options.providerOrder && Array.isArray(options.providerOrder)) {
                activeConfig.providerOrder = options.providerOrder.map(normalizeProviderName);
            }
        },
        getConfig: function () {
            return Object.assign({}, activeConfig);
        },
        setConfig: function (newConfig) {
            activeConfig = Object.assign({}, activeConfig, newConfig);
        },
        getProviderOrder: function () {
            return activeConfig.providerOrder.slice();
        },
        setProviderOrder: function (order) {
            if (Array.isArray(order) && order.length > 0) {
                activeConfig.providerOrder = order.map(normalizeProviderName);
            }
        },
        registerAdapter,
        hasConfiguredKey,
        getConfiguredProviders,
        validateMediaAttachment,
        prepareGeminiContents,
        prepareOpenAiMessages,
        execute,
        redactSecrets,
        classifyError,
        createNormalizedResponse
    };
}));
