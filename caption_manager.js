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
     */
    broadcastCaption(text, duration) {
        this.sendMessage({
            action: 'captionUpdate',
            text: text,
            duration: duration
        });
    }

    /**
     * Clears the caption on the overlay.
     */
    broadcastClear() {
        this.sendMessage({
            action: 'captionClear'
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
