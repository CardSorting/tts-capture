'use strict';

/**
 * Strategy Interface for TTS Downloaders
 * async downloadMessage(text, settings) -> Promise<Blob[]>
 */

class DownloadManager {
    constructor(ttsReader) {
        this.ttsReader = ttsReader; // Reference to main reader for utilities like splitting
        this.strategies = {
            'openai': new OpenAIDownloader(ttsReader),
            'elevenlabs': new ElevenLabsDownloader(ttsReader),
            'system': new GoogleTTSDownloader() // "System" maps to Google TTS for download
        };
    }

    async download(messages, settings, onProgress) {
        // Fallback or validation
        // If voice name implies a specific system voice (e.g. contains "Google"), and source is 'openai', force system?
        // No, let's trust the source but log it.
        // console.log("Download request:", settings);

        // Quick fix for the reported issue: If voice has "Google" in it, it's definitely not OpenAI.
        let strategyName = settings.source === 'openai' ? 'openai' : (settings.source === 'elevenlabs' ? 'elevenlabs' : 'system');
        if (settings.voiceName && settings.voiceName.includes('Google') && strategyName === 'openai') {
            console.warn("Mismatch detected: OpenAI source but Google voice. Switching to system strategy.");
            strategyName = 'system';
        }

        const downloader = this.strategies[strategyName];

        if (!downloader) {
            throw new Error(`No downloader strategy for source: ${settings.source}`);
        }

        const zip = new JSZip();

        // Process messages
        for (let i = 0; i < messages.length; i++) {
            const text = messages[i];
            if (onProgress) onProgress(`Converting message ${i + 1}/${messages.length}...`);

            try {
                const audioBlobs = await downloader.downloadMessage(text, settings, this.ttsReader);

                // Combine blobs
                const combinedBlob = new Blob(audioBlobs, { type: 'audio/mpeg' });

                // Add to ZIP
                let filename = `message_${i + 1}_${text.substring(0, 20).replace(/[^a-z0-9]/gi, '_')}.mp3`;
                zip.file(filename, combinedBlob);
            } catch (e) {
                console.error(`Failed to download message ${i + 1}`, e);
                // We continue with other messages? Or fail hard?
                // Let's note it in the zip? OR just fail.
                // User probably wants to know.
                throw e;
            }
        }

        if (onProgress) onProgress("Zipping files...");
        const content = await zip.generateAsync({ type: "blob" });
        return content;
    }
}

class OpenAIDownloader {
    constructor(ttsReader) {
        this.ttsReader = ttsReader;
    }

    async downloadMessage(text, settings) {
        // 1. Split
        const chunks = this.ttsReader.splitTextIntoChunks(text);
        const audioBlobs = [];
        // Helper validation
        const getValidVoice = (v) => {
            const valid = ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'];
            return valid.includes(v) ? v : 'alloy';
        };
        const voice = getValidVoice(settings.voiceName);

        // 2. Fetch
        for (let chunk of chunks) {
            if (!settings.apiKey) throw new Error("OpenAI API Key required");

            const base64Data = await this.ttsReader.openAIClient.fetchSpeechRaw(
                chunk,
                voice,
                settings.apiKey,
                settings.rate || 1.0
            );

            const res = await fetch(base64Data);
            const blob = await res.blob();
            audioBlobs.push(blob);
        }
        return audioBlobs;
    }
}

class ElevenLabsDownloader {
    constructor(ttsReader) {
        this.ttsReader = ttsReader;
    }

