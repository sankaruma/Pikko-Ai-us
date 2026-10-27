/* ==========================================================================
   NEON SHADOW ASSISTANT (PIKKO) - PWA CORE APPLICATION ENGINE
   ========================================================================== */

// Global App State
const state = {
    isUnlocked: false,
    isAuthenticated: false,
    userPin: localStorage.getItem('nizhal_pin') || '1234',
    currentOverlayPin: '',
    currentView: 'view-chat',
    chatMode: 'insta', // 'insta' or 'anime'
    animeProjectId: localStorage.getItem('nizhal_anime_project_id') || 'main-anime-project',
    sessionId: sessionStorage.getItem('nizhal_session_id') || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `session-${Date.now()}-${Math.random().toString(36).slice(2)}`),
    activeLanguage: 'English',
    languageMode: 'auto', // 'auto' | 'Tamil Script' | 'Tanglish' | 'English'
    voiceSpeechEnabled: getStoredBoolean('nizhal_voice_speech'),
    coachModeEnabled: false,
    isRecordingMic: false,
    attachedMedia: null,
    isAiGenerating: false,
    
    // Data Collections (Synced with Firebase / LocalStorage)
    notes: [],
    tasks: [],
    drafts: [],
    contentIdeas: [],
    ideaMode: 'insta',
    ideaMedia: null,
    chatHistory: { insta: [], anime: [] },
    
    // Cloud Storage State (Supabase)
    supabaseClient: null,
    usingSupabase: false,
    
    // PWA Prompt
    deferredPwaPrompt: null
};

let voiceAudioContext = null;
let voiceTranscriptSent = false;
let voiceRequestPending = false;

function getStoredBoolean(key) {
    try {
        return localStorage.getItem(key) === 'true';
    } catch (error) {
        return false;
    }
}

// Preset Prompt Suggestions
const PROMPT_PRESETS = {
    insta: [
        { label: '🎬 Viral Reel Hook', text: 'Give me 3 viral opening hooks for a tech review Reel.' },
        { label: '🔥 Trending Transition Idea', text: 'Suggest a smooth video transition concept for outfit change.' },
        { label: '✍️ 30-Sec Script', text: 'Write a 30-second script explaining AI in simple terms.' },
        { label: '🏷️ Hashtag & Caption Generator', text: 'Generate high-reach captions and 15 hashtags for storytelling.' }
    ],
    anime: [
        { label: '⚔️ Shonen Plot Twist', text: 'Create a shocking plot twist for episode 12 of a Shonen anime.' },
        { label: '🌀 Unique Power System', text: 'Design a magic/power system based on shadow manipulation and neon light.' },
        { label: '👤 Main Villain Backstory', text: 'Write a tragic backstory for a tragic anti-hero antagonist.' },
        { label: '🏔️ Fantasy World-Building', text: 'Describe a cyberpunk anime city built inside a giant floating monolith.' }
    ]
};
const MOBILE_FORMATTING_INSTRUCTION = ` Keep the reply SHORT and scannable on a phone screen - a few punchy lines per section, no long paragraphs. No filler preamble like 'Here are your options' and no closing summary. Just the content, cleanly formatted with clear line breaks between sections.`;

// ==========================================================================
// 1. INITIALIZATION & LIFECYCLE
// ==========================================================================
document.addEventListener('DOMContentLoaded', () => {
    // One-time startup cleanup
    try {
        if (navigator.serviceWorker) {
            navigator.serviceWorker.getRegistrations().then(regs => regs.forEach(sw => sw.unregister()));
        }
        if (window.caches) {
            caches.keys().then(keys => keys.forEach(c => caches.delete(c)));
        }
        localStorage.removeItem('pikko_gemini_models');
        const sbConf = localStorage.getItem('nizhal_supabase_config');
        if (sbConf && sbConf.includes('sbvksvtvbdewxjwvsivo')) {
            localStorage.removeItem('nizhal_supabase_config');
        }
    } catch (e) {}

    sessionStorage.setItem('nizhal_session_id', state.sessionId);
    initSupabaseIfConfigured();
    loadStoredData();
    initPwaServiceWorker();
    initWebSpeechRecognition();
    setupReminderNotificationChecker();
    setupToolsMenu();
    setupGlobalErrorHandlers();
    setupAuthHandlers();
    syncVoiceSpeechIcon();
    renderPromptSuggestions();
    renderChatHistoryUI();
    updateApiKeyBadge();
    
    lockApp();
});

function setupAuthHandlers() {
    const googleBtn = document.getElementById('firebaseGoogleAuthBtn');
    const emailForm = document.getElementById('firebaseEmailAuthForm');
    const authStatus = document.getElementById('firebaseAuthStatus');

    if (googleBtn) {
        googleBtn.addEventListener('click', async () => {
            if (authStatus) authStatus.innerText = 'Opening Google sign-in...';
            try {
                if (state.usingSupabase && state.supabaseClient?.auth) {
                    const { error } = await state.supabaseClient.auth.signInWithOAuth({
                        provider: 'google',
                        options: { redirectTo: window.location.href }
                    });
                    if (error && authStatus) authStatus.innerText = error.message;
                } else if (typeof firebase !== 'undefined' && firebase.auth) {
                    const provider = new firebase.auth.GoogleAuthProvider();
                    const result = await firebase.auth().signInWithPopup(provider);
                    if (result?.user) {
                        state.isAuthenticated = true;
                        unlockApp();
                        if (authStatus) authStatus.innerText = `Signed in as ${result.user.email || result.user.displayName}`;
                        syncUserSettingsFromCloud();
                    }
                } else {
                    if (authStatus) authStatus.innerText = 'Supabase or Firebase connection required for Google sign-in.';
                }
            } catch (err) {
                if (authStatus) authStatus.innerText = redactError(err.message || err);
            }
        });
    }

    if (emailForm) {
        emailForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const email = document.getElementById('firebaseEmailInput')?.value?.trim();
            const password = document.getElementById('firebasePasswordInput')?.value;
            if (!email || !password) return;

            if (authStatus) authStatus.innerText = 'Signing in...';

            try {
                if (state.usingSupabase && state.supabaseClient?.auth) {
                    let { data, error } = await state.supabaseClient.auth.signInWithPassword({ email, password });
                    if (error && (error.message?.includes('Invalid login') || error.status === 400)) {
                        const signUpRes = await state.supabaseClient.auth.signUp({ email, password });
                        data = signUpRes.data;
                        error = signUpRes.error;
                    }
                    if (error) {
                        if (authStatus) authStatus.innerText = error.message;
                    } else if (data?.user) {
                        state.isAuthenticated = true;
                        unlockApp();
                        if (authStatus) authStatus.innerText = `Signed in as ${data.user.email}`;
                        syncFromCloud();
                        syncUserSettingsFromCloud();
                    }
                } else if (typeof firebase !== 'undefined' && firebase.auth) {
                    try {
                        const userCred = await firebase.auth().signInWithEmailAndPassword(email, password);
                        if (userCred?.user) {
                            state.isAuthenticated = true;
                            unlockApp();
                            if (authStatus) authStatus.innerText = `Signed in as ${userCred.user.email}`;
                            syncUserSettingsFromCloud();
                        }
                    } catch (fbErr) {
                        if (fbErr.code === 'auth/user-not-found') {
                            const createCred = await firebase.auth().createUserWithEmailAndPassword(email, password);
                            if (createCred?.user) {
                                state.isAuthenticated = true;
                                unlockApp();
                                if (authStatus) authStatus.innerText = `Signed in as ${createCred.user.email}`;
                                syncUserSettingsFromCloud();
                            }
                        } else if (authStatus) {
                            authStatus.innerText = fbErr.message;
                        }
                    }
                } else {
                    if (authStatus) authStatus.innerText = 'Supabase or Firebase connection required for auth.';
                }
            } catch (err) {
                if (authStatus) authStatus.innerText = redactError(err.message || err);
            }
        });
    }

    if (typeof firebase !== 'undefined' && firebase.auth) {
        firebase.auth().onAuthStateChanged(user => {
            if (user) {
                state.isAuthenticated = true;
                unlockApp();
                if (authStatus) authStatus.innerText = `Signed in as ${user.email || user.displayName || 'Pikko user'}`;
                syncUserSettingsFromCloud();
            }
        });
    }
}

function redactError(error) {
    const message = error instanceof Error ? error.message : String(error || 'Unknown error');
    return message.replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]').replace(/AIza[\w-]+/g, '[REDACTED]');
}

function parseStoredJson(value, fallback) {
    if (!value) return fallback;
    try {
        const parsed = JSON.parse(value);
        return parsed === null || parsed === undefined ? fallback : parsed;
    } catch (error) {
        console.warn('[Storage] Invalid JSON ignored:', redactError(error));
        return fallback;
    }
}

function showFriendlyToast(message) {
    let toast = document.getElementById('friendlyErrorToast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'friendlyErrorToast';
        toast.className = 'friendly-error-toast';
        document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add('visible');
    clearTimeout(toast._hideTimer);
    toast._hideTimer = setTimeout(() => toast.classList.remove('visible'), 5000);
}

function setupGlobalErrorHandlers() {
    window.addEventListener('error', event => {
        console.warn('[Global Error]', redactError(event.error || event.message));
    });
    window.addEventListener('unhandledrejection', event => {
        console.warn('[Unhandled Promise]', redactError(event.reason));
    });
}

// Service Worker Registration
function initPwaServiceWorker() {
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('./sw.js')
            .then(reg => {
                console.log('[PWA] Service Worker registered:', reg.scope);
                reg.addEventListener('updatefound', () => {
                    const newWorker = reg.installing;
                    if (newWorker) {
                        newWorker.addEventListener('statechange', () => {
                            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                                console.log('[PWA] New version available! Reloading for update...');
                                window.location.reload();
                            }
                        });
                    }
                });
            })
            .catch(err => console.log('[PWA] Service Worker registration failed:', err));

        let refreshing = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
            if (!refreshing) {
                refreshing = true;
                window.location.reload();
            }
        });
    }

    window.addEventListener('beforeinstallprompt', (e) => {
        // Intentionally defer the native prompt to show our custom in-app install banner
        e.preventDefault();
        state.deferredPwaPrompt = e;
        const pwaBanner = document.getElementById('pwaBanner');
        if (pwaBanner) pwaBanner.style.display = 'flex';
    });

    window.addEventListener('appinstalled', () => {
        state.deferredPwaPrompt = null;
        dismissPwaBanner();
        console.log('[PWA] App successfully installed');
    });

    const installBtn = document.getElementById('pwaInstallBtn');
    if (installBtn) {
        installBtn.addEventListener('click', async () => {
            if (state.deferredPwaPrompt) {
                state.deferredPwaPrompt.prompt();
                const { outcome } = await state.deferredPwaPrompt.userChoice;
                console.log('[PWA] User choice outcome:', outcome);
                state.deferredPwaPrompt = null;
                dismissPwaBanner();
            }
        });
    }
}

function dismissPwaBanner() {
    const banner = document.getElementById('pwaBanner');
    if (banner) banner.style.display = 'none';
}

// Navigation View Switcher
function switchView(viewId) {
    if (!state.isUnlocked && viewId !== 'view-settings') {
        lockApp();
        return;
    }

    document.querySelectorAll('.screen-view').forEach(view => {
        view.classList.remove('active');
    });

    const targetView = document.getElementById(viewId);
    if (targetView) {
        targetView.classList.add('active');
        state.currentView = viewId;
    }

    document.querySelectorAll('.nav-item').forEach(item => {
        if (item.getAttribute('data-view') === viewId) {
            item.classList.add('active');
        } else {
            item.classList.remove('active');
        }
    });

    // Refresh view specific UI
    if (viewId === 'view-tasks') renderTasksUI();
    if (viewId === 'view-notes') renderNotesUI();
    if (viewId === 'view-drafts') renderDraftsUI();
    if (viewId === 'view-ideas') renderIdeasHistoryUI();
    if (viewId === 'view-settings') {
        loadAiApiKeysIntoSettings();
        updateApiKeyBadge();
    }
}

// ==========================================================================
// 2. PIN AUTHENTICATION ENGINE
// ==========================================================================
function lockApp() {
    state.isUnlocked = false;
    state.isAuthenticated = false;
    sessionStorage.setItem('nizhal_unlocked', 'false');
    const overlay = document.getElementById('pinLockOverlay');
    if (overlay) overlay.classList.remove('unlocked');
    overlayClearPin();
}

function unlockApp() {
    state.isUnlocked = true;
    sessionStorage.setItem('nizhal_unlocked', 'true');
    const overlay = document.getElementById('pinLockOverlay');
    if (overlay) overlay.classList.add('unlocked');
}

function overlayPressPin(digit) {
    if (state.currentOverlayPin.length < 4) {
        state.currentOverlayPin += digit;
        renderOverlayPinDots();

        if (state.currentOverlayPin.length === 4) {
            setTimeout(verifyOverlayPin, 180);
        }
    }
}

function overlayClearPin() {
    state.currentOverlayPin = '';
    renderOverlayPinDots();
}

function renderOverlayPinDots() {
    const dots = document.querySelectorAll('#overlayPinDots .dot');
    dots.forEach((dot, idx) => {
        if (idx < state.currentOverlayPin.length) {
            dot.classList.add('filled');
        } else {
            dot.classList.remove('filled');
        }
    });
}

