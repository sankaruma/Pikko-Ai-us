const MODEL_CACHE_TTL = 24 * 60 * 60 * 1000;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMIT = 30;
const REQUEST_TIMEOUT_MS = 5 * 1000;
const GEMINI_DEADLINE_MS = 12 * 1000;
const PROVIDER_DEADLINE_MS = 6 * 1000;
const FUNCTION_BUDGET_MS = 25 * 1000;
let geminiModelCache = { models: [], fetchedAt: 0 };
const ipHits = new Map();

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-App-Token',
    'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

function jsonResponse(body, status = 200) {
    return {
        statusCode: status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    };
}

function modelId(name) {
    return String(name || '').replace(/^models\//, '');
}

function sortModels(models) {
    return models.sort((a, b) => {
        const aVersion = Number((a.match(/gemini-(\d+(?:\.\d+)?)/i) || [0, '0'])[1]);
        const bVersion = Number((b.match(/gemini-(\d+(?:\.\d+)?)/i) || [0, '0'])[1]);
        if (aVersion !== bVersion) return bVersion - aVersion;
        const aPreview = /preview|experimental|exp/i.test(a);
        const bPreview = /preview|experimental|exp/i.test(b);
        if (aPreview !== bPreview) return aPreview ? 1 : -1;
        return a.localeCompare(b);
    });
}

async function getGeminiModels(timeoutMs = REQUEST_TIMEOUT_MS) {
    if (geminiModelCache.models.length && Date.now() - geminiModelCache.fetchedAt < MODEL_CACHE_TTL) {
        return geminiModelCache.models;
    }

    const fallback = ['gemini-3.8-flash', 'gemini-2.5-flash'];
    try {
        const response = await fetchWithTimeout('https://generativelanguage.googleapis.com/v1beta/models', {
            method: 'GET',
            headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY }
        }, timeoutMs);
        const data = await response.json();
        if (!response.ok) throw new Error(`Gemini model listing failed (${response.status})`);
        const excluded = /image|audio|tts|live|embedding|thinking/i;
        const stableModels = (data.models || [])
            .filter(model => model && model.name && model.supportedGenerationMethods?.includes('generateContent'))
            .map(model => modelId(model.name))
            .filter(name => /flash/i.test(name) && !excluded.test(name) && !/preview|experimental|exp|omni/i.test(name))
            .filter(name => name !== 'gemini-flash-latest');
        const models = [...sortModels(stableModels).slice(0, 2), ...fallback];
        geminiModelCache = { models, fetchedAt: Date.now() };
        return models;
    } catch (error) {
        console.warn('[AI Proxy] Gemini discovery failed:', error.message);
        return fallback;
    }
}

async function fetchWithTimeout(url, options, timeoutMs = REQUEST_TIMEOUT_MS) {
    if (timeoutMs <= 0) throw new Error('function_timeout');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } catch (error) {
        if (error.name === 'AbortError') throw new Error('provider_timeout');
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

function textMessages(messages, systemInstruction) {
    const result = [];
    if (systemInstruction) result.push({ role: 'system', content: systemInstruction });
    for (const message of Array.isArray(messages) ? messages : []) {
        const content = Array.isArray(message.content)
            ? message.content.filter(part => part.type === 'text').map(part => part.text).join('\n')
            : message.content || '';
        result.push({ role: message.role === 'model' ? 'assistant' : message.role, content });
    }
    return result;
}

function geminiContents(messages) {
    return (Array.isArray(messages) ? messages : []).map(message => ({
        role: message.role === 'assistant' ? 'model' : message.role,
        parts: Array.isArray(message.content)
            ? message.content.map(part => part.type === 'image_url'
                ? { inlineData: { mimeType: part.image_url.url.match(/^data:([^;]+);/)?.[1] || 'image/jpeg', data: part.image_url.url.split(',')[1] } }
                : { text: part.text || '' })
            : [{ text: message.content || '' }]
    }));
}

async function providerFetch(url, apiKey, body, timeoutMs = REQUEST_TIMEOUT_MS) {
    const response = await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body)
    }, timeoutMs);
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(`provider_${response.status}`), { status: response.status });
    return data;
}

async function callGemini(input, deadline) {
    if (!process.env.GEMINI_API_KEY) throw Object.assign(new Error('missing_gemini_key'), { detail: 'missing_gemini_key: GEMINI_API_KEY is not set in Netlify environment variables' });
    let lastDetail = 'gemini_no_models_available';
    const models = ['gemini-3.8-flash', 'gemini-2.5-flash'];
    const contents = geminiContents(input.messages);
    for (const model of models) {
        if (Date.now() >= deadline) break;
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
        try {
            const response = await fetchWithTimeout(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-goog-api-key': process.env.GEMINI_API_KEY
                },
                body: JSON.stringify({
                    contents,
                    systemInstruction: input.systemInstruction ? { parts: [{ text: input.systemInstruction }] } : undefined,
                    generationConfig: input.generationConfig,
                    tools: input.tools
                })
            }, Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now()));
            const data = await response.json();
            if (!response.ok) {
                lastDetail = `gemini_${response.status} (model: ${model}): ${data?.error?.message || 'unknown error'}`;
                if (response.status === 404) continue;
                throw Object.assign(new Error(`gemini_${response.status}`), { status: response.status, detail: lastDetail });
            }
            const parts = data.candidates?.[0]?.content?.parts || [];
            const functionCall = parts.find(part => part.functionCall)?.functionCall || null;
            const text = parts.map(part => part.text).filter(Boolean).join('\n');
            if (text || functionCall) return { text, functionCall, provider: 'gemini', model };
            lastDetail = `gemini_empty_response (model: ${model})`;
        } catch (error) {
            if (error.status === 404) continue;
            lastDetail = error.detail || `gemini_error (model: ${model}): ${error.message}`;
            console.warn('[AI Proxy] Gemini model failed:', model, error.message);
        }
    }
    throw Object.assign(new Error('gemini_failed'), { detail: lastDetail });
}

