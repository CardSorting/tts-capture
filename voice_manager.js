'use strict';

/**
 * VoiceManager handles voice listings, sorting, and persistence of TTS settings.
 * It is designed to be shared between popup and content scripts.
 */
class VoiceManager {
    constructor(voiceSelectElement = null, sourceSelectElement = null) {
        this.voiceSelect = voiceSelectElement;
        this.sourceSelect = sourceSelectElement;
        this.systemVoices = [];
        this.openaiVoices = [
            { name: 'alloy', lang: 'en-US', gender: 'neutral' },
            { name: 'echo', lang: 'en-US', gender: 'male' },
            { name: 'fable', lang: 'en-US', gender: 'neutral' },
            { name: 'onyx', lang: 'en-US', gender: 'male' },
            { name: 'nova', lang: 'en-US', gender: 'female' },
            { name: 'shimmer', lang: 'en-US', gender: 'female' }
        ];
        this.elevenLabsVoices = [];
        this.preferredVoice = null;
        this.isInitialized = false;
        this.loading = true;
        this.onVoicesLoaded = null; // Callback for when voices are ready
        this.hiddenVoices = new Set();
    }

    initialize() {
        this.updateSystemVoices();

        // Safety polling for system voices
        if (this.systemVoices.length === 0) {
            const poller = setInterval(() => {
                this.updateSystemVoices();
                if (this.systemVoices.length > 0) {
                    clearInterval(poller);
                    this.finishLoading();
                }
            }, 500);

            // Timeout after 5 seconds
            setTimeout(() => {
                clearInterval(poller);
                if (this.loading) {
                    this.finishLoading();
                }
            }, 5000);
        } else {
            this.finishLoading();
        }

        if (window.speechSynthesis) {
            window.speechSynthesis.onvoiceschanged = () => {
                this.updateSystemVoices();
                if (this.sourceSelect && this.sourceSelect.value === 'system') {
                    this.render();
                }
            };
        }
    }

    finishLoading() {
        this.loading = false;
        this.render();
        if (this.onVoicesLoaded) {
            this.onVoicesLoaded();
        }
        this.isInitialized = true;
    }

    async updateSystemVoices() {
        let synthVoices = [];
        if (window.speechSynthesis) {
            synthVoices = window.speechSynthesis.getVoices();
        }

        let extVoices = [];
        try {
            extVoices = await this.getExtensionVoices();
        } catch (e) {
            console.warn("Failed to get extension voices", e);
        }

        // Map extension voices to compatible format
        const mappedExtVoices = extVoices.map(v => ({
            name: v.voiceName,
            lang: v.lang,
            isExtensionVoice: true
        }));

        // Merge: Filter out extension voices that are already in synthesis (by name)
        // to prefer native synthesis if available (simplified assumption)
        // Actually, maybe we want to prefer extension voices? 
        // Let's just add unique ones.
        // Merge: Filter out synthesis voices that are already in extension voices (by name)
        // to prefer extension voices (chrome.tts) which are generally more reliable or same set
        console.log("Synth Voices:", synthVoices.length, synthVoices.map(v => v.name));
        console.log("Ext Voices:", extVoices.length, extVoices.map(v => v.voiceName));

        const extNames = new Set(mappedExtVoices.map(v => v.name));
        const uniqueSynthVoices = synthVoices.filter(v => !extNames.has(v.name));

        const allVoices = [...mappedExtVoices, ...uniqueSynthVoices];

        if (allVoices.length > 0) {
            this.systemVoices = allVoices.sort((a, b) => {
                const getScore = (voice) => {
                    let score = 0;
                    const name = voice.name.toLowerCase();
                    if (voice.lang && voice.lang.startsWith('en')) score += 5;
                    if (name.includes('natural')) score += 4;
                    if (name.includes('premium')) score += 3;
                    if (name.includes('google')) score += 2;
                    if (name.includes('enhanced')) score += 1;
                    return score;
                };
                return getScore(b) - getScore(a);
            });
            console.log("Total System Voices:", this.systemVoices.length);
        }
    }

    async getExtensionVoices() {
        // Check if we are in environment with chrome.tts (e.g. popup)
        if (typeof chrome !== 'undefined' && chrome.tts && chrome.tts.getVoices) {
            console.log("Fetching voices from chrome.tts directly");
            return new Promise(resolve => chrome.tts.getVoices(resolve));
        }
        // Else ask background
        console.log("Fetching voices from background via message");
        return new Promise(resolve => {
            chrome.runtime.sendMessage({ action: 'getTtsVoices' }, (response) => {
                if (response && response.success) {
                    console.log("Received voices from background:", response.voices.length);
                    resolve(response.voices);
                }
                else {
                    console.warn("Failed to get voices from background", response);
                    resolve([]);
                }
            });
        });
    }