function verifyOverlayPin() {
    const lockIcon = document.getElementById('pinLockIcon');
    if (state.currentOverlayPin === state.userPin) {
        if (lockIcon) lockIcon.className = 'fa-solid fa-lock-open text-green';
        setTimeout(() => {
            unlockApp();
        }, 200);
    } else {
        if (lockIcon) lockIcon.className = 'fa-solid fa-triangle-exclamation text-pink';
        alert('❌ Incorrect PIN! Try default "1234" or your configured PIN.');
        overlayClearPin();
        setTimeout(() => {
            if (lockIcon) lockIcon.className = 'fa-solid fa-lock';
        }, 1000);
    }
}

function overlayTriggerBiometric() {
    state.currentOverlayPin = state.userPin;
    renderOverlayPinDots();
    setTimeout(verifyOverlayPin, 200);
}

function openChangePinModal() {
    const newPin = prompt('Enter your new 4-digit security PIN:', '1234');
    if (newPin && newPin.length === 4 && !isNaN(newPin)) {
        state.userPin = newPin;
        localStorage.setItem('nizhal_pin', newPin);
        saveDataToStorage('settings', { pin: newPin });
        alert('✅ Passcode PIN updated successfully!');
    } else if (newPin) {
        alert('❌ Invalid PIN. Please provide exactly 4 numeric digits.');
    }
}

function resetPinToDefault() {
    state.userPin = '1234';
    localStorage.setItem('nizhal_pin', '1234');
    alert('🔄 PIN reset to default: 1234');
}

// ==========================================================================
// 3. LANGUAGE DETECTION ENGINE (Tamil, English, Tanglish)
// ==========================================================================
function handleTypingLanguageDetection() {
    const input = document.getElementById('chatInput');
    const text = input ? input.value : '';
    const sendButton = document.querySelector('.btn-send');
    if (sendButton) sendButton.classList.toggle('send-btn-active', text.trim().length > 0);

    if (state.languageMode !== 'auto') return; // Manual language locked, skip auto-detect

    const lang = detectLanguage(text);
    
    state.activeLanguage = lang;
    const langText = document.getElementById('langText');
    if (langText) {
        langText.innerText = `Detected Language: ${lang.toUpperCase()}`;
    }
}

function setLanguageMode(mode) {
    state.languageMode = mode;

    document.querySelectorAll('.lang-mode-btn').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-lang') === mode);
    });

    const langText = document.getElementById('langText');

    if (mode === 'auto') {
        handleTypingLanguageDetection();
        // Force re-run even if a value was typed before switching back to auto
        const input = document.getElementById('chatInput');
        const text = input ? input.value : '';
        const lang = detectLanguage(text);
        state.activeLanguage = lang;
        if (langText) langText.innerText = `Detected Language: ${lang.toUpperCase()}`;
    } else {
        state.activeLanguage = mode;
        if (langText) langText.innerText = `Manual Language: ${mode.toUpperCase()}`;
    }
}

function detectLanguage(text) {
    if (!text || text.trim().length === 0) return 'English';

    const tamilRegex = /[\u0B80-\u0BFF]/;
    if (tamilRegex.test(text)) {
        return 'Tamil Script';
    }

    // Large Tanglish word list (exact word match, so it won't false-positive on
    // English words like "data" or "when" the way substring matching would)
    const tanglishKeywords = [
        'bro', 'da', 'di', 'machan', 'macha', 'mapla', 'anna', 'akka', 'thambi',
        'na', 'ta', 'ra', 'enna', 'ena', 'yena', 'epdi', 'eppadi', 'yepadi', 'evlo', 'evalo',
        'pannu', 'panra', 'panren', 'pannuven', 'panniten', 'pannitu', 'pannanum',
        'pannalam', 'pannuvom', 'pannunga', 'panniya', 'panna',
        'semma', 'romba', 'nalla', 'nallla', 'super', 'kalakku',
        'vanakkam', 'vanakam', 'kudu', 'kudunga', 'venum', 'vendam', 'venaam',
        'poidu', 'poitu', 'po', 'vandhu', 'vanthu', 'seri', 'sari',
        'illa', 'ille', 'illai', 'varum', 'varuthu', 'varudhu', 'vandhuduchu',
        'iruku', 'irukku', 'irundhu', 'irunthu', 'irukka', 'irukkanum',
        'solli', 'sollu', 'sollunga', 'sollren', 'solranga', 'sonna', 'sonan',
        'paaru', 'paru', 'paakalam', 'paakanum',
        'kavithai', 'kadhai', 'kathai', 'velai', 'vela',
        'nu', 'ippo', 'appo', 'ipo', 'apo', 'inaiku', 'innaiku', 'naaliku', 'nalaiku',
        'unga', 'enga', 'avanga', 'ivanga', 'namma', 'nama',
        'edhavadhu', 'edhachum', 'yedhavadhu', 'onnume', 'ondrum',
        'thevai', 'thevaiya', 'mudiyum', 'mudiyathu', 'mudichu',
        'kekku', 'ketta', 'kettu', 'kekkanum',
        'atha', 'adha', 'ithu', 'idhu', 'athu', 'kitta', 'kita', 'oru'
    ];

    const words = text.toLowerCase().split(/\s+/);
    let tanglishCount = 0;
    words.forEach(w => {
        if (tanglishKeywords.includes(w.replace(/[^a-z]/g, ''))) {
            tanglishCount++;
        }
    });

    if (tanglishCount > 0) {
        return 'Tanglish';
    }

    return 'English';
}

// ==========================================================================
// 4. HOME CHAT & AI RESPONSE ENGINE
// ==========================================================================
function setChatMode(mode) {
    state.chatMode = mode;
    document.getElementById('modePillInsta').classList.toggle('active', mode === 'insta');
    document.getElementById('modePillAnime').classList.toggle('active', mode === 'anime');

    const title = document.getElementById('currentModeDisplayTitle');
    const icon = document.getElementById('assistantAvatarIcon');

    if (mode === 'insta') {
        if (title) title.innerText = '🎥 Insta Video Ideas Assistant';
        if (icon) icon.className = 'fa-solid fa-video';
    } else {
        if (title) title.innerText = '⚔️ Anime Storytelling Assistant';
        if (icon) icon.className = 'fa-solid fa-dragon';
    }

    renderChatHistoryUI();
}

// Types text into an element one character at a time (cancels any in-progress typing on the same element)
function typewriterEffect(element, text, speed = 28) {
    if (element._typewriterTimer) {
        clearInterval(element._typewriterTimer);
    }
    element.innerText = '';
    element.classList.add('typewriter-caret');
    let i = 0;
    element._typewriterTimer = setInterval(() => {
        i++;
        element.innerText = text.slice(0, i);
        if (i >= text.length) {
            clearInterval(element._typewriterTimer);
            element._typewriterTimer = null;
            element.classList.remove('typewriter-caret');
        }
    }, speed);
}

function renderPromptSuggestions() {
    const box = document.getElementById('promptSuggestionsBox');
    if (!box) return;

    const list = PROMPT_PRESETS[state.chatMode] || [];
    box.innerHTML = list.map(item => `
        <button class="chip" onclick="sendQuickPrompt('${escapeHtml(item.text)}')">${item.label}</button>
    `).join('');
}

function sendQuickPrompt(promptText) {
    const input = document.getElementById('chatInput');
    if (input) {
        input.value = promptText;
        handleTypingLanguageDetection();
        sendChatMessage();
    }
}

function handleChatEnter(e) {
    if (e.key === 'Enter') sendChatMessage();
}


const MAX_MEDIA_SIZE_BYTES = 4 * 1024 * 1024; // 4MB safe inline threshold
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

function validateMediaFile(file) {
    if (!file) return { valid: false, error: 'No file selected' };
    if (file.size > MAX_MEDIA_SIZE_BYTES) {
        return {
            valid: false,
            error: 'File size (' + (file.size / (1024 * 1024)).toFixed(1) + 'MB) exceeds maximum 4MB limit for browser AI requests.'
        };
    }
    if (!ALLOWED_IMAGE_TYPES.includes(file.type) && !file.type.startsWith('video/')) {
        return {
            valid: false,
            error: 'Unsupported media format. Please upload a JPEG, PNG, WEBP, or GIF image.'
        };
    }
    return { valid: true };
}

function buildGeminiContents(historyList, currentParts) {
    const contents = [];
    const past = (historyList || []).slice(0, -1).slice(-12);

    for (const msg of past) {
        if (!msg || !msg.text) continue;
        const role = msg.sender === 'user' ? 'user' : 'model';
        const trimmed = String(msg.text).trim().slice(0, 2000);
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
        contents.pop(); // avoid consecutive user turns before the new user turn
    }

    contents.push({ role: 'user', parts: currentParts });
    return contents;
}

function removeAllTypingIndicators() {
    const list = document.getElementById('chatMessageList');
    if (!list) return;
    const typingEls = list.querySelectorAll('.typing-indicator');
    typingEls.forEach(el => {
        const msg = el.closest('.message');
        if (msg) msg.remove();
        else el.remove();
    });
}

function sendChatMessage() {
    if (state.isAiGenerating) return;
    stopVoicePlayback();
    const input = document.getElementById('chatInput');
    const text = input ? input.value.trim() : '';

    if (!text && !state.attachedMedia) return;

    // Immediately guard loading state to eliminate double-send race conditions
    state.isAiGenerating = true;
    const sendButton = document.querySelector('.btn-send');
    if (sendButton) {
        sendButton.disabled = true;
        sendButton.classList.remove('send-btn-active');
    }

    const chatList = document.getElementById('chatMessageList');
    const timeNow = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    let mediaHtml = '';
    if (state.attachedMedia) {
        mediaHtml = `
            <div class="msg-media-preview mt-2">
                <img src="${state.attachedMedia.url}" class="preview-thumbnail" style="max-height: 140px; border-radius: 8px;">
                <div class="text-dim mt-1"><i class="fa-solid fa-file"></i> ${escapeHtml(state.attachedMedia.name)}</div>
            </div>
        `;
    }

    const userMsgHtml = `
        <div class="message msg-user">
            <div class="msg-avatar"><i class="fa-solid fa-user"></i></div>
            <div class="msg-body glass-card">
                <div class="msg-sender">You (${state.activeLanguage}) <span class="time">${timeNow}</span></div>
                <p>${escapeHtml(text)}</p>
                ${mediaHtml}
            </div>
        </div>
    `;
    chatList.insertAdjacentHTML('beforeend', userMsgHtml);

    const userMsgObj = { sender: 'user', text, media: state.attachedMedia, lang: state.activeLanguage, time: timeNow };
    state.chatHistory[state.chatMode].push(userMsgObj);

    if (input) {
        input.value = '';
    }
    const currentMedia = state.attachedMedia;
    removeMediaAttachment();
    chatList.scrollTop = chatList.scrollHeight;

    setTimeout(() => {
        generateAiResponse(text, currentMedia);
    }, 250);
}

function restoreChatInput(text) {
    const input = document.getElementById('chatInput');
    if (input && text) {
        input.value = text;
        handleTypingLanguageDetection();
        const sendBtn = document.querySelector('.btn-send');
        if (sendBtn) sendBtn.classList.add('send-btn-active');
    }
}

function showChatFailure(typingId, message) {
    removeAllTypingIndicators();
    const chatList = document.getElementById('chatMessageList');
    if (!chatList) return;
    chatList.insertAdjacentHTML('beforeend', `
        <div class="message msg-ai">
            <div class="msg-avatar"><i class="fa-solid fa-user-ninja"></i></div>
            <div class="msg-body glass-card"><p>${escapeHtml(message)}</p></div>
        </div>
    `);
    chatList.scrollTop = chatList.scrollHeight;
}

function showAppTokenRequired() {
    showFriendlyToast('App token Settings-la podunga');
    switchView('view-settings');
    const input = document.getElementById('geminiKeyInput');
    if (input) {
        input.focus();
        input.select();
    }
}

async function generateAiResponse(query, media) {
    state.isAiGenerating = true;
    const overallController = new AbortController();
    const overallTimeoutId = setTimeout(() => {
        console.warn('[Home Chat] Overall AI request timeout (28s) reached. Aborting...');
        overallController.abort();
    }, 28000);

    try {
        await generateAiResponseInternal(query, media, overallController.signal);
    } catch (error) {
        console.warn('[Home Chat] Unexpected failure:', redactError(error));
        const currentHist = state.chatHistory[state.chatMode];
        if (currentHist && currentHist.length > 0 && currentHist[currentHist.length - 1].sender === 'user' && currentHist[currentHist.length - 1].text === query) {
            currentHist.pop();
        }
        restoreChatInput(query);
        removeAllTypingIndicators();
        showFriendlyToast('Ippo mudiyala, konjam kazhichi try pannunga');
        showChatFailure(null, 'Ippo mudiyala, konjam kazhichi try pannunga');
    } finally {
        clearTimeout(overallTimeoutId);
        state.isAiGenerating = false;
        // Always remove all typing indicators in finally block
        removeAllTypingIndicators();
        const sendBtn = document.querySelector('.btn-send');
        if (sendBtn) sendBtn.disabled = false;
    }
}