    async downloadMessage(text, settings) {
        // 1. Split
        // ElevenLabs has higher limits but chunking is good for consistency. 
        // Using existing chunking logic.
        const chunks = this.ttsReader.splitTextIntoChunks(text);
        const audioBlobs = [];

        const voiceId = settings.voiceName; // Voice ID is stored in voiceName for ElevenLabs
        const apiKey = settings.elevenLabsApiKey;

        if (!apiKey) throw new Error("ElevenLabs API Key required");
        if (!voiceId) throw new Error("Voice ID required");

        // 2. Fetch
        for (let chunk of chunks) {
            const response = await new Promise((resolve, reject) => {
                chrome.runtime.sendMessage({
                    action: 'generateElevenLabsSpeech',
                    text: chunk,
                    voiceId: voiceId,
                    apiKey: apiKey
                }, response => {
                    if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
                    if (response && response.success) resolve(response);
                    else reject(new Error(response?.error || 'ElevenLabs generation failed'));
                });
            });

            const res = await fetch(response.audioData);
            const blob = await res.blob();
            audioBlobs.push(blob);
        }

        return audioBlobs;
    }
}

class GoogleTTSDownloader {
    async downloadMessage(text, settings) {
        // Google TTS (translate_tts) has a char limit of ~200 chars usually if not tokenized.
        // However, for simple usage we might need to be careful.
        // Many unofficial usages split at 100 chars.
        // Let's use a conservative chunk size.
        const chunks = this.splitIntoSmallChunks(text, 200);
        const audioBlobs = [];

        // Prioritize explicit lang, then parse voice name, then default
        const lang = settings.lang || settings.voiceName || 'en';

        for (let chunk of chunks) {
            const blob = await this.fetchGoogleTTS(chunk, lang);
            audioBlobs.push(blob);
        }
        return audioBlobs;
    }

    async fetchGoogleTTS(text, lang) {
        // Map voice names to lang codes if possible, or just default to 'en'
        // If voiceName is "Google US English", we might parse it.
        // For now, let's assume 'en' default or try to use passed lang.
        // Check if lang is provided or infer from voice name string (e.g. "Google US English (en-US)")
        let targetLang = 'en';

        if (lang) {
            console.log('[TTS Debug] fetchGoogleTTS input lang:', lang);
            // Priority 1: Direct code (e.g. 'zh-HK', 'en-US') - length check or pattern
            if (lang.match(/^[a-z]{2}(-[a-z]{2})?$/i)) {
                targetLang = lang;
            }
            // Priority 2: Parse from Name (e.g. "Google ... (zh-HK)")
            else {
                const match = lang.match(/[\(\uff08](.*?)[\)\uff09]/);
                if (match && match[1]) {
                    targetLang = match[1];
                }
            }
            console.log('[TTS Debug] fetchGoogleTTS resolved targetLang:', targetLang);
        }

        // Encode
        const q = encodeURIComponent(text);
        const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${q}&tl=${targetLang}&client=tw-ob`;
        console.log(`[GoogleTTS] Fetching: ${url}`); // Debug log

        // Always fetch via background.js to avoid CORS blocking in content script
        return new Promise((resolve, reject) => {
            chrome.runtime.sendMessage({
                action: 'proxyFetch',
                url: url
            }, async response => {
                if (chrome.runtime.lastError) {
                    return reject(new Error(chrome.runtime.lastError.message));
                }
                if (response && response.success) {
                    // response.data is base64
                    const res = await fetch(response.data);
                    const blob = await res.blob();
                    resolve(blob);
                } else {
                    reject(new Error(response.error || 'Failed to fetch Google TTS'));
                }
            });
        });
    }

    splitIntoSmallChunks(text, maxLength) {
        const chunks = [];
        let current = "";

        // Very simple split by words to avoid breaking words
        const words = text.split(/\s+/);

        for (let word of words) {
            if ((current.length + word.length + 1) <= maxLength) {
                current += (current ? " " : "") + word;
            } else {
                if (current) chunks.push(current);
                current = word;
                // Handle single huge word?
                if (current.length > maxLength) {
                    // Hard chop
                    chunks.push(current.substring(0, maxLength));
                    current = current.substring(maxLength); // Remaining... logic slightly flawed for huge words but rare.
                }
            }
        }
        if (current) chunks.push(current);
        return chunks;
    }
}