    async loadElevenLabsVoices(apiKey) {
        if (!apiKey) {
            this.elevenLabsVoices = [];
            this.render();
            return;
        }

        try {
            const response = await new Promise((resolve, reject) => {
                chrome.runtime.sendMessage({ action: 'fetchElevenLabsVoices', apiKey }, (response) => {
                    if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
                    if (response && response.success) resolve(response);
                    else reject(new Error(response?.error || "Failed to fetch voices"));
                });
            });

            if (response.voices) {
                this.elevenLabsVoices = response.voices.map(v => ({
                    name: v.name,
                    id: v.voice_id,
                    lang: 'en-US' // Defaulting to en-US for now as ElevenLabs voices are often multilingual or English
                }));

                // User requested voice: Mimi (MmppTqCvERKxLVLjnfEY)
                const mimiId = 'MmppTqCvERKxLVLjnfEY';
                const hasMimi = this.elevenLabsVoices.find(v => v.id === mimiId);

                if (!hasMimi) {
                    this.elevenLabsVoices.unshift({
                        name: "Mimi",
                        id: mimiId,
                        lang: "en-US"
                    });
                }

                this.render();
            }
        } catch (e) {
            console.error("Error loading ElevenLabs voices:", e);
            // Maybe show error in UI?
            this.elevenLabsVoices = [{ name: "Error loading voices: " + e.message, id: "error", disabled: true }];
            this.render();
        }
    }

    getLangForVoice(voiceName) {
        if (!this.systemVoices.length) return null;
        const voice = this.systemVoices.find(v => v.name === voiceName);
        return voice ? voice.lang : null;
    }

    setSource(source) {
        this.render();
    }

    setPreferredVoice(voiceName) {
        this.preferredVoice = voiceName;
    }

    isLoading() {
        return this.loading;
    }

    /**
     * Renders the voice options into the select element.
     * Only works if voiceSelect is provided (Popup context).
     */
    render() {
        if (!this.voiceSelect || !this.sourceSelect) return;

        this.voiceSelect.innerHTML = '';
        const mode = this.sourceSelect.value;

        if (mode === 'openai') {
            this.openaiVoices.forEach(voice => {
                const option = document.createElement('option');
                option.textContent = `OpenAI - ${voice.name} (${voice.gender})`;
                option.value = voice.name;
                option.dataset.lang = voice.lang;
                this.voiceSelect.appendChild(option);
            });
        } else if (mode === 'elevenlabs') {
            if (this.elevenLabsVoices.length === 0) {
                const option = document.createElement('option');
                option.textContent = "Enter API Key to load voices...";
                this.voiceSelect.appendChild(option);
            } else {
                this.elevenLabsVoices.forEach(voice => {
                    const option = document.createElement('option');
                    option.textContent = voice.name;
                    option.value = voice.id; // Use ID for ElevenLabs
                    if (voice.disabled) option.disabled = true;
                    this.voiceSelect.appendChild(option);
                });
            }
        } else {
            if (this.loading && this.systemVoices.length === 0) {
                const option = document.createElement('option');
                option.textContent = "Loading voices...";
                this.voiceSelect.appendChild(option);
                return;
            }

            if (this.systemVoices.length === 0) {
                const option = document.createElement('option');
                option.textContent = "No system voices found";
                this.voiceSelect.appendChild(option);
            } else {
                this.systemVoices.forEach(voice => {
                    if (this.hiddenVoices.has(voice.name)) return;

                    const option = document.createElement('option');
                    let label = `${voice.name} (${voice.lang})`;
                    if (voice.name.toLowerCase().match(/(google|premium|natural|enhanced)/)) {
                        label = `✨ ${label}`;
                    }
                    option.textContent = label;
                    option.value = voice.name;
                    option.dataset.lang = voice.lang;
                    this.voiceSelect.appendChild(option);
                });
            }
        }

        // Attempt to select preferred voice
        if (this.preferredVoice) {
            this.selectVoice(this.preferredVoice);
        }
    }

    selectVoice(voiceName) {
        if (!this.voiceSelect) return;

        const normalize = s => s.replace(/\u00A0/g, ' ').trim();
        const target = normalize(voiceName);
        const options = Array.from(this.voiceSelect.options);

        const match = options.find(opt => normalize(opt.value) === target);
        if (match) {
            this.voiceSelect.value = match.value;
        }
    }

    async loadSettings() {
        return new Promise((resolve) => {
            chrome.storage.local.get(['ttsSettings', 'hiddenVoices'], (result) => {
                const settings = result.ttsSettings || {};
                if (result.hiddenVoices) {
                    this.hiddenVoices = new Set(result.hiddenVoices);
                }
                resolve(settings);
            });
        });
    }

    async saveSettings(settings) {
        // Prevent saving "Loading..." state
        if (this.loading && settings.source === 'system') return;

        await chrome.storage.local.set({
            ttsSettings: settings,
            hiddenVoices: Array.from(this.hiddenVoices) // Persist hidden voices
        });
    }

    hideVoice(voiceName) {
        this.hiddenVoices.add(voiceName);
        this.render();
        // Trigger save? We might need to pass settings or just update the hiddenVoices part separately
        // For simplicity, lets just save the hidden voices to storage directly here to avoid needing the full settings object
        chrome.storage.local.set({ hiddenVoices: Array.from(this.hiddenVoices) });
    }

    restoreHidden() {
        this.hiddenVoices.clear();
        this.render();
        chrome.storage.local.set({ hiddenVoices: [] });
    }
}

// Export for module usage if needed (though mostly loaded via script tag)
if (typeof module !== 'undefined' && module.exports) {
    module.exports = VoiceManager;
} else {
    // Ensure global availability
    window.VoiceManager = VoiceManager;
}