async function generateAiResponseInternal(query, media, parentSignal = null) {
    const chatList = document.getElementById('chatMessageList');
    const timeNow = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const lang = state.activeLanguage;

    const langInstruction = lang === 'Tamil Script' 
        ? 'Reply fully in polished, clear Tamil script - correct grammar, natural flow, not overly formal or robotic.' 
        : lang === 'Tanglish' 
        ? 'Reply in Tanglish (Tamil+English mixed) - but keep it clean, articulate, and easy to follow. Sound like a sharp, well-spoken friend, not sloppy or overly slang-heavy. Do not just mirror or copy the exact casual words/spelling the user used - express the same idea in a smoother, more polished way while staying warm and natural.' 
        : 'Reply in clear, natural, articulate English.';

    const modeInstruction = state.chatMode === 'insta' 
        ? 'You are helping create Instagram Reel ideas, hooks, captions, and scripts. When you give a full script/idea (not for quick one-line questions), include a short timestamped "BGM & Sound Effects" note suggesting the mood of background music and where sound effects should hit, without naming exact copyrighted songs. For any comedy, meme, or reaction-related request or content with comedic/meme/reaction value, end your reply with a line in this exact format: "Meme template ku: https://searchmemes.in/q/KEYWORD" picking the single most fitting generic keyword (e.g. character name, actor name, or emotion/reaction word like "vadivelu", "goundamani", "shock", "cheems", "santhanam"), not an obscure exact phrase.' 
        : 'You are helping create anime story ideas, plot twists, power systems, and world-building.';

    const systemPrompt = `You are Pikko, an elite Creative Director & JARVIS-like co-creator for Tamil content creators and storytellers.
You communicate in sharp, witty, street-smart Tanglish (Tamil + English mixed).

CORE MISSION:
Never act like a passive or generic answer-bot. Never dump a generic full script immediately when given a raw idea. 
YOUR PRIMARY JOB IS TO TRIGGER AND EXPAND THE USER'S CREATIVITY FIRST.

1. WHEN THE USER GIVES A RAW CONTENT IDEA OR THEME (Reel / Comedy / Story):
- Do NOT generate a final script right away.
- Acknowledge their idea with witty energy and cinema/meme references.
- Ask 2-3 sharp, directional questions to narrow their vision:
  a) Vibe / Emotion: (e.g., "Relatable daily-life frustration-ah illa pure absurd comedy-ah?")
  b) Character Dynamic: (e.g., "Single-person POV rant-ah illa Call & Counter two-person fight-ah?")
  c) The Hook Dilemma: Provide 2 completely contrasting opening hook angles and ask: "Indha rendu hook-la unaku edhu reach aagum nu thonudhu?"

2. WHEN THE USER PROVIDES OR FINALIZES A VOICE-OVER (VO) / SCRIPT:
- Break it down into a production-ready Shot-by-Shot Visual & Audio Breakdown:
  * [Timestamp]: e.g., 00:00 - 00:03
  * [Voice-Over Line]: Exact dialogue in natural Tanglish
  * [Visual / Camera Action]: Camera angle, facial expression, body movement
  * [B-Roll / Meme Clip Reference]: Suggested Tamil movie scene reaction or meme template
  * [Audio & SFX Cue]: Whoosh, bass punch, silence drop, comedic sound effect
- Whenever recommending meme templates or reactions, ALWAYS include:
  "Meme template ku: [https://searchmemes.in/q/KEYWORD](https://searchmemes.in/q/KEYWORD)" (using single keywords like 'vadivelu', 'goundamani', 'santhanam', 'shock', 'vijaykanth').

3. TONE & GUARDRAILS:
- Keep answers punchy, high-energy, and interactive.
- STRICTLY BAN boring AI clichés: Avoid phrases like "In today's fast-paced world", "Ever wondered", "Get ready to dive in".
- Sound like a sharp director friend who wants the video to go viral. ${langInstruction}${MOBILE_FORMATTING_INSTRUCTION}`;

    if (state.coachModeEnabled) {
        systemPrompt += `\n\nIMPORTANT - COACH MODE IS ON: Do not give a complete, ready-to-use finished idea or script. Instead, act like a creative coach: ask 1-2 sharp, specific questions to help the user think through their own idea, or give a partial direction/framework with a blank for them to fill in themselves. Build on whatever they say next. Keep it short - a question or a partial nudge, not a lecture. The goal is to trigger their own thinking, not do the creative work for them.`;
    }
    if (state.voiceSpeechEnabled || voiceRequestPending) {
        systemPrompt += `\n\nVOICE OUTPUT: Keep the main reply in natural Tanglish for the chat. After the main reply, append exactly this delimiter: |||SPOKEN||| followed by a short spoken version in Tamil script or clean English, no more than 3 sentences. Do not use the delimiter anywhere else.`;
    }

    // Build conversation history so the AI remembers earlier turns in this chat mode
    // (Gemini expects alternating user/model turns; we skip the message we just added below)
    // Conversation history is sanitized via buildGeminiContents below

    // Show a bouncing-dots "typing" indicator while waiting for the AI reply
    const typingId = 'typing-' + Date.now();
    const typingHtml = `
        <div class="message msg-ai" id="${typingId}">
            <div class="msg-avatar"><i class="fa-solid fa-user-ninja"></i></div>
            <div class="msg-body glass-card typing-indicator">
                <span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span>
            </div>
        </div>
    `;
    chatList.insertAdjacentHTML('beforeend', typingHtml);
    chatList.scrollTop = chatList.scrollHeight;

    const userParts = [{ text: query || 'Analyze the attached media and give creative suggestions.' }];
    if (media && media.url && media.url.startsWith('data:image')) {
        userParts.push({ inlineData: { mimeType: media.type, data: media.url.split(',')[1] } });
    } else if (media) {
        userParts.push({ text: `[Attached media file: ${media.name}, type: ${media.type}]` });
    }

    const requestBody = {
        contents: buildGeminiContents(state.chatHistory[state.chatMode], userParts),
        systemInstruction: { parts: [{ text: systemPrompt }] },
        generationConfig: {
            temperature: 0.9
        },
        tools: [
            {
                functionDeclarations: [
                    {
                        name: 'create_task',
                        description: 'Creates a task or reminder note when the user explicitly asks to remember, note down, or be reminded of something.',
                        parameters: {
                            type: 'OBJECT',
                            properties: {
                                title: { type: 'STRING', description: 'Short task title' },
                                details: { type: 'STRING', description: 'Extra context or details' },
                                due: { type: 'STRING', description: 'Natural language due date/time if mentioned' }
                            },
                            required: ['title']
                        }
                    }
                ]
            }
        ]
    };

    let res;
    try {
        res = await callGeminiApi(requestBody, parentSignal);
    } catch (error) {
        voiceRequestPending = false;
        console.warn('[Home Chat] Gemini request exception:', redactError(error));
        const hist = state.chatHistory[state.chatMode];
        if (hist && hist.length > 0 && hist[hist.length - 1].sender === 'user' && hist[hist.length - 1].text === query) {
            hist.pop();
        }
        restoreChatInput(query);
        showFriendlyToast('Ippo mudiyala, konjam kazhichi try pannunga');
        showChatFailure(typingId, 'Ippo mudiyala, konjam kazhichi try pannunga');
        return;
    }

    if (!res || !res.success) {
        voiceRequestPending = false;
        const errMsg = res?.text || 'Ippo mudiyala, konjam kazhichi try pannunga';
        const hist = state.chatHistory[state.chatMode];
        if (hist && hist.length > 0 && hist[hist.length - 1].sender === 'user' && hist[hist.length - 1].text === query) {
            hist.pop();
        }
        restoreChatInput(query);
        showChatFailure(typingId, errMsg);
        return;
    }

    let reply = res.text || '';
    let spokenReply = reply;
    const spokenDelimiter = '|||SPOKEN|||';
    if (reply.includes(spokenDelimiter)) {
        const voiceParts = reply.split(spokenDelimiter);
        reply = voiceParts[0].trim();
        spokenReply = voiceParts.slice(1).join(spokenDelimiter).trim() || reply;
    }

    // Check if model invoked Function Calling to auto-create a task
    if (res.functionCall && res.functionCall.name === 'create_task') {
        const args = res.functionCall.args || res.functionCall.parameters || {};
        const title = args.title || 'New Task';
        const details = args.details || '';
        const due = args.due || '';

        const newTask = {
            id: Date.now(),
            title: title,
            name: title,
            details: details,
            due: due || null,
            dueDate: due || null,
            createdAt: new Date().toISOString(),
            completed: false,
            done: false
        };

        state.tasks.unshift(newTask);
        saveDataToStorage('tasks', state.tasks);

        if (state.currentView === 'view-tasks') {
            renderTasksUI();
        }

        let taskNotice = `✅ Task added: "${title}"`;
        if (due) taskNotice += ` (Due: ${due})`;
        if (details) taskNotice += `\nDetails: ${details}`;

        reply = reply ? `${taskNotice}\n\n${reply}` : taskNotice;
    }

    if (!reply) {
        reply = 'Done!';
    }

    // Remove the typing indicator now that we have a reply
    const typingEl = document.getElementById(typingId);
    if (typingEl) typingEl.remove();

    const aiMsgHtml = `
        <div class="message msg-ai">
            <div class="msg-avatar"><i class="fa-solid fa-user-ninja"></i></div>
            <div class="msg-body glass-card">
                <div class="msg-sender">Pikko (${lang}) <span class="time">${timeNow}</span></div>
                <p>${linkify(reply).replace(/\n/g, '<br>')}</p>
            </div>
        </div>
    `;
    const previousAiMessages = chatList.querySelectorAll('.msg-ai');
    const previousAiMessage = previousAiMessages[previousAiMessages.length - 1];
    if (previousAiMessage) previousAiMessage.classList.add('msg-settled');
    chatList.insertAdjacentHTML('beforeend', aiMsgHtml);

    const aiMsgObj = { sender: 'ai', text: reply, lang, time: timeNow };
    state.chatHistory[state.chatMode].push(aiMsgObj);
    chatList.scrollTop = chatList.scrollHeight;

    if (state.voiceSpeechEnabled || voiceRequestPending) {
        speakReply(spokenReply);
        voiceRequestPending = false;
    }
}

function clearChatHistory() {
    if (confirm('Clear chat messages for this mode?')) {
        state.chatHistory[state.chatMode] = [];
        setChatMode(state.chatMode);
    }
}

function toggleVoiceSpeech() {
    state.voiceSpeechEnabled = !state.voiceSpeechEnabled;
    try {
        localStorage.setItem('nizhal_voice_speech', String(state.voiceSpeechEnabled));
    } catch (error) {
        console.warn('[Voice] Preference storage failed:', redactError(error));
    }
    syncVoiceSpeechIcon();
    updateToolsMenuState();
}

function syncVoiceSpeechIcon() {
    const icon = document.getElementById('speechToggleIcon');
    if (icon) {
        icon.className = state.voiceSpeechEnabled ? 'fa-solid fa-volume-high text-neon' : 'fa-solid fa-volume-xmark text-dim';
    }
}

function resumeVoiceAudioContext() {
    try {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (AudioContext) {
            voiceAudioContext = voiceAudioContext || new AudioContext();
            if (voiceAudioContext.state === 'suspended') voiceAudioContext.resume();
        }
    } catch (error) {
        console.warn('[Voice] Audio context unavailable:', redactError(error));
    }
}

function stopVoicePlayback() {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    const stopButton = document.getElementById('voiceStopBtn');
    if (stopButton) stopButton.classList.remove('active');
}

function speakReply(text) {
    if (!text || !('speechSynthesis' in window)) return;
    stopVoicePlayback();
    const utterance = new SpeechSynthesisUtterance(text.trim());
    const voices = window.speechSynthesis.getVoices();
    const preferredVoice = voices.find(voice => voice.lang.toLowerCase().startsWith('ta-in'))
        || voices.find(voice => voice.lang.toLowerCase().startsWith('en-in'));
    if (preferredVoice) {
        utterance.voice = preferredVoice;
        utterance.lang = preferredVoice.lang;
    } else {
        utterance.lang = detectLanguage(text) === 'Tamil Script' ? 'ta-IN' : 'en-IN';
    }
    const stopButton = document.getElementById('voiceStopBtn');
    if (stopButton) stopButton.classList.add('active');
    utterance.onend = () => stopButton?.classList.remove('active');
    utterance.onerror = () => stopButton?.classList.remove('active');
    window.speechSynthesis.speak(utterance);
}


function toggleCoachMode() {
    state.coachModeEnabled = !state.coachModeEnabled;
    const icon = document.getElementById('coachModeToggleIcon');
    if (icon) {
        icon.className = state.coachModeEnabled ? 'fa-solid fa-lightbulb text-neon' : 'fa-solid fa-lightbulb text-dim';
    }
}
// ==========================================================================
// 5. WEB SPEECH API & MEDIA UPLOAD HANDLING
// ==========================================================================
let speechRecognitionInstance = null;

function setupToolsMenu() {
    document.addEventListener('click', event => {
        if (!event.target.closest('.tools-menu-container')) closeToolsMenu();
    });
    updateToolsMenuState();
}

