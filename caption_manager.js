'use strict';

/**
 * Manages broadcasting captions to the overlay.
 */
class CaptionManager {
    constructor() {
        // No specific initialization needed for now
    }

    /**
     * Broadcasts text and duration to the overlay.
     * @param {string} text - The caption text.
     * @param {number} duration - The duration in milliseconds.
     * @param {Object} options - Timing options for synchronizing captions.
     */
    broadcastCaption(text, duration, options = {}) {
        this.sendMessage({
            action: 'captionUpdate',
            text: text,
            duration: duration,
            startOffsetMs: options.startOffsetMs || 0,
            startAtMs: options.startAtMs || null,
            immediate: !!options.immediate,
            sentAtMs: Date.now()
        });
    }

    broadcastImmediate(text) {
        this.broadcastCaption(text, 0, { immediate: true });
    }

    /**
     * Clears the caption on the overlay.
     */
    broadcastClear() {
        this.sendMessage({
            action: 'captionClear'
        });
    }

    broadcastPause() {
        this.sendMessage({
            action: 'captionPause',
            sentAtMs: Date.now()
        });
    }

    broadcastResume() {
        this.sendMessage({
            action: 'captionResume',
            sentAtMs: Date.now()
        });
    }

    /**
     * Helper to send messages to the background script/runtime.
     * @param {Object} data - The message payload.
     */
    sendMessage(data) {
        try {
            // Check if runtime is still valid
            if (chrome && chrome.runtime && chrome.runtime.id) {
                chrome.runtime.sendMessage(data).catch(err => {
                    // Catch "Extension context invalidated" in promise rejection too
                    if (err.message.includes('Extension context invalidated')) {
                        console.warn('TTS Extension context invalidated. Reload page.');
                    }
                });
            }
        } catch (e) {
            // Synchronous context error
            console.warn('TTS Extension context invalidated. Reload page.');
        }
    }
}
