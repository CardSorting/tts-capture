'use strict';

/**
 * Manages the auto-play functionality, specifically monitoring message containers
 * for completion of streaming text before triggering playback.
 */
class AutoPlayManager {
    /**
     * @param {Object} config - Configuration options
     * @param {Function} config.onMessageComplete - Callback when a message is ready to play. Receives (text, container).
     * @param {Function} config.onDebugLog - Optional logger callback.
     */
    constructor(config) {
        this.onMessageComplete = config.onMessageComplete;
        this.debugLog = config.onDebugLog || console.log;

        // Track active observers to prevent memory leaks
        // Map<ContainerElement, { observer: MutationObserver, timeout: TimeoutID }>
        this.activeMonitors = new Map();

        // Constants
        this.DEBOUNCE_DELAY_MS = 2000;
    }

    /**
     * Starts monitoring a message container for completion.
     * @param {HTMLElement} container - The message container element.
     */
    handleNewMessage(container) {
        if (!container) return;

        if (this.activeMonitors.has(container)) {
            this.debugLog('AutoPlayManager: Already monitoring this container.');
            return;
        }

        this.debugLog('AutoPlayManager: Starting monitor for new message container.');
        this.monitorMessage(container);
    }

    /**
     * Internal method to setup observation and debounce logic.
     * @param {HTMLElement} container 
     */
    monitorMessage(container) {
        let timeoutId;

        const onComplete = () => {
            this.cleanupMonitor(container);
            this.debugLog('AutoPlayManager: Message generation assumed complete.');

            // Extract final text
            const markdownDiv = container.querySelector('.markdown') || container.querySelector('.prose');
            const finalText = markdownDiv ? (markdownDiv.textContent || markdownDiv.innerText) : "";

            if (finalText && this.onMessageComplete) {
                this.onMessageComplete(finalText, container);
            }
        };

        const observer = new MutationObserver(() => {
            // Activity detected, reset timer
            if (timeoutId) clearTimeout(timeoutId);
            timeoutId = setTimeout(onComplete, this.DEBOUNCE_DELAY_MS);
        });

        // Start observing
        observer.observe(container, {
            childList: true,
            subtree: true,
            characterData: true
        });

        // Set initial timeout (in case it was already done or paused)
        timeoutId = setTimeout(onComplete, this.DEBOUNCE_DELAY_MS);

        // Track state
        this.activeMonitors.set(container, { observer, timeoutId });
    }

    /**
     * Cleans up resources for a single container.
     * @param {HTMLElement} container 
     */
    cleanupMonitor(container) {
        const monitor = this.activeMonitors.get(container);
        if (monitor) {
            if (monitor.timeoutId) clearTimeout(monitor.timeoutId);
            if (monitor.observer) monitor.observer.disconnect();
            this.activeMonitors.delete(container);
        }
    }

    /**
     * Resets all state and stops all monitoring.
     */
    reset() {
        this.activeMonitors.forEach((monitor, container) => {
            this.cleanupMonitor(container);
        });
        this.activeMonitors.clear();
    }

    /**
     * Alias for reset, to be called when the manager is no longer needed.
     */
    dispose() {
        this.reset();
    }
}