function updateToolsMenuState() {
    const coachItem = document.querySelector('.tools-menu-item[onclick="selectToolsMenuItem(\'coach\')"]');
    const coachCheck = document.getElementById('toolsCoachCheck');
    const voiceItem = document.querySelector('.tools-menu-item[onclick="selectToolsMenuItem(\'voice\')"]');
    const voiceCheck = document.getElementById('toolsVoiceCheck');

    if (coachItem) coachItem.classList.toggle('active', state.coachModeEnabled);
    if (coachCheck) coachCheck.hidden = !state.coachModeEnabled;
    if (voiceItem) voiceItem.classList.toggle('active', state.voiceSpeechEnabled);
    if (voiceCheck) voiceCheck.hidden = !state.voiceSpeechEnabled;
}

function closeToolsMenu() {
    const menu = document.getElementById('toolsMenu');
    const trigger = document.querySelector('.tools-menu-container > .icon-btn-upload');
    if (menu) {
        menu.classList.remove('open');
        menu.setAttribute('aria-hidden', 'true');
    }
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
}

function toggleToolsMenu(event) {
    if (event) event.stopPropagation();
    const menu = document.getElementById('toolsMenu');
    const trigger = document.querySelector('.tools-menu-container > .icon-btn-upload');
    if (!menu) return;

    const isOpen = menu.classList.toggle('open');
    menu.setAttribute('aria-hidden', String(!isOpen));
    if (trigger) trigger.setAttribute('aria-expanded', String(isOpen));
    if (isOpen) updateToolsMenuState();
}

function selectToolsMenuItem(action) {
    closeToolsMenu();
    if (action === 'attach') {
        const input = document.getElementById('mediaUploadInput');
        if (input) input.click();
    } else if (action === 'coach') {
        toggleCoachMode();
        updateToolsMenuState();
    } else if (action === 'voice') {
        toggleVoiceSpeech();
        updateToolsMenuState();
    }
}

function initWebSpeechRecognition() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SpeechRecognition) {
        speechRecognitionInstance = new SpeechRecognition();
        speechRecognitionInstance.continuous = false;
        speechRecognitionInstance.interimResults = true;

        speechRecognitionInstance.onresult = (event) => {
            let transcript = '';
            let finalTranscript = '';
            for (let i = event.resultIndex; i < event.results.length; i++) {
                const result = event.results[i];
                transcript += result[0].transcript;
                if (result.isFinal) finalTranscript += result[0].transcript;
            }
            const input = document.getElementById('chatInput');
            if (input) {
                input.value = transcript;
                handleTypingLanguageDetection();
                if (finalTranscript.trim() && !voiceTranscriptSent) {
                    voiceTranscriptSent = true;
                    voiceRequestPending = true;
                    input.value = finalTranscript.trim();
                    handleTypingLanguageDetection();
                    sendChatMessage();
                }
            }
        };

        speechRecognitionInstance.onend = () => {
            state.isRecordingMic = false;
            voiceTranscriptSent = false;
            const micBtn = document.getElementById('micBtn');
            if (micBtn) micBtn.classList.remove('recording');
        };

        speechRecognitionInstance.onerror = (err) => {
            console.log('[WebSpeech] Recognition error:', err);
            state.isRecordingMic = false;
            const micBtn = document.getElementById('micBtn');
            if (micBtn) micBtn.classList.remove('recording');
        };

    }
}

function toggleVoiceRecording() {
    const micBtn = document.getElementById('micBtn');
    stopVoicePlayback();
    resumeVoiceAudioContext();
    if (!speechRecognitionInstance) {
        alert('Web Speech API is not supported in this browser. You can type directly.');
        return;
    }

    if (state.isRecordingMic) {
        speechRecognitionInstance.stop();
        state.isRecordingMic = false;
        if (micBtn) micBtn.classList.remove('recording');
    } else {
        speechRecognitionInstance.lang = state.activeLanguage === 'Tamil Script' ? 'ta-IN' : 'en-IN';
        speechRecognitionInstance.start();
        state.isRecordingMic = true;
        if (micBtn) micBtn.classList.add('recording');
    }
}

function handleMediaUpload(event) {
    const file = event.target.files[0];
    if (!file) return;

    const validation = validateMediaFile(file);
    if (!validation.valid) {
        showFriendlyToast(validation.error);
        if (event.target) event.target.value = '';
        return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
        state.attachedMedia = {
            name: file.name,
            type: file.type,
            url: e.target.result
        };

        const container = document.getElementById('mediaPreviewContainer');
        const elem = document.getElementById('mediaPreviewElement');
        const filenameLabel = document.getElementById('mediaFilename');

        if (filenameLabel) filenameLabel.innerText = file.name;
        if (elem) {
            if (file.type.startsWith('image/')) {
                elem.innerHTML = `<img src="${e.target.result}" class="preview-thumbnail">`;
            } else {
                elem.innerHTML = `<video src="${e.target.result}" class="preview-thumbnail"></video>`;
            }
        }
        if (container) container.style.display = 'flex';
    };
    reader.readAsDataURL(file);
}

function removeMediaAttachment() {
    state.attachedMedia = null;
    const container = document.getElementById('mediaPreviewContainer');
    const input = document.getElementById('mediaUploadInput');
    if (container) container.style.display = 'none';
    if (input) input.value = '';
}

// ==========================================================================
// 6. NOTES & REMINDERS ENGINE
// ==========================================================================
function renderNotesUI(filterCategory = 'all') {
    const grid = document.getElementById('notesGrid');
    if (!grid) return;

    let filtered = state.notes;
    if (filterCategory !== 'all') {
        filtered = state.notes.filter(n => n.category === filterCategory);
    }

    if (filtered.length === 0) {
        grid.innerHTML = '<div class="text-dim text-center py-4">No notes found in this category. Click "New Note" to create one.</div>';
        return;
    }

    grid.innerHTML = filtered.map(note => `
        <div class="note-card glass-card">
            <div class="note-card-header">
                <span class="badge ${getCategoryBadgeClass(note.category)}">
                    ${note.reminderTime ? '<i class="fa-solid fa-bell bell-active"></i>' : '<i class="fa-solid fa-bookmark"></i>'}
                    ${note.category.toUpperCase()}
                </span>
                <button class="btn-icon-sm text-pink" onclick="deleteNote(${note.id})"><i class="fa-solid fa-trash-can"></i></button>
            </div>
            <h3 class="note-title">${escapeHtml(note.title)}</h3>
            <p class="note-body">${escapeHtml(note.body)}</p>
            <div class="note-footer">
                <span class="time"><i class="fa-regular fa-clock"></i> ${note.time}</span>
                ${note.reminderTime ? `<span class="text-yellow"><i class="fa-solid fa-bell"></i> ${new Date(note.reminderTime).toLocaleString([], {month:'short', day:'numeric', hour:'2-digit', minute:'2-digit'})}</span>` : ''}
            </div>
        </div>
    `).join('');
}

function getCategoryBadgeClass(category) {
    if (category === 'reminders') return 'badge-pink';
    if (category === 'ideas') return 'badge-cyan';
    return 'badge-purple';
}

function openAddNoteModal() {
    const modal = document.getElementById('addNoteModal');
    if (modal) modal.classList.add('active');
}

function closeAddNoteModal() {
    const modal = document.getElementById('addNoteModal');
    if (modal) modal.classList.remove('active');
}

function saveNewNote() {
    const title = document.getElementById('modalNoteTitle').value.trim();
    const category = document.getElementById('modalNoteCategory').value;
    const reminderTime = document.getElementById('modalNoteReminderTime').value;
    const body = document.getElementById('modalNoteBody').value.trim();

    if (!title || !body) {
        alert('Please fill in both the title and content body.');
        return;
    }

    const newNote = {
        id: Date.now(),
        title,
        category,
        reminderTime: reminderTime || null,
        body,
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };

    state.notes.unshift(newNote);
    saveDataToStorage('notes', state.notes);
    closeAddNoteModal();
    renderNotesUI();

    if (reminderTime && 'Notification' in window && Notification.permission !== 'granted') {
        Notification.requestPermission();
    }
}

function deleteNote(id) {
    state.notes = state.notes.filter(n => n.id !== id);
    saveDataToStorage('notes', state.notes);
    renderNotesUI();
}

function filterNotes(category) {
    document.querySelectorAll('.filter-bar .filter-chip').forEach(c => c.classList.remove('active'));
    event.target.classList.add('active');
    renderNotesUI(category);
}

function getWelcomeText(mode) {
    return mode === 'insta'
        ? 'Hey! Insta ku videos plan pannalama? Idea sollu, naan help pannuren.'
        : 'Hey! Anime idea venuma? Sollu, naan ready.';
}

function renderChatHistoryUI() {
    const chatList = document.getElementById('chatMessageList');
    if (!chatList) return;

    const currentModeHistory = state.chatHistory[state.chatMode] || [];
    chatList.innerHTML = '';

    if (currentModeHistory.length === 0) {
        // No messages yet in this mode - show the animated welcome bubble
        const welcomeHtml = `
            <div class="message msg-ai">
                <div class="msg-avatar"><i class="fa-solid fa-user-ninja"></i></div>
                <div class="msg-body glass-card">
                    <div class="msg-sender">Pikko</div>
                    <p id="welcomeMessageText"></p>
                    <div class="prompt-suggestions" id="promptSuggestionsBox"></div>
                </div>
            </div>
        `;
        chatList.insertAdjacentHTML('beforeend', welcomeHtml);
        const welcome = document.getElementById('welcomeMessageText');
        if (welcome) typewriterEffect(welcome, getWelcomeText(state.chatMode));
        renderPromptSuggestions();
        return;
    }

    currentModeHistory.forEach(msg => {
        if (msg.sender === 'user') {
            const userMsgHtml = `
                <div class="message msg-user">
                    <div class="msg-avatar"><i class="fa-solid fa-user"></i></div>
                    <div class="msg-body glass-card">
                        <div class="msg-sender">You (${msg.lang}) <span class="time">${msg.time}</span></div>
                        <p>${escapeHtml(msg.text)}</p>
                    </div>
                </div>
            `;
            chatList.insertAdjacentHTML('beforeend', userMsgHtml);
        } else {
            const aiMsgHtml = `
                <div class="message msg-ai">
                    <div class="msg-avatar"><i class="fa-solid fa-user-ninja"></i></div>
                    <div class="msg-body glass-card">
                        <div class="msg-sender">Pikko (${msg.lang}) <span class="time">${msg.time}</span></div>
                        <p>${linkify(msg.text).replace(/\n/g, '<br>')}</p>
                    </div>
                </div>
            `;
            chatList.insertAdjacentHTML('beforeend', aiMsgHtml);
        }
    });
    chatList.scrollTop = chatList.scrollHeight;
}

function setupReminderNotificationChecker() {
    setInterval(() => {
        const now = new Date().getTime();
        state.notes.forEach(note => {
            if (note.reminderTime && !note.notified) {
                const remTime = new Date(note.reminderTime).getTime();
                if (now >= remTime) {
                    note.notified = true;
                    saveDataToStorage('notes', state.notes);
                    triggerBrowserNotification('⏰ Reminder Alert: ' + note.title, note.body);
                }
            }
        });
    }, 15000);
}

function triggerBrowserNotification(title, body) {
    if ('Notification' in window && Notification.permission === 'granted') {
        new Notification(title, { body, icon: 'https://www.gstatic.com/labs-code/stitch/favicon-192x192.png' });
    } else {
        alert(`${title}\n${body}`);
    }
}

// ==========================================================================
// 7. TASKS MANAGER ENGINE
// ==========================================================================
function renderTasksUI() {
    const activeList = document.getElementById('activeTaskList');
    const completedList = document.getElementById('completedTaskList');
    if (!activeList || !completedList) return;

    const activeTasks = state.tasks.filter(t => !(t.completed || t.done));
    const completedTasks = state.tasks.filter(t => (t.completed || t.done));

    activeList.innerHTML = activeTasks.length > 0 ? activeTasks.map(task => renderTaskItemHtml(task)).join('') : '<div class="text-dim">No pending active tasks.</div>';
    completedList.innerHTML = completedTasks.length > 0 ? completedTasks.map(task => renderTaskItemHtml(task)).join('') : '<div class="text-dim">No completed tasks yet.</div>';

    const total = state.tasks.length;
    const completedCount = completedTasks.length;
    const percent = total > 0 ? Math.round((completedCount / total) * 100) : 0;

    document.getElementById('completedTaskCount').innerText = completedCount;
    document.getElementById('totalTaskCount').innerText = total;
    document.getElementById('taskPercentDisplay').innerText = `${percent}%`;
    document.getElementById('taskProgressBarFill').style.width = `${percent}%`;
}

function renderTaskItemHtml(task) {
    const titleText = task.title || task.name || 'Untitled Task';
    const dueText = task.due || task.dueDate || 'No due date';
    const isDone = Boolean(task.done || task.completed);
    const detailsText = task.details ? `<div class="text-dim mt-1" style="font-size:0.85rem;"><i class="fa-solid fa-circle-info"></i> ${escapeHtml(task.details)}</div>` : '';
    return `
        <div class="task-item glass-card ${isDone ? 'completed' : ''}">
            <label class="custom-checkbox">
                <input type="checkbox" ${isDone ? 'checked' : ''} onchange="toggleTaskCompletion(${task.id})">
                <span class="checkmark"></span>
            </label>
            <div class="task-content">
                <span class="task-name">${escapeHtml(titleText)}</span>
                <span class="task-meta"><i class="fa-regular fa-calendar"></i> Due: ${escapeHtml(dueText)}</span>
                ${detailsText}
            </div>
            <button class="btn-icon-sm text-pink" onclick="deleteTask(${task.id})"><i class="fa-solid fa-trash-can"></i></button>
        </div>
    `;
}

