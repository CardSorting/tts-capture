'use strict';

/**
 * Manages the auto-play functionality, specifically monitoring message containers
 * for completion of streaming text before triggering playback..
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
        this.isGenerating = config.isGenerating || (() => false);
        this.extractMessageText = config.extractMessageText || (container => {
            const body = container.querySelector('.markdown') || container.querySelector('.prose');
            return body ? (body.textContent || body.innerText || '').trim() : '';
        });

        // Track active observers to prevent memory leaks
        // Map<ContainerElement, { observer: MutationObserver, timeout: TimeoutID, safetyTimeout: TimeoutID }>
        this.activeMonitors = new Map();

        // Constants
        this.DEBOUNCE_DELAY_MS = 2000;
        this.MAX_WAIT_TIME_MS = 900000; // 15 minutes max wait safety
        this.GENERATION_RECHECK_MS = 1000;
        this.CLEANUP_INTERVAL_MS = 10000; // Check for detached nodes every 10s

        // Start periodic cleanup
        this.cleanupInterval = setInterval(() => this.checkDetachedNodes(), this.CLEANUP_INTERVAL_MS);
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
        let safetyTimeoutId;

        const scheduleComplete = (delay = this.DEBOUNCE_DELAY_MS) => {
            if (timeoutId) clearTimeout(timeoutId);
            timeoutId = setTimeout(onComplete, delay);
            const monitor = this.activeMonitors.get(container);
            if (monitor) monitor.timeoutId = timeoutId;
        };

        const onComplete = () => {
            if (!container.isConnected) {
                this.cleanupMonitor(container);
                return;
            }

            if (this.isGenerating(container)) {
                scheduleComplete(this.GENERATION_RECHECK_MS);
                return;
            }

            this.cleanupMonitor(container);
            this.debugLog('AutoPlayManager: Message generation assumed complete.');

            const finalText = this.extractMessageText(container);
            if (finalText && this.onMessageComplete) {
                this.onMessageComplete(finalText, container);
            }
        };

        const observer = new MutationObserver(() => {
            // Activity detected, reset timer
            scheduleComplete();
        });

        // Start observing
        observer.observe(container, {
            childList: true,
            subtree: true,
            characterData: true
        });

        // Set initial timeout (in case it was already done or paused)
        scheduleComplete();

        // Set Safety Timeout (Hard stop)
        safetyTimeoutId = setTimeout(() => {
            this.debugLog('AutoPlayManager: Safety timeout reached. Stopping monitor.');
            this.cleanupMonitor(container);
        }, this.MAX_WAIT_TIME_MS);

        // Track state
        this.activeMonitors.set(container, { observer, timeoutId, safetyTimeoutId });
    }

    /**
     * Periodically checks for and removes monitors on detached nodes.
     */
    checkDetachedNodes() {
        for (const [container, _] of this.activeMonitors) {
            if (!document.body.contains(container)) {
                this.debugLog('AutoPlayManager: Detected detached node, cleaning up.');
                this.cleanupMonitor(container);
            }
        }
    }

    /**
     * Cleans up resources for a single container.
     * @param {HTMLElement} container 
     */
    cleanupMonitor(container) {
        const monitor = this.activeMonitors.get(container);
        if (monitor) {
            if (monitor.timeoutId) clearTimeout(monitor.timeoutId);
            if (monitor.safetyTimeoutId) clearTimeout(monitor.safetyTimeoutId);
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
        if (this.cleanupInterval) {
            clearInterval(this.cleanupInterval);
            this.cleanupInterval = null;
        }
    }
}
