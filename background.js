'use strict';

// Background script for ChatGPT TTS Reader
// Handles OpenAI API calls to bypass Content Security Policy (CSP) on the content page

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'generateSpeech') {
        handleGenerateSpeech(request)
            .then(sendResponse)
            .catch(error => sendResponse({ success: false, error: error.message }));
        return true; // Keep the message channel open for async response
    }
    if (request.action === 'proxyFetch') {
        handleProxyFetch(request)
            .then(sendResponse)
            .catch(error => sendResponse({ success: false, error: error.message }));
        return true;
    }
    if (request.action === 'openOverlay') {
        handleOpenOverlay()
            .then(sendResponse)
            .catch(error => sendResponse({ success: false, error: error.message }));
        return true;
    }
    if (request.action === 'generateElevenLabsSpeech') {
        handleGenerateElevenLabsSpeech(request)
            .then(sendResponse)
            .catch(error => sendResponse({ success: false, error: error.message }));
        return true;
    }
    if (request.action === 'fetchElevenLabsVoices') {
        handleFetchElevenLabsVoices(request)
            .then(sendResponse)
            .catch(error => sendResponse({ success: false, error: error.message }));
        return true;
    }
    if (request.action === 'getTtsVoices') {
        handleGetTtsVoices().then(sendResponse);
        return true;
    }
    if (request.action === 'speakSystemTts') {
        handleSpeakSystemTts(request).then(sendResponse);
        return true;
    }
    if (request.action === 'stopSystemTts') {
        chrome.tts.stop();
        sendResponse({ success: true });
        return false;
    }
    if (request.action === 'captionUpdate' || request.action === 'captionClear' || request.action === 'captionPause' || request.action === 'captionResume') {
        // Relay to all other parts of the extension (like the overlay page)
        chrome.runtime.sendMessage(request).catch(() => { });
        return false;
    }
    if (request.action === 'sendTtsEngineEvent') {
        handleSendTtsEngineEvent(request)
            .then(sendResponse)
            .catch(error => sendResponse({ success: false, error: error.message }));
        return true;
    }
});

async function handleSendTtsEngineEvent(request) {
    try {
        const response = await fetch(`http://localhost:8000/${request.endpoint}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(request.payload)
        });
        return { success: response.ok };
    } catch (error) {
        console.warn("Failed to contact VTuber engine via background fetch:", error);
        return { success: false, error: error.message };
    }
}

async function handleProxyFetch(request) {
    try {
        const response = await fetch(request.url, {
            method: 'GET',
            credentials: 'omit'
        });
        if (!response.ok) {
            console.error(`Proxy fetch failed: ${response.status} ${response.statusText}`);
            throw new Error(`Fetch failed: ${response.status}`);
        }
        const blob = await response.blob();
        const base64 = await blobToBase64(blob);
        return { success: true, data: base64 };
    } catch (error) {
        console.error("Proxy fetch error:", error);
        return { success: false, error: error.message };
    }
}

async function handleGenerateSpeech(request) {
    const { text, voice, apiKey, rate } = request;

    try {
        const response = await fetch('https://api.openai.com/v1/audio/speech', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                model: 'tts-1',
                input: text,
                voice: voice,
                speed: rate
            })
        });

        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`OpenAI API Error (${response.status}): ${errorText}`);
        }

        const blob = await response.blob();
        const base64Data = await blobToBase64(blob);

        return { success: true, audioData: base64Data };

    } catch (error) {
        console.error('TTS Generation failed:', error);
        throw error;
    }
}

function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result); // Returns "data:audio/mpeg;base64,..."
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });
}

let overlayWindowId = null;

chrome.windows.onRemoved.addListener((windowId) => {
    if (windowId === overlayWindowId) {
        overlayWindowId = null;
    }
});

async function handleOpenOverlay() {
    if (overlayWindowId !== null) {
        try {
            // Check if window still exists
            const win = await chrome.windows.get(overlayWindowId);
            if (win) {
                // Already open, close it (Toggle off)
                await chrome.windows.remove(overlayWindowId);
                overlayWindowId = null;
                return { success: true, message: 'Overlay closed' };
            }
        } catch (e) {
            // Window doesn't exist anymore
            overlayWindowId = null;
        }
    }

    // Create new window (Toggle on)
    const win = await chrome.windows.create({
        url: 'overlay.html',
        type: 'popup',
        width: 800,
        height: 400
    });
    overlayWindowId = win.id;
    return { success: true, message: 'New overlay created' };
}
async function handleGenerateElevenLabsSpeech(request) {
    const { text, voiceId, apiKey } = request; // voiceId is the ElevenLabs voice ID

    try {
        const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
            method: 'POST',
            headers: {
                'xi-api-key': apiKey,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                text: text,
                model_id: "eleven_monolingual_v1", // Default model, can be parameterized later
                voice_settings: {
                    stability: 0.5,
                    similarity_boost: 0.75
                }
            })
        });

        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`ElevenLabs API Error (${response.status}): ${errorText}`);
        }

        const blob = await response.blob();
        const base64Data = await blobToBase64(blob);

        return { success: true, audioData: base64Data };

    } catch (error) {
        console.error('ElevenLabs TTS Generation failed:', error);
        throw error;
    }
}

async function handleFetchElevenLabsVoices(request) {
    const { apiKey } = request;
    try {
        const response = await fetch('https://api.elevenlabs.io/v1/voices', {
            method: 'GET',
            headers: {
                'xi-api-key': apiKey
            }
        });

        if (!response.ok) {
            throw new Error(`ElevenLabs Voices Error: ${response.status}`);
        }

        const data = await response.json();
        return { success: true, voices: data.voices };
    } catch (error) {
        console.error("ElevenLabs voices fetch error:", error);
        throw error;
    }
}

async function handleGetTtsVoices() {
    try {
        const voices = await new Promise(resolve => chrome.tts.getVoices(resolve));
        return { success: true, voices };
    } catch (error) {
        return { success: false, error: error.message };
    }
}

async function handleSpeakSystemTts(request) {
    const { text, voiceName, rate, emitCaptions, captionDuration } = request;
    return new Promise((resolve) => {
        const options = {
            voiceName: voiceName,
            rate: Number(rate) || 1.0,
            onEvent: (event) => {
                if (emitCaptions && event.type === 'start') {
                    chrome.runtime.sendMessage({
                        action: 'captionUpdate',
                        text,
                        duration: captionDuration || ((text.length * 80) / (Number(rate) || 1.0)),
                        sentAtMs: Date.now()
                    }).catch(() => { });
                }

                if (emitCaptions && typeof event.charIndex === 'number' && (event.type === 'word' || event.type === 'sentence')) {
                    chrome.runtime.sendMessage({
                        action: 'captionUpdate',
                        text: getCaptionTextAtBoundary(text, event.charIndex),
                        duration: 0,
                        immediate: true,
                        sentAtMs: Date.now()
                    }).catch(() => { });
                }

                if (event.type === 'end' || event.type === 'interrupted' || event.type === 'cancelled' || event.type === 'error') {
                    resolve({ success: true, event: event.type });
                }
            }
        };
        chrome.tts.speak(text, options);
    });
}

function getCaptionTextAtBoundary(text, charIndex) {
    const safeIndex = Math.max(0, Math.min(Number(charIndex) || 0, text.length));
    const nextBreak = text.slice(safeIndex).search(/\s/);
    const endIndex = nextBreak === -1 ? text.length : safeIndex + nextBreak;

    return text.slice(0, endIndex).trim() || text.trim();
}