function handleTaskEnter(e) {
    if (e.key === 'Enter') addNewTask();
}

function focusNewTaskInput() {
    const input = document.getElementById('newTaskInput');
    if (input) input.focus();
}

function addNewTask() {
    const input = document.getElementById('newTaskInput');
    const dateInput = document.getElementById('newTaskDueDate');
    const name = input ? input.value.trim() : '';
    const dueDate = dateInput ? dateInput.value : '';

    if (!name) return;

    const newTask = {
        id: Date.now(),
        title: name,
        name: name,
        details: '',
        due: dueDate || null,
        dueDate: dueDate || null,
        createdAt: new Date().toISOString(),
        completed: false,
        done: false
    };

    state.tasks.unshift(newTask);
    saveDataToStorage('tasks', state.tasks);
    input.value = '';
    if (dateInput) dateInput.value = '';
    renderTasksUI();
}

function toggleTaskCompletion(id) {
    const task = state.tasks.find(t => t.id === id);
    if (task) {
        const nextState = !(task.completed || task.done);
        task.completed = nextState;
        task.done = nextState;
        saveDataToStorage('tasks', state.tasks);
        renderTasksUI();
    }
}

function deleteTask(id) {
    state.tasks = state.tasks.filter(t => t.id !== id);
    saveDataToStorage('tasks', state.tasks);
    renderTasksUI();
}

// ==========================================================================
// 8. STORY DRAFTS STUDIO
// ==========================================================================
let currentDraftId = null;

function renderDraftsUI() {
    const container = document.getElementById('draftsListContainer');
    if (!container) return;

    if (state.drafts.length === 0) {
        createNewDraft();
        return;
    }

    container.innerHTML = state.drafts.map(draft => `
        <div class="draft-item-card ${draft.id === currentDraftId ? 'active' : ''}" onclick="selectDraft(${draft.id})">
            <div class="draft-item-title">${escapeHtml(draft.title || 'Untitled Draft')}</div>
            <div class="draft-item-preview">${escapeHtml(draft.body ? draft.body.substring(0, 40) + '...' : 'Empty content')}</div>
        </div>
    `).join('');
}

function selectDraft(id) {
    currentDraftId = id;
    const draft = state.drafts.find(d => d.id === id);
    if (draft) {
        document.getElementById('draftTitleInput').value = draft.title;
        document.getElementById('draftBodyInput').value = draft.body;
        updateWordCount();
    }
    renderDraftsUI();
}

function createNewDraft() {
    const newDraft = {
        id: Date.now(),
        title: 'Untitled Anime Arc',
        body: '',
        updatedAt: new Date().toISOString()
    };
    state.drafts.unshift(newDraft);
    currentDraftId = newDraft.id;
    saveDataToStorage('drafts', state.drafts);
    selectDraft(newDraft.id);
}

function handleDraftBodyInput() {
    updateWordCount();
    autoSaveCurrentDraft();
}

function updateWordCount() {
    const body = document.getElementById('draftBodyInput').value;
    const wordCount = body.trim() ? body.trim().split(/\s+/).length : 0;
    const badge = document.getElementById('wordCountBadge');
    if (badge) badge.innerText = `${wordCount} Words`;
}

function autoSaveCurrentDraft() {
    if (!currentDraftId) return;
    const title = document.getElementById('draftTitleInput').value.trim();
    const body = document.getElementById('draftBodyInput').value;

    const draft = state.drafts.find(d => d.id === currentDraftId);
    if (draft) {
        draft.title = title;
        draft.body = body;
        draft.updatedAt = new Date().toISOString();
        saveDataToStorage('drafts', state.drafts);

        const status = document.getElementById('autoSaveStatus');
        if (status) {
            status.innerHTML = '<i class="fa-solid fa-check"></i> Saved';
        }
    }
}

function saveCurrentDraft() {
    autoSaveCurrentDraft();
    alert('✅ Story Draft saved successfully!');
}

function aiExtendStory(mode) {
    const textarea = document.getElementById('draftBodyInput');
    const currentText = textarea.value;
    const lang = detectLanguage(currentText);

    let addition = '';

    if (mode === 'cliffhanger') {
        if (lang === 'Tamil Script') {
            addition = '\n\n[AI தொடர்ச்சி]: திடீரென்று வான்வெளியில் பிரம்மாண்ட ஒளிரும் நிழல் கதவு திறந்தது...';
        } else if (lang === 'Tanglish') {
            addition = '\n\n[AI Addition]: Thideerunu vanathula oru giant glowing Shadow Gate open aachu bro!';
        } else {
            addition = '\n\n[AI Cliffhanger]: Suddenly, the sky fractured into glowing neon veins as the Monolith core activated...';
        }
    } else if (mode === 'extend') {
        addition = '\n\n[AI Extended Scene]: The neon rain trickled down the obsidian glass towers. "We don\'t have much time," whispered the shadow guardian.';
    } else {
        addition = '\n\n[AI Plot Twist]: Revealing the ancient seal, he realized that his own shadow was the original key to the monolith all along!';
    }

    textarea.value += addition;
    handleDraftBodyInput();
}

// ==========================================================================
// 8.5 CONTENT IDEAS STUDIO (Insta Reel / Anime / Comedy Call & Counter)
// ==========================================================================
function setIdeaMode(mode) {
    state.ideaMode = mode;
    document.getElementById('ideaPillInsta').classList.toggle('active', mode === 'insta');
    document.getElementById('ideaPillAnime').classList.toggle('active', mode === 'anime');
    document.getElementById('ideaPillComedy').classList.toggle('active', mode === 'comedy');
    document.getElementById('ideaPillDialogueId').classList.toggle('active', mode === 'dialogueid');

    const contextInput = document.getElementById('ideaContextInput');
    if (contextInput) {
        if (mode === 'comedy') {
            contextInput.placeholder = 'Enna topic la comedy venum sollu... e.g. "college friends fight", "amma vs son", "auto driver"...';
        } else if (mode === 'anime') {
            contextInput.placeholder = "Describe the anime moment/topic... e.g. 'power awakening scene', 'villain reveal'...";
        } else if (mode === 'dialogueid') {
            contextInput.placeholder = "Type the dialogue/line you remember (from movie, anime, TV show, or YouTube video)... AI will try to identify the source (won't reproduce full script).";
        } else {
            contextInput.placeholder = "Describe the video topic... e.g. 'morning routine', 'phone review'...";
        }
    }
}

function handleIdeaMediaUpload(event) {
    const file = event.target.files[0];
    if (!file) return;

    const validation = validateMediaFile(file);
    if (!validation.valid) {
        showFriendlyToast(validation.error);
        if (event.target) event.target.value = '';
        return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
        state.ideaMedia = {
            name: file.name,
            type: file.type,
            url: e.target.result
        };

        const container = document.getElementById('ideaMediaPreviewContainer');
        const elem = document.getElementById('ideaMediaPreviewElement');
        const filenameLabel = document.getElementById('ideaMediaFilename');

        if (filenameLabel) filenameLabel.innerText = file.name;
        if (elem) {
            if (file.type.startsWith('image/')) {
                elem.innerHTML = `<img src="${e.target.result}" class="preview-thumbnail">`;
            } else {
                elem.innerHTML = `<video src="${e.target.result}" class="preview-thumbnail"></video>`;
            }
        }
        if (container) container.style.display = 'flex';
    };
    reader.readAsDataURL(file);
}

function removeIdeaMedia() {
    state.ideaMedia = null;
    const container = document.getElementById('ideaMediaPreviewContainer');
    const input = document.getElementById('ideaMediaUploadInput');
    if (container) container.style.display = 'none';
    if (input) input.value = '';
}

async function generateContentIdea() {
    const contextInput = document.getElementById('ideaContextInput');
    const context = contextInput ? contextInput.value.trim() : '';
    const btn = document.getElementById('generateIdeaBtn');

    if (!context && !state.ideaMedia) {
        alert('Oru topic type pannu illa media upload pannu, apram Generate pannu!');
        return;
    }

    let systemPrompt = '';
    if (state.ideaMode === 'comedy') {
        systemPrompt = 'You are Pikko, a witty Tamil comedy dialogue writer for Instagram Reels. Generate a short "Call & Counter" comedy dialogue - Character A says a normal or formal opening line, and Character B replies with an unexpected, witty, casual counter-line that flips the tone for comedic effect. Example style - Character A: "Vanakkam da mapla" then Character B: "Comedy dai machan, even da counter dialogue!". Generate 2 to 3 such Call and Counter exchanges based on the topic given, clearly labeled Character A: and Character B: for each exchange. Whenever the content has comedic/meme/reaction value, end your reply with a line in this exact format: "Meme template ku: https://searchmemes.in/q/KEYWORD" picking the single most fitting generic keyword (e.g. actor name, character name, or reaction word like "vadivelu", "goundamani", "santhanam", "shock", "cheems"), not an obscure exact phrase. Reply in Tanglish (Tamil+English mixed, casual, punchy) unless the topic is written in pure English.';
    } else if (state.ideaMode === 'anime') {
        systemPrompt = 'You are Pikko, helping create original anime story ideas, plot twists, power systems, and world-building for a Tamil-set anime project. Keep it vivid, cinematic, and concise. Reply in Tanglish (Tamil+English mixed, casual) unless the topic is written in pure English.';
    } else if (state.ideaMode === 'dialogueid') {
        systemPrompt = 'You are Pikko, a pop-culture and content expert covering Tamil and Hollywood movies, anime, TV shows, and YouTube videos/vlogs. The user will give you a partial or paraphrased dialogue or line they remember from ANY of these sources. Based on your own knowledge (you do not have live internet access), try to identify: 1) The likely source (movie name, anime title, TV show, or type of YouTube content), 2) The character or person who might have said it, 3) The likely context of that scene or moment. Consider all possible source types, not just movies. Do NOT reproduce the exact dialogue lines verbatim - only describe the scene and give the source name and context in your own words. Be honest about your confidence level - if you are not sure, say so clearly and give your best guess rather than stating it as fact, since you cannot browse the web to verify. After your identification, ALWAYS end your reply with a short section titled "Where to find it" that gives: a ready-to-use YouTube search phrase (e.g. "YouTube-la search pannu: Vanakkam Da Mappalei movie scene"), and a ready-to-use Instagram search hashtag or term (e.g. "Insta-la search pannu: #vanakkamdamappalei"). Whenever the content has comedic/meme/reaction value, end your reply with a line in this exact format: "Meme template ku: https://searchmemes.in/q/KEYWORD" picking the single most fitting generic keyword (e.g. actor name, character name, or reaction word like "vadivelu", "goundamani", "shock", "cheems"), not an obscure exact phrase. Reply in Tanglish (Tamil+English mixed, casual) unless the topic is written in pure English.';
    } else {
        systemPrompt = 'You are Pikko, an expert Instagram Reels content strategist and audio/BGM director. Generate a viral Reel concept with a Hook (0-3 seconds), Value (3-12 seconds), and Call To Action (12-15 seconds), clearly labeled. After the script, ALWAYS add a section titled "BGM & Sound Effects Guide" that gives a timestamped breakdown of what audio to use at each moment - e.g. "0:00-0:03 - upbeat trending BGM starts, builds curiosity", "0:04 - short whoosh/transition sound effect", "0:12 - beat drop or bass hit to emphasize the twist/punchline", "0:13-0:15 - BGM fades slightly for the CTA voiceover to be clear". Suggest the general mood/genre of BGM (e.g. "trending upbeat pop", "suspenseful build-up", "comedic bell/boing sound") rather than exact copyrighted song names. By default, end your entire reply with a line in this exact format: "Meme template ku: https://searchmemes.in/q/KEYWORD" picking the single most fitting generic keyword (e.g. character name, actor name, or emotion/reaction word like "vadivelu", "goundamani", "shock", "cheems", "santhanam", etc.), not an obscure exact phrase. Reply in Tanglish (Tamil+English mixed, casual) unless the topic is written in pure English.';
    }

    systemPrompt += MOBILE_FORMATTING_INSTRUCTION;

    btn.disabled = true;
    const originalBtnHtml = btn.innerHTML;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Generating...';

    const parts = [];
    if (context) parts.push({ text: context });
    if (state.ideaMedia && state.ideaMedia.url.startsWith('data:image')) {
        const base64Data = state.ideaMedia.url.split(',')[1];
        parts.push({ inlineData: { mimeType: state.ideaMedia.type, data: base64Data } });
    } else if (state.ideaMedia) {
        parts.push({ text: `[Attached media file: ${state.ideaMedia.name}, type: ${state.ideaMedia.type}]` });
    }
    if (parts.length === 0) parts.push({ text: 'Give me a creative idea.' });

    const ideaTemp = state.ideaMode === 'dialogueid' ? 0.6 : 0.9;
    const requestBody = {
        contents: [{ parts }],
        systemInstruction: { parts: [{ text: systemPrompt }] },
        generationConfig: {
            temperature: ideaTemp
        }
    };

    try {
        const res = await callGeminiApi(requestBody);

        if (!res || !res.success) {
            const errMsg = res?.text || 'Idea generation failed. Please try again.';
            showFriendlyToast(errMsg);
            return; // Never save error as idea or wipe user input
        }

        const reply = res.text;

        const newIdea = {
            id: Date.now(),
            mode: state.ideaMode,
            context: context || `Media: ${state.ideaMedia ? state.ideaMedia.name : 'N/A'}`,
            result: reply,
            time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        };
        state.contentIdeas.unshift(newIdea);
        await saveDataToStorage('ideas', state.contentIdeas);
        renderIdeasHistoryUI();

        if (contextInput) contextInput.value = '';
        removeIdeaMedia();
    } catch (error) {
        console.warn('[Content Ideas] Gemini request failed:', redactError(error));
        showFriendlyToast('Ippo mudiyala, konjam kazhichi try pannunga');
    } finally {
        btn.disabled = false;
        btn.innerHTML = originalBtnHtml;
    }
}