async function callOpenAIProvider(name, url, apiKey, model, input, deadline) {
    if (!apiKey) throw new Error(`missing_${name}_key`);
    const response = await providerFetch(url, apiKey, {
        model,
        messages: textMessages(input.messages, input.systemInstruction),
        temperature: input.generationConfig?.temperature,
        max_tokens: input.generationConfig?.maxOutputTokens
    }, Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now()));
    const text = response.choices?.[0]?.message?.content;
    if (!text) throw new Error(`${name}_empty_response`);
    return { text, provider: name, model };
}

async function callCloudflare(input, deadline) {
    if (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID) throw new Error('missing_cloudflare_config');
    const model = '@cf/meta/llama-3.1-8b-instruct';
    const prompt = textMessages(input.messages, input.systemInstruction)
        .map(message => `${message.role}: ${message.content}`).join('\n');
    const response = await providerFetch(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(process.env.CLOUDFLARE_ACCOUNT_ID)}/ai/run/${model}`,
        process.env.CLOUDFLARE_API_TOKEN,
        { prompt },
        Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now())
    );
    const text = response.result?.response;
    if (!text) throw new Error('cloudflare_empty_response');
    return { text, provider: 'cloudflare', model };
}

function clientIp(event) {
    return event.headers?.['x-nf-client-connection-ip'] || event.headers?.['client-ip'] || 'unknown';
}

exports.handler = async (event) => {
    if (event.httpMethod === 'OPTIONS') return jsonResponse({}, 204);
    if (event.httpMethod !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405);
    const rawServerToken = process.env.APP_TOKEN;
    const rawClientToken = event.headers?.['x-app-token'];
    const serverToken = typeof rawServerToken === 'string' ? rawServerToken.trim() : '';
    const clientToken = typeof rawClientToken === 'string' ? rawClientToken.trim() : '';
    console.log('[AI Proxy] App token diagnostics:', {
        headerName: 'x-app-token',
        receivedTokenLength: typeof rawClientToken === 'string' ? rawClientToken.length : 0,
        configuredTokenLength: typeof rawServerToken === 'string' ? rawServerToken.length : 0,
        trimmedReceivedTokenLength: clientToken.length,
        trimmedConfiguredTokenLength: serverToken.length,
        strictlyEqualAfterTrim: clientToken === serverToken
    });
    if (!serverToken) {
        return jsonResponse({ error: 'bad_app_token', reason: 'server_token_not_set' }, 401);
    }
    if (!clientToken) {
        return jsonResponse({ error: 'bad_app_token', reason: 'client_token_missing' }, 401);
    }
    if (clientToken !== serverToken) {
        return jsonResponse({ error: 'bad_app_token', reason: 'token_mismatch' }, 401);
    }

    const now = Date.now();
    const ip = clientIp(event);
    const recentHits = (ipHits.get(ip) || []).filter(time => now - time < RATE_WINDOW_MS);
    if (recentHits.length >= RATE_LIMIT) return jsonResponse({ error: 'rate_limited' }, 429);
    recentHits.push(now);
    ipHits.set(ip, recentHits);

    let input;
    try {
        input = JSON.parse(event.body || '{}');
    } catch (error) {
        return jsonResponse({ error: 'invalid_json' }, 400);
    }

    const hasImage = JSON.stringify(input.messages || []).includes('image_url');
    const functionDeadline = Date.now() + FUNCTION_BUDGET_MS;
    const providers = [
        { name: 'Gemini', deadlineMs: GEMINI_DEADLINE_MS, call: deadline => callGemini(input, deadline) },
        ...(hasImage ? [] : [
            { name: 'Groq', deadlineMs: PROVIDER_DEADLINE_MS, call: deadline => callOpenAIProvider('groq', 'https://api.groq.com/openai/v1/chat/completions', process.env.GROQ_API_KEY, 'llama-3.3-70b-versatile', input, deadline) },
            { name: 'Cerebras', deadlineMs: PROVIDER_DEADLINE_MS, call: deadline => callOpenAIProvider('cerebras', 'https://api.cerebras.ai/v1/chat/completions', process.env.CEREBRAS_API_KEY, 'qwen-3.8-27b', input, deadline) },
            { name: 'Mistral', deadlineMs: PROVIDER_DEADLINE_MS, call: deadline => callOpenAIProvider('mistral', 'https://api.mistral.ai/v1/chat/completions', process.env.MISTRAL_API_KEY, 'mistral-small-latest', input, deadline) },
            { name: 'Cloudflare', deadlineMs: PROVIDER_DEADLINE_MS, call: deadline => callCloudflare(input, deadline) }
        ])
    ];

    const providerErrors = [];
    for (const provider of providers) {
        console.log(`[AI Proxy] Trying ${provider.name}...`);
        if (Date.now() >= functionDeadline) {
            const error = new Error('function_timeout');
            console.warn(`[AI Proxy] ${provider.name} failed:`, error.message);
            providerErrors.push(error.message);
            break;
        }
        try {
            const providerDeadline = Math.min(functionDeadline, Date.now() + provider.deadlineMs);
            return jsonResponse(await provider.call(providerDeadline));
        } catch (error) {
            console.warn(`[AI Proxy] ${provider.name} failed:`, error.message);
            providerErrors.push(error.detail || error.message);
        }
    }
    return jsonResponse({ error: 'all_providers_failed', details: providerErrors }, 502);
};