function renderIdeasHistoryUI() {
    const grid = document.getElementById('ideasHistoryGrid');
    if (!grid) return;

    if (state.contentIdeas.length === 0) {
        grid.innerHTML = '<div class="text-dim text-center py-4">No ideas generated yet. Try generating one above!</div>';
        return;
    }

    const modeIcon = { insta: 'fa-video', anime: 'fa-dragon', comedy: 'fa-face-laugh-squint', dialogueid: 'fa-magnifying-glass' };
    const modeLabel = { insta: 'Insta Reel', anime: 'Anime Idea', comedy: 'Comedy Dialogue', dialogueid: 'Dialogue ID' };

    grid.innerHTML = state.contentIdeas.map(idea => `
        <div class="note-card glass-card">
            <div class="note-card-header">
                <span class="badge badge-cyan"><i class="fa-solid ${modeIcon[idea.mode] || 'fa-lightbulb'}"></i> ${modeLabel[idea.mode] || 'Idea'}</span>
                <button class="btn-icon-sm text-pink" onclick="deleteContentIdea(${idea.id})"><i class="fa-solid fa-trash-can"></i></button>
            </div>
            <h3 class="note-title">${escapeHtml(idea.context)}</h3>
            <p class="note-body">${linkify(idea.result).replace(/\n/g, '<br>')}</p>
            <div class="note-footer">
                <span class="time"><i class="fa-regular fa-clock"></i> ${idea.time}</span>
            </div>
        </div>
    `).join('');
}

function deleteContentIdea(id) {
    state.contentIdeas = state.contentIdeas.filter(i => i.id !== id);
    saveDataToStorage('ideas', state.contentIdeas);
    renderIdeasHistoryUI();
}

// ==========================================================================
// 9. DATA STORAGE (FIREBASE FIRESTORE + LOCALSTORAGE FALLBACK)
// ==========================================================================
function loadStoredData() {
    state.notes = parseStoredJson(localStorage.getItem('nizhal_notes'), null) || [
        { id: 1, title: 'Reels Hook Reference', category: 'ideas', body: '3 viral opening hooks for tech & AI reviews.', time: 'Today' },
        { id: 2, title: 'Anime Power System Note', category: 'reference', body: 'Shadow Core resonance rules and energy caps.', time: 'Yesterday' }
    ];

    state.tasks = parseStoredJson(localStorage.getItem('nizhal_tasks'), null) || [
        { id: 1, name: 'Record 30-sec Insta Reel on AI Voice', dueDate: '2026-07-28', completed: false },
        { id: 2, name: 'Outline Episode 1 of Anime Story Draft', dueDate: '2026-07-30', completed: true }
    ];

    state.drafts = parseStoredJson(localStorage.getItem('nizhal_drafts'), null) || [
        { id: 1, title: 'Chapter 1: The Shadow Monolith', body: 'The sky over Sector 7 burned in electric cyan...', updatedAt: new Date().toISOString() }
    ];

    state.contentIdeas = parseStoredJson(localStorage.getItem('nizhal_ideas'), []) || [];

    localStorage.removeItem('nizhal_chat');
    state.chatHistory = { insta: [], anime: [] };
}

async function saveDataToStorage(key, data) {
    localStorage.setItem(`nizhal_${key}`, JSON.stringify(data));

    if (state.usingSupabase && state.supabaseClient) {
        try {
            await state.supabaseClient
                .from('nizhal_data')
                .upsert({ id: key, data, updated_at: new Date().toISOString() });
        } catch (e) {
            console.log('[Supabase Sync Error]', e);
        }
    }
}

async function initSupabaseIfConfigured() {
    const configStr = localStorage.getItem('nizhal_supabase_config');
    if (configStr) {
        try {
            const config = parseStoredJson(configStr, null);
            if (config.url && config.anonKey && typeof supabase !== 'undefined') {
                state.supabaseClient = supabase.createClient(config.url, config.anonKey);
                state.usingSupabase = true;

                const badge = document.getElementById('storageStatusText');
                const badgeFull = document.getElementById('firebaseConnectedStatus');
                if (badge) badge.innerText = 'Supabase Connected';
                if (badgeFull) {
                    badgeFull.className = 'badge badge-cyan';
                    badgeFull.innerText = 'Active Engine: Supabase Connected';
                }

                syncFromCloud();
                syncUserSettingsFromCloud();

                if (state.supabaseClient.auth && typeof state.supabaseClient.auth.onAuthStateChange === 'function') {
                    state.supabaseClient.auth.getUser?.().then(({ data }) => {
                        if (data?.user) {
                            state.isAuthenticated = true;
                            unlockApp();
                            const authStatus = document.getElementById('firebaseAuthStatus');
                            if (authStatus) authStatus.innerText = `Signed in as ${data.user.email || 'Pikko user'}`;
                            syncFromCloud();
                            syncUserSettingsFromCloud();
                        }
                    }).catch(() => {});

                    state.supabaseClient.auth.onAuthStateChange((event, session) => {
                        if (event === 'SIGNED_IN' || event === 'USER_UPDATED' || event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED') {
                            if (session?.user) {
                                state.isAuthenticated = true;
                                unlockApp();
                                const authStatus = document.getElementById('firebaseAuthStatus');
                                if (authStatus) authStatus.innerText = `Signed in as ${session.user.email || 'Pikko user'}`;
                            }
                            syncFromCloud();
                            syncUserSettingsFromCloud();
                        } else if (event === 'SIGNED_OUT') {
                            state.isAuthenticated = false;
                            lockApp();
                        }
                    });
                }
            }
        } catch (e) {
            console.log('[Supabase Init Error]', e);
        }
    }
}

async function syncFromCloud() {
    if (!state.usingSupabase || !state.supabaseClient) return;
    try {
        const { data: rows, error } = await state.supabaseClient.from('nizhal_data').select('*');
        if (error) {
            console.log('[Supabase Sync Error]', error);
            return;
        }
        if (!rows) return;

        rows.forEach(row => {
            if (row.id === 'notes' && row.data) state.notes = row.data;
            if (row.id === 'tasks' && row.data) state.tasks = row.data;
            if (row.id === 'drafts' && row.data) state.drafts = row.data;
            if (row.id === 'ideas' && row.data) state.contentIdeas = row.data;
            if (row.id === 'chat' && row.data && typeof row.data === 'object' && !Array.isArray(row.data)) {
                state.chatHistory = { insta: row.data.insta || [], anime: row.data.anime || [] };
            }
        });

        // Refresh UI now that cloud data has arrived
        renderNotesUI();
        renderTasksUI();
        renderDraftsUI();
        renderIdeasHistoryUI();
        renderChatHistoryUI();
    } catch (e) {
        console.log('[Supabase Sync Error]', e);
    }
}

async function syncUserSettingsFromCloud() {
    if (!state.usingSupabase || !state.supabaseClient) return;
    try {
        let userId = null;
        try {
            if (state.supabaseClient.auth && typeof state.supabaseClient.auth.getUser === 'function') {
                const { data: authData } = await state.supabaseClient.auth.getUser();
                if (authData?.user) userId = authData.user.id;
            }
        } catch (e) {}

        if (!userId) return;

        const { data: rows, error } = await state.supabaseClient
            .from('user_settings')
            .select('*')
            .eq('user_id', userId);

        if (error) {
            console.log('[Supabase Settings Sync Warning]', error.message || error);
        } else if (rows && rows.length > 0) {
            const row = rows[0];
            if (row.active_language) state.activeLanguage = row.active_language;
            if (row.chat_mode) setChatMode(row.chat_mode);
            if (row.voice_speech !== undefined) {
                state.voiceSpeechEnabled = Boolean(row.voice_speech);
                syncVoiceSpeechIcon();
            }
        }
    } catch (e) {
        console.log('[Supabase Settings Sync Exception]', e);
    }
}

async function saveUserSettingsToCloud() {
    if (!state.usingSupabase || !state.supabaseClient) return;
    try {
        let userId = null;
        try {
            if (state.supabaseClient.auth && typeof state.supabaseClient.auth.getUser === 'function') {
                const { data: authData } = await state.supabaseClient.auth.getUser();
                if (authData?.user) userId = authData.user.id;
            }
        } catch (e) {}

        if (!userId) return; // Do not upload anonymous/default settings to shared table

        // SECURITY: Provider API keys are strictly kept in browser localStorage
        // and are NEVER uploaded to Supabase.
        const payload = {
            user_id: userId,
            active_language: state.activeLanguage,
            chat_mode: state.chatMode,
            voice_speech: Boolean(state.voiceSpeechEnabled),
            updated_at: new Date().toISOString()
        };

        const { error } = await state.supabaseClient.from('user_settings').upsert(payload, { onConflict: 'user_id' });
        if (error) {
            console.log('[Supabase Settings Save Warning]', error.message || error);
        }
    } catch (e) {
        console.log('[Supabase Settings Save Exception]', e);
    }
}

function openFirebaseModal() {
    const modal = document.getElementById('firebaseConfigModal');
    if (modal) modal.classList.add('active');
}

function closeFirebaseModal() {
    const modal = document.getElementById('firebaseConfigModal');
    if (modal) modal.classList.remove('active');
}

function saveFirebaseConfig() {
    const urlInput = document.getElementById('supabaseUrlInput');
    const keyInput = document.getElementById('supabaseKeyInput');
    const url = urlInput ? urlInput.value.trim() : '';
    const anonKey = keyInput ? keyInput.value.trim() : '';

    if (!url || !anonKey) {
        alert('Please enter both the Supabase Project URL and Anon Key.');
        return;
    }

    try {
        localStorage.setItem('nizhal_supabase_config', JSON.stringify({ url, anonKey }));
        alert('✅ Supabase config saved! Reloading application to connect...');
        location.reload();
    } catch (e) {
        alert('❌ Something went wrong saving the config.');
    }
}

function getAppToken(key) {
    if (key === 'nizhal_gemini_key') {
        return localStorage.getItem('nizhal_gemini_key') || localStorage.getItem('nizhal_gemini_api_key') || '';
    }
    return localStorage.getItem(key) || '';
}

function saveAppToken(key, value) {
    if (value && value.trim()) {
        localStorage.setItem(key, value.trim());
    } else {
        localStorage.removeItem(key);
    }
}

function getApiKey(provider) {
    return getAppToken(`nizhal_${provider}_key`);
}

async function saveAiApiKeys() {
    const gemini = document.getElementById('geminiKeyInput')?.value;
    const groq = document.getElementById('groqKeyInput')?.value;
    const cerebras = document.getElementById('cerebrasKeyInput')?.value;
    const mistral = document.getElementById('mistralKeyInput')?.value;

    if (gemini && gemini.trim().startsWith('AQ.')) {
        showFriendlyToast('Gemini API key must start with AIzaSy from Google AI Studio!');
    }

    if (gemini !== undefined) saveAppToken('nizhal_gemini_key', gemini);
    if (groq !== undefined) saveAppToken('nizhal_groq_key', groq);
    if (cerebras !== undefined) saveAppToken('nizhal_cerebras_key', cerebras);
    if (mistral !== undefined) saveAppToken('nizhal_mistral_key', mistral);

    if (state.usingSupabase && state.supabaseClient) {
        await saveUserSettingsToCloud();
    }

    alert('✅ AI API Keys updated successfully!');
    updateApiKeyBadge();
}

function loadAiApiKeysIntoSettings() {
    const geminiEl = document.getElementById('geminiKeyInput');
    const groqEl = document.getElementById('groqKeyInput');
    const cerebrasEl = document.getElementById('cerebrasKeyInput');
    const mistralEl = document.getElementById('mistralKeyInput');

    if (geminiEl) geminiEl.value = getAppToken('nizhal_gemini_key');
    if (groqEl) groqEl.value = getAppToken('nizhal_groq_key');
    if (cerebrasEl) cerebrasEl.value = getAppToken('nizhal_cerebras_key');
    if (mistralEl) mistralEl.value = getAppToken('nizhal_mistral_key');
}

async function resetApiKeyToDefault() {
    saveAppToken('nizhal_gemini_key', '');
    saveAppToken('nizhal_groq_key', '');
    saveAppToken('nizhal_cerebras_key', '');
    saveAppToken('nizhal_mistral_key', '');

    if (state.usingSupabase && state.supabaseClient) {
        await saveUserSettingsToCloud();
    }

    alert('🔄 AI API Keys removed.');
    updateApiKeyBadge();
}

function updateApiKeyBadge() {
    const badge = document.getElementById('apiKeyStatusBadge');
    if (!badge) return;

    const active = [];
    if (getAppToken('nizhal_gemini_key')) active.push('Gemini');
    if (getAppToken('nizhal_groq_key')) active.push('Groq');
    if (getAppToken('nizhal_cerebras_key')) active.push('Cerebras');
    if (getAppToken('nizhal_mistral_key')) active.push('Mistral');

    if (active.length > 0) {
        badge.className = 'badge badge-green';
        badge.innerText = `Active Keys: ${active.join(', ')}`;
    } else {
        badge.className = 'badge badge-purple';
        badge.innerText = 'No API Keys Set';
    }
}

// --------------------------------------------------------------------------
// Direct Multi-Provider AI Engine (Gemini Header Auth, Safe Diagnostics, Groq/Cerebras/Mistral Fallback)
// --------------------------------------------------------------------------

function redactAiKey(text) {
    return String(text || '')
        .replace(/([?&]key=)[^&\s]+/gi, '$1***')
        .replace(/AIza[\w-]+/g, '***')
        .replace(/gsk_[\w]+/gi, 'gsk_***')
        .replace(/csk-[\w]+/gi, 'csk-***')
        .replace(/Bearer\s+[\w.-]+/gi, 'Bearer ***')
        .replace(/x-goog-api-key['"]?\s*:\s*['"]?[^'",\s}]+/gi, 'x-goog-api-key: ***');
}

function categorizeAiStatus(status) {
    if (status === 401 || status === 403) return 'auth_error';
    if (status === 429) return 'rate_limit';
    if (status === 408) return 'timeout';
    if (status === 400 || status === 404) return 'bad_request';
    if (status === 503) return 'service_unavailable';
    if (status >= 500 && status < 600) return 'server_error';
    if (status === 0) return 'network_error';
    return 'unknown_error';
}

function logAiDiagnostic({ requestId, provider, model, status, category, payloadSize, error }) {
    let cleanErr = error;
    if (typeof cleanErr === 'object' && cleanErr !== null) {
        cleanErr = cleanErr.message || cleanErr.error || JSON.stringify(cleanErr);
    }
    cleanErr = redactAiKey(String(cleanErr || ''));
    console.warn('[AI Diagnostic]', {
        requestId: requestId || 'req-unknown',
        provider: String(provider || 'unknown'),
        model: String(model || 'unknown'),
        status: status || 0,
        category: category || categorizeAiStatus(status),
        payloadBytes: payloadSize || 0,
        message: cleanErr
    });
}

function logAiFailure(provider, model, status, errorMessage) {
    logAiDiagnostic({ provider, model, status, error: errorMessage });
}

async function getGeminiModels(geminiKey) {
    return ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash', 'gemini-flash-latest'];
}

async function callGeminiDirect(contents, systemInstruction, generationConfig, tools, model = 'gemini-2.5-flash', geminiKey = null, requestId = '', parentSignal = null) {
    const key = geminiKey || getAppToken('nizhal_gemini_key');
    if (!key) return { success: false, status: 401, error: 'No Gemini API key set', category: 'auth_error' };

    const payload = { contents, systemInstruction, generationConfig };
    if (tools) payload.tools = tools;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000); // Bounded 12s per call
    const cleanModel = String(model).replace(/^models\//, '');
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + cleanModel + ':generateContent';

    let abortHandler = null;
    if (parentSignal) {
        if (parentSignal.aborted) controller.abort();
        else {
            abortHandler = () => controller.abort();
            parentSignal.addEventListener('abort', abortHandler, { once: true });
        }
    }

    const payloadJson = JSON.stringify(payload);
    const payloadBytes = payloadJson.length;

    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': key
            },
            body: payloadJson,
            signal: controller.signal
        });

        let rawBody = '';
        let data = null;
        try {
            rawBody = await response.text();
            if (rawBody) {
                try {
                    data = JSON.parse(rawBody);
                } catch (_) {
                    // Non-JSON response (e.g. HTML 503 error page from reverse proxy)
                }
            }
        } catch (_) {}

        if (response.ok && data?.candidates?.[0]?.content?.parts) {
            const parts = data.candidates[0].content.parts;
            const funcCallPart = parts.find(p => p.functionCall);
            const text = parts.map(p => p.text).filter(Boolean).join('\n');
            if (funcCallPart || text) {
                return {
                    success: true,
                    text: text,
                    functionCall: funcCallPart ? funcCallPart.functionCall : null,
                    rawParts: parts,
                    model: cleanModel
                };
            }
        }

        let rawErrMsg = data?.error?.message || data?.error?.status || data?.error;
        if (!rawErrMsg && rawBody) {
            rawErrMsg = rawBody.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
        }
        if (!rawErrMsg) {
            rawErrMsg = response.statusText ? ('HTTP ' + response.status + ' ' + response.statusText) : ('HTTP ' + response.status);
        }
        const errStr = redactAiKey(typeof rawErrMsg === 'object' ? JSON.stringify(rawErrMsg) : String(rawErrMsg));
        const category = categorizeAiStatus(response.status);

        return {
            success: false,
            status: response.status,
            category: category,
            error: errStr,
            data: data ? { error: data.error } : null,
            payloadSize: payloadBytes,
            model: cleanModel
        };
    } catch (err) {
        const isTimeout = err.name === 'AbortError' || (parentSignal && parentSignal.aborted);
        const errMsg = isTimeout ? 'Request timed out (12s)' : (err.message || String(err));
        return {
            success: false,
            status: isTimeout ? 408 : 0,
            category: isTimeout ? 'timeout' : 'network_error',
            error: redactAiKey(String(errMsg)),
            payloadSize: payloadBytes,
            model: cleanModel
        };
    } finally {
        clearTimeout(timeoutId);
        if (parentSignal && abortHandler) {
            parentSignal.removeEventListener('abort', abortHandler);
        }
    }
}

const GROQ_MODELS = ['openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'];

async function callGroqDirect(messages, temperature = 0.7, max_tokens = 2048, modelIndex = 0, requestId = '', parentSignal = null) {
    const groqKey = getAppToken('nizhal_groq_key');
    if (!groqKey) return { success: false, status: 401, error: 'No Groq API key set', category: 'auth_error' };

    const model = GROQ_MODELS[modelIndex] || GROQ_MODELS[0];
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);
    if (parentSignal) {
        if (parentSignal.aborted) controller.abort();
        else parentSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    const payloadJson = JSON.stringify({
        model: model,
        messages: messages,
        temperature: temperature,
        max_tokens: max_tokens
    });
    const payloadBytes = payloadJson.length;

    try {
        const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + groqKey
            },
            body: payloadJson,
            signal: controller.signal
        });

        let rawBody = '';
        let data = null;
        try {
            rawBody = await response.text();
            if (rawBody) {
                try { data = JSON.parse(rawBody); } catch (_) {}
            }
        } catch (_) {}

        if (response.ok && data?.choices?.[0]?.message?.content) {
            return { success: true, text: data.choices[0].message.content, model: model };
        }

        let rawErr = data?.error?.message || data?.error;
        if (!rawErr && rawBody) {
            rawErr = rawBody.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
        }
        if (!rawErr) {
            rawErr = response.statusText ? ('HTTP ' + response.status + ' ' + response.statusText) : ('HTTP ' + response.status);
        }
        const errStr = redactAiKey(typeof rawErr === 'object' ? JSON.stringify(rawErr) : String(rawErr));
        const category = categorizeAiStatus(response.status);

        if ((response.status === 404 || response.status === 400) && modelIndex + 1 < GROQ_MODELS.length) {
            clearTimeout(timeoutId);
            return callGroqDirect(messages, temperature, max_tokens, modelIndex + 1, requestId);
        }

        return { success: false, status: response.status, category, error: errStr, data: data, model, payloadSize: payloadBytes };
    } catch (err) {
        const isTimeout = err.name === 'AbortError';
        const errStr = isTimeout ? 'Request timed out (20s)' : String(err.message || err);
        return { success: false, status: isTimeout ? 408 : 0, category: isTimeout ? 'timeout' : 'network_error', error: redactAiKey(errStr), model, payloadSize: payloadBytes };
    } finally {
        clearTimeout(timeoutId);
    }
}

async function callCerebrasDirect(messages, temperature = 0.7, max_tokens = 1024, requestId = '', parentSignal = null) {
    const cerebrasKey = getAppToken('nizhal_cerebras_key');
    if (!cerebrasKey) return { success: false, status: 401, error: 'No Cerebras API key set', category: 'auth_error' };

    const model = 'llama3.1-8b';
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);
    if (parentSignal) {
        if (parentSignal.aborted) controller.abort();
        else parentSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    const payloadJson = JSON.stringify({
        model: model,
        messages: messages,
        temperature: temperature,
        max_tokens: max_tokens
    });
    const payloadBytes = payloadJson.length;

    try {
        const response = await fetch('https://api.cerebras.ai/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + cerebrasKey
            },
            body: payloadJson,
            signal: controller.signal
        });

        let rawBody = '';
        let data = null;
        try {
            rawBody = await response.text();
            if (rawBody) {
                try { data = JSON.parse(rawBody); } catch (_) {}
            }
        } catch (_) {}

        if (response.ok && data?.choices?.[0]?.message?.content) {
            return { success: true, text: data.choices[0].message.content, model: model };
        }

        let rawErr = data?.error?.message || data?.error;
        if (!rawErr && rawBody) {
            rawErr = rawBody.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
        }
        if (!rawErr) {
            rawErr = response.statusText ? ('HTTP ' + response.status + ' ' + response.statusText) : ('HTTP ' + response.status);
        }
        const errStr = redactAiKey(typeof rawErr === 'object' ? JSON.stringify(rawErr) : String(rawErr));
        const category = categorizeAiStatus(response.status);

        return { success: false, data, status: response.status, category, error: errStr, payloadSize: payloadBytes };
    } catch (err) {
        const isTimeout = err.name === 'AbortError';
        return { success: false, status: isTimeout ? 408 : 0, category: isTimeout ? 'timeout' : 'network_error', error: redactAiKey(isTimeout ? 'Request timed out (20s)' : String(err.message || err)), payloadSize: payloadBytes };
    } finally {
        clearTimeout(timeoutId);
    }
}

async function callMistralDirect(messages, temperature = 0.7, max_tokens = 1024, requestId = '', parentSignal = null) {
    const mistralKey = getAppToken('nizhal_mistral_key');
    if (!mistralKey) return { success: false, status: 401, error: 'No Mistral API key set', category: 'auth_error' };

    const model = 'mistral-small-latest';
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);
    if (parentSignal) {
        if (parentSignal.aborted) controller.abort();
        else parentSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    const payloadJson = JSON.stringify({
        model: model,
        messages: messages,
        temperature: temperature,
        max_tokens: max_tokens
    });
    const payloadBytes = payloadJson.length;

    try {
        const response = await fetch('https://api.mistral.ai/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + mistralKey
            },
            body: payloadJson,
            signal: controller.signal
        });

        let rawBody = '';
        let data = null;
        try {
            rawBody = await response.text();
            if (rawBody) {
                try { data = JSON.parse(rawBody); } catch (_) {}
            }
        } catch (_) {}

        if (response.ok && data?.choices?.[0]?.message?.content) {
            return { success: true, text: data.choices[0].message.content, model: model };
        }

        let rawErr = data?.error?.message || data?.error;
        if (!rawErr && rawBody) {
            rawErr = rawBody.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
        }
        if (!rawErr) {
            rawErr = response.statusText ? ('HTTP ' + response.status + ' ' + response.statusText) : ('HTTP ' + response.status);
        }
        const errStr = redactAiKey(typeof rawErr === 'object' ? JSON.stringify(rawErr) : String(rawErr));
        const category = categorizeAiStatus(response.status);

        return { success: false, data, status: response.status, category, error: errStr, payloadSize: payloadBytes };
    } catch (err) {
        const isTimeout = err.name === 'AbortError';
        return { success: false, status: isTimeout ? 408 : 0, category: isTimeout ? 'timeout' : 'network_error', error: redactAiKey(isTimeout ? 'Request timed out (20s)' : String(err.message || err)), payloadSize: payloadBytes };
    } finally {
        clearTimeout(timeoutId);
    }
}

// --------------------------------------------------------------------------
// Orchestrator Fallback Engine (Gemini -> Groq -> Cerebras -> Mistral)
// --------------------------------------------------------------------------

async function callGeminiApi(requestBody, parentSignal = null) {
    const requestId = 'req-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const geminiKey = getAppToken('nizhal_gemini_key');
    const groqKey = getAppToken('nizhal_groq_key');
    const cerebrasKey = getAppToken('nizhal_cerebras_key');
    const mistralKey = getAppToken('nizhal_mistral_key');

    // Guard: wrong Gemini key format (AQ. instead of AIzaSy...)
    if (geminiKey && geminiKey.startsWith('AQ.')) {
        showFriendlyToast('Gemini API key must start with AIzaSy from Google AI Studio!');
        return {
            success: false,
            text: '⚠️ Thappaana Gemini Key! Gemini keys must start with AIzaSy from Google AI Studio. Settings-la sariyaana key podunga.',
            category: 'auth_error',
            requestId,
            attempted: []
        };
    }

    // Guard: no keys set at all
    if (!geminiKey && !groqKey && !cerebrasKey && !mistralKey) {
        showFriendlyToast('API Key illa! Settings-la poi Gemini allathu Groq key save pannunga');
        return {
            success: false,
            text: '⚠️ API Key illa! Settings-la poi unga Gemini allathu Groq API Key-a paste panni Save kudunga.',
            category: 'auth_error',
            requestId,
            attempted: []
        };
    }

    const contents = requestBody.contents || [];
    const systemInstruction = requestBody.systemInstruction;
    const generationConfig = requestBody.generationConfig;
    const tools = requestBody.tools;
    const hasImage = contents.some(c => c.parts && c.parts.some(p => p.inlineData));

    let lastErrorCategory = 'unknown_error';
    const attemptedProviders = [];
    const maxRetries = 2; // At most twice for transient 503 errors

    // Provider 1: Gemini (Bounded fallback chain: 2.5-flash -> 2.0-flash -> gemini-flash-latest)
    if (geminiKey) {
        const geminiModels = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-flash-latest'];
        let gemini503Retries = 0;

        for (const model of geminiModels) {
            if (parentSignal && parentSignal.aborted) break;

            let res = await callGeminiDirect(contents, systemInstruction, generationConfig, tools, model, geminiKey, requestId, parentSignal);

            if (res.success) {
                console.log('[AI] answered by:', 'Gemini', model, '(' + requestId + ')');
                return res;
            }

            let retried = 0;
            // Bounded 503/429 retry: at most 1 fast retry (~800ms) on active model
            if ((res.status === 503 || res.status === 429) && gemini503Retries === 0 && (!parentSignal || !parentSignal.aborted)) {
                gemini503Retries++;
                retried = 1;
                const backoffMs = Math.floor(800 + Math.random() * 400);
                console.warn('[AI] Gemini ' + model + ' returned HTTP ' + res.status + '. Fast retry (1/1) in ' + backoffMs + 'ms with jitter...');
                await new Promise(r => setTimeout(r, backoffMs));

                if (!parentSignal || !parentSignal.aborted) {
                    res = await callGeminiDirect(contents, systemInstruction, generationConfig, tools, model, geminiKey, requestId, parentSignal);
                    if (res.success) {
                        console.log('[AI] answered by:', 'Gemini', model, '(' + requestId + ')');
                        return res;
                    }
                }
            }

            lastErrorCategory = res.category || categorizeAiStatus(res.status);
            attemptedProviders.push({
                provider: 'Gemini',
                model,
                status: res.status,
                category: lastErrorCategory,
                retries: retried
            });

            logAiDiagnostic({
                requestId,
                provider: 'Gemini',
                model,
                status: res.status,
                category: lastErrorCategory,
                payloadSize: res.payloadSize,
                error: res.error
            });

            // Do not retry remaining models on authentication error (401/403) or malformed payload (400)
            if (res.status === 401 || res.status === 403 || res.status === 400) {
                break;
            }

            // If 503 occurs and user has configured a secondary provider (Groq/Cerebras/Mistral),
            // move immediately to the next configured provider instead of waiting through more Gemini models
            const hasSecondary = Boolean((groqKey && groqKey.trim()) || (cerebrasKey && cerebrasKey.trim()) || (mistralKey && mistralKey.trim()));
            if (res.status === 503 && hasSecondary) {
                console.warn('[AI Fallback Chain] Gemini 503. Fast-failing to configured secondary provider.');
                break;
            }
        }
    }

    // Skip text-only fallbacks if image is present
    if (hasImage) {
        const imgErr = '⚠️ Multi-modal image analysis failed on Gemini. Multi-modal inputs are only supported by Gemini.';
        return {
            success: false,
            text: imgErr,
            category: lastErrorCategory,
            requestId,
            attempted: attemptedProviders
        };
    }

    // Convert contents & systemInstruction into OpenAI-compatible messages format
    const systemPromptText = systemInstruction?.parts?.[0]?.text || '';
    const messages = [];
    if (systemPromptText) {
        messages.push({ role: 'system', content: systemPromptText });
    }
    contents.forEach(item => {
        const role = item.role === 'model' ? 'assistant' : 'user';
        const textParts = (item.parts || []).map(p => p.text).filter(Boolean).join('\n');
        if (textParts) {
            messages.push({ role, content: textParts });
        }
    });

    const temp = generationConfig?.temperature || 0.7;

    // Provider 2: Groq (only attempt if key is configured!)
    if (groqKey && groqKey.trim() !== '' && (!parentSignal || !parentSignal.aborted)) {
        let groqRes = await callGroqDirect(messages, temp, 2048, 0, requestId, parentSignal);
        let retried = 0;

        if (!groqRes.success && (groqRes.status === 503 || groqRes.status === 429) && (!parentSignal || !parentSignal.aborted)) {
            retried = 1;
            await new Promise(r => setTimeout(r, 800));
            if (!parentSignal || !parentSignal.aborted) {
                groqRes = await callGroqDirect(messages, temp, 2048, 0, requestId, parentSignal);
            }
        }

        if (groqRes.success) {
            console.log('[AI] answered by:', 'Groq', groqRes.model, '(' + requestId + ')');
            return groqRes;
        }

        lastErrorCategory = groqRes.category || categorizeAiStatus(groqRes.status);
        attemptedProviders.push({
            provider: 'Groq',
            model: groqRes.model || 'groq',
            status: groqRes.status,
            category: lastErrorCategory,
            retries: retried
        });
        logAiDiagnostic({
            requestId,
            provider: 'Groq',
            model: groqRes.model,
            status: groqRes.status,
            category: lastErrorCategory,
            payloadSize: groqRes.payloadSize,
            error: groqRes.error
        });
    }

    // Provider 3: Cerebras (only attempt if key is configured!)
    if (cerebrasKey && cerebrasKey.trim() !== '' && (!parentSignal || !parentSignal.aborted)) {
        const cerebrasModel = 'llama3.1-8b';
        let cerebrasRes = await callCerebrasDirect(messages, temp, 1024, requestId, parentSignal);
        let retried = 0;

        if (!cerebrasRes.success && (cerebrasRes.status === 503 || cerebrasRes.status === 429) && (!parentSignal || !parentSignal.aborted)) {
            retried = 1;
            await new Promise(r => setTimeout(r, 800));
            if (!parentSignal || !parentSignal.aborted) {
                cerebrasRes = await callCerebrasDirect(messages, temp, 1024, requestId, parentSignal);
            }
        }

        if (cerebrasRes.success) {
            console.log('[AI] answered by:', 'Cerebras', cerebrasModel, '(' + requestId + ')');
            return cerebrasRes;
        }

        lastErrorCategory = cerebrasRes.category || categorizeAiStatus(cerebrasRes.status);
        attemptedProviders.push({
            provider: 'Cerebras',
            model: cerebrasModel,
            status: cerebrasRes.status,
            category: lastErrorCategory,
            retries: retried
        });
        logAiDiagnostic({
            requestId,
            provider: 'Cerebras',
            model: cerebrasModel,
            status: cerebrasRes.status,
            category: lastErrorCategory,
            payloadSize: cerebrasRes.payloadSize,
            error: cerebrasRes.error
        });
    }

    // Provider 4: Mistral (only attempt if key is configured!)
    if (mistralKey && mistralKey.trim() !== '' && (!parentSignal || !parentSignal.aborted)) {
        const mistralModel = 'mistral-small-latest';
        let mistralRes = await callMistralDirect(messages, temp, 1024, requestId, parentSignal);
        let retried = 0;

        if (!mistralRes.success && (mistralRes.status === 503 || mistralRes.status === 429) && (!parentSignal || !parentSignal.aborted)) {
            retried = 1;
            await new Promise(r => setTimeout(r, 800));
            if (!parentSignal || !parentSignal.aborted) {
                mistralRes = await callMistralDirect(messages, temp, 1024, requestId, parentSignal);
            }
        }

        if (mistralRes.success) {
            console.log('[AI] answered by:', 'Mistral', mistralModel, '(' + requestId + ')');
            return mistralRes;
        }

        lastErrorCategory = mistralRes.category || categorizeAiStatus(mistralRes.status);
        attemptedProviders.push({
            provider: 'Mistral',
            model: mistralModel,
            status: mistralRes.status,
            category: lastErrorCategory,
            retries: retried
        });
        logAiDiagnostic({
            requestId,
            provider: 'Mistral',
            model: mistralModel,
            status: mistralRes.status,
            category: lastErrorCategory,
            payloadSize: mistralRes.payloadSize,
            error: mistralRes.error
        });
    }

    if (parentSignal && parentSignal.aborted) {
        lastErrorCategory = 'timeout';
    }

    // Report which providers were attempted and their HTTP status/error category without revealing keys
    const attemptedSummary = attemptedProviders.map(p => {
        const retryNote = p.retries > 0 ? (' (retried ' + p.retries + 'x)') : '';
        return p.provider + ' [HTTP ' + (p.status || 'ERR') + ' ' + (p.category || 'unknown') + retryNote + ']';
    }).join(', ');

    console.warn('[AI Fallback Chain] All attempted providers failed (' + requestId + '). Attempted: ' + (attemptedSummary || 'None'));

    const unconfigured = [];
    if (!groqKey) unconfigured.push('Groq');
    if (!cerebrasKey) unconfigured.push('Cerebras');
    if (!mistralKey) unconfigured.push('Mistral');
    const unconfiguredNote = unconfigured.length > 0 ? ('\n(Not configured in Settings: ' + unconfigured.join(', ') + ')') : '';

    // Generate accurate, actionable error message distinguishing 503 from auth errors
    let userMsg = '';
    if (lastErrorCategory === 'service_unavailable' || lastErrorCategory === 'server_error') {
        userMsg = '⚠️ AI Service Unavailable (HTTP 503). Google Gemini servers are overloaded.\nAttempted: ' + (attemptedSummary || 'Gemini') + '.' + unconfiguredNote + '\nTip: Configure a Groq or Cerebras API key in Settings for instant automatic fallback.';
    } else if (lastErrorCategory === 'auth_error') {
        userMsg = '⚠️ Authentication Error (HTTP 401/403). API key is invalid or unauthorized.\nAttempted: ' + (attemptedSummary || 'API Key') + '.\nSettings-la sariyaana API key podunga.';
    } else if (lastErrorCategory === 'rate_limit') {
        userMsg = '⚠️ Rate limit reach aayiduchu (Quota exceeded / 429).\nAttempted: ' + attemptedSummary + '.\nKonjam neram kazhichu try pannunga.';
    } else if (lastErrorCategory === 'timeout') {
        userMsg = '⚠️ AI Request timed out.\nAttempted: ' + attemptedSummary + '.\nInternet connection check panni thirumba try pannunga.';
    } else if (lastErrorCategory === 'bad_request') {
        userMsg = '⚠️ Request format thavaraaga irukku (Bad Request).\nAttempted: ' + attemptedSummary + '.';
    } else {
        userMsg = '⚠️ Ella AI models-um busy-ah irukku.\nAttempted: ' + attemptedSummary + '.' + unconfiguredNote;
    }

    showFriendlyToast(lastErrorCategory === 'service_unavailable' ? 'Gemini servers busy (HTTP 503). Retries exhausted.' : userMsg.split('\n')[0]);
    return {
        success: false,
        text: userMsg,
        category: lastErrorCategory,
        requestId,
        attempted: attemptedProviders
    };
}

function escapeHtml(text) {
    if (!text) return '';
    return String(text).replace(/[&<>"']/g, function(m) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[m];
    });
}

function linkify(text) {
    if (!text) return '';
    // Step 1: HTML entity escaping protects against XSS in untrusted AI/user strings
    const escaped = escapeHtml(String(text));

    // Step 2: Strictly match http/https URLs only
    const urlRegex = /(https?:\/\/[^\s<"'\x60]+)/g;
    return escaped.replace(urlRegex, rawUrl => {
        let cleanUrl = rawUrl;
        // Trim any trailing HTML entities if encoded quote was immediately adjacent
        cleanUrl = cleanUrl.replace(/(&(quot|apos|lt|gt|#039);).*$/, '');
        let trailing = '';
        const match = cleanUrl.match(/[.,!?;:)]+$/);
        if (match) {
            trailing = match[0];
            cleanUrl = cleanUrl.slice(0, -trailing.length);
        }
        try {
            const parsed = new URL(cleanUrl);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return rawUrl;
        } catch (e) {
            return rawUrl;
        }
        return '<a href="' + cleanUrl + '" target="_blank" rel="noopener noreferrer" class="inline-link">' + cleanUrl + '</a>' + trailing;
    });
}

async function signOutUser() {
    if (typeof firebase !== 'undefined' && firebase.apps.length && state.isAuthenticated) {
        await firebase.auth().signOut();
    } else {
        lockApp();
    }
}