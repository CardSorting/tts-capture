'use strict';

/**
 * OBS Caption Overlay Logic
 * Listens for caption updates from the ChatGPT TTS Reader extension.
 */

const buffer1 = document.getElementById('caption-buffer-1');
const buffer2 = document.getElementById('caption-buffer-2');
const body = document.body;
const CAPTION_TIMING_OFFSET_MS = 0;

let activeBuffer = buffer1;
let inactiveBuffer = buffer2;
let pendingCaptionTimers = [];

let typingInterval = null;

// Listen for messages from the background script
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'captionUpdate') {
        const transitOffsetMs = request.sentAtMs ? Date.now() - request.sentAtMs : 0;
        queueCaptionUpdate(request, transitOffsetMs);
    } else if (request.action === 'captionClear') {
        clearCaption();
    } else if (request.action === 'captionPause') {
        const transitOffsetMs = request.sentAtMs ? Date.now() - request.sentAtMs : 0;
        pausePendingCaptionTimers(transitOffsetMs);
        engine.pause(transitOffsetMs);
    } else if (request.action === 'captionResume') {
        const transitOffsetMs = request.sentAtMs ? Date.now() - request.sentAtMs : 0;
        resumePendingCaptionTimers(transitOffsetMs);
        engine.resume(transitOffsetMs);
    }
});

function queueCaptionUpdate(request, transitOffsetMs) {
    if (request.immediate || !request.startAtMs) {
        updateCaption(request.text, request.duration, (request.startOffsetMs || 0) + transitOffsetMs, request.immediate);
        return;
    }

    const startAtMs = Number(request.startAtMs);
    const entry = {
        request,
        startAtMs,
        targetTimeMs: startAtMs + CAPTION_TIMING_OFFSET_MS,
        timeoutId: null,
        remainingMs: null
    };

    schedulePendingCaption(entry);
}

function schedulePendingCaption(entry) {
    const delayMs = entry.targetTimeMs - Date.now();
    let timeoutId = null;
    if (delayMs > 0) {
        timeoutId = setTimeout(() => {
            pendingCaptionTimers = pendingCaptionTimers.filter(timer => timer !== entry);
            updateCaption(entry.request.text, entry.request.duration, Date.now() - entry.startAtMs, false);
        }, delayMs);
        entry.timeoutId = timeoutId;
        pendingCaptionTimers.push(entry);
    } else {
        updateCaption(entry.request.text, entry.request.duration, Date.now() - entry.startAtMs, false);
    }
}

function clearPendingCaptionTimers() {
    pendingCaptionTimers.forEach(entry => clearTimeout(entry.timeoutId));
    pendingCaptionTimers = [];
}

function pausePendingCaptionTimers(transitOffsetMs = 0) {
    pendingCaptionTimers.forEach(entry => {
        clearTimeout(entry.timeoutId);
        entry.timeoutId = null;
        entry.remainingMs = Math.max(0, entry.targetTimeMs - Date.now() + Math.max(0, Number(transitOffsetMs) || 0));
    });
}

function resumePendingCaptionTimers(transitOffsetMs = 0) {
    const transit = Math.max(0, Number(transitOffsetMs) || 0);
    const entries = [...pendingCaptionTimers];
    pendingCaptionTimers = [];

    entries.forEach(entry => {
        entry.targetTimeMs = Date.now() + Math.max(0, (entry.remainingMs || 0) - transit);
        entry.remainingMs = null;
        schedulePendingCaption(entry);
    });
}

/**
 * CaptionEngine: Handles high-precision text rendering synced to audio.
 * Uses requestAnimationFrame for frame-perfect timing and drift elimination.
 */
class CaptionEngine {
    constructor(displayFn, onComplete, checkOverflow) {
        this.displayFn = displayFn; // Callback to render text
        this.onComplete = onComplete; // Callback when finished
        this.checkOverflow = checkOverflow; // Callback to check if text is too large
        this.rafId = null;
        this.startTime = 0;
        this.wordSequence = []; // { text, endTime }
        this.duration = 0;
        this.isRunning = false;
        this.isPaused = false;
        this.pauseTime = 0;
        this.startIndex = 0; // Index of the first word on the current "page"
        this.lastText = null; // Track last rendered text to optimize DOM updates
    }

    start(text, duration, startOffsetMs = 0) {
        this.stop(); // Clear previous

        if (!text || !text.trim()) return;

        const normalizedOffset = Math.max(0, Math.min((Number(startOffsetMs) || 0) - CAPTION_TIMING_OFFSET_MS, duration));

        // 1. Analyze text and calculate relative timings
        this.wordSequence = this.analyzeText(text, duration);
        this.duration = duration;

        // 2. Initial state
        this.startIndex = 0;
        this.lastText = null;
        this.displayFn("");
        this.startTime = performance.now() - normalizedOffset;
        this.isRunning = true;
        this.isPaused = false;

        // 3. Start Loop
        this.tick();
    }

    stop() {
        this.isRunning = false;
        this.isPaused = false;
        if (this.rafId) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
        }
    }

    pause(transitOffsetMs = 0) {
        if (!this.isRunning || this.isPaused) return;

        this.startTime += Math.max(0, Number(transitOffsetMs) || 0);
        this.isPaused = true;
        this.pauseTime = performance.now();
        if (this.rafId) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
        }
    }

    resume(transitOffsetMs = 0) {
        if (!this.isPaused) return;

        const pauseDuration = performance.now() - this.pauseTime - Math.max(0, Number(transitOffsetMs) || 0);
        this.startTime += Math.max(0, pauseDuration);
        this.isPaused = false;
        this.isRunning = true;
        this.tick();
    }

    tick() {
        if (!this.isRunning) return;

        const now = performance.now();
        const elapsed = now - this.startTime;

        // Construct the words to be displayed
        const visibleWords = [];
        let currentWordIndex = -1;

        // Collect words that should be visible AND are within current page (>= startIndex)
        for (let i = this.startIndex; i < this.wordSequence.length; i++) {
            if (this.wordSequence[i].startTime <= elapsed) {
                visibleWords.push(this.wordSequence[i].word);
                currentWordIndex = i;
            } else {
                break; // Future words
            }
        }

        // Only update DOM if text has changed
        const currentText = visibleWords.join(" ");
        if (currentText !== this.lastText) {
            this.displayFn(visibleWords, currentWordIndex - this.startIndex);
            this.lastText = currentText;

            // Check for overflow AFTER rendering
            if (this.checkOverflow && this.checkOverflow()) {
                // If we overflowed with the latest word(s)
                if (currentWordIndex >= this.startIndex) {
                    // The latest word caused overflow. Make it the start of the new page.
                    // But if the word ITSELF is too big, this might loop. Assuming it fits alone.
                    // If we are already at just 1 word (startIndex == currentWordIndex), we can't do anything but clip.
                    // So only split if we have multiple words or we just added one.

                    // Strategy: clearer to just set start index to the LAST added word (currentWordIndex).
                    // This means the previous page ends at currentWordIndex - 1.
                    // The new page starts at currentWordIndex.

                    // Optimization: If currentWordIndex == startIndex, it means a SINGLE word is too big. 
                    // We can't split it. Ignore overflow to avoid infinite loop or flickering.
                    if (currentWordIndex > this.startIndex) {
                        this.startIndex = currentWordIndex;
                        // Recalculate text for this frame immediately
                        this.lastText = this.wordSequence[this.startIndex].word;
                        this.displayFn([this.lastText], 0);
                    }
                }
            }
        }

        if (elapsed < this.duration + 1000) { // Keep running a bit longer (1s) to let it linguering briefly
            this.rafId = requestAnimationFrame(() => this.tick());
        } else {
            this.isRunning = false;
            if (this.onComplete) this.onComplete();
        }
    }

    analyzeText(text, totalDuration) {
        const words = text.trim().split(/\s+/).filter(Boolean);
        if (words.length === 0) return [];
        if (words.length === 1) {
            return [{ word: words[0], startTime: 0 }];
        }

        // Safe duration buffer
        const safeDuration = Math.max(0, totalDuration - Math.min(300, totalDuration * 0.1));

        // 1. Calculate weights
        const wordAnalysis = words.map((word, index) => {
            let weight = 2; // Base cost
            const syllables = (word.match(/[aeiouy]+/gi) || []).length || 1;
            weight += syllables * 3;
            if (index < words.length - 1) {
                if (word.match(/,$/)) weight += 4;
                if (word.match(/[.!?]$/)) weight += 7;
                if (word.match(/[:;]$/)) weight += 5;
            }
            return { word, weight };
        });

        const gapAnalysis = wordAnalysis.slice(0, -1);
        const totalWeight = gapAnalysis.reduce((sum, item) => sum + item.weight, 0);

        // 2. Convert to linear timeline
        let accumulatedTime = 0;
        const sequence = [];

        wordAnalysis.forEach((item, index) => {
            // Start time for this word is the previous accumulation
            // But we want to "animate" it appearing.
            // If T=0, word 1 appears.
            // If T=Duration1, word 2 appears.

            sequence.push({
                word: item.word,
                startTime: accumulatedTime // It appears exactly when previous one finished
            });

            if (index < words.length - 1) {
                const segmentDuration = (item.weight / totalWeight) * safeDuration;
                accumulatedTime += segmentDuration;
            }
        });

        return sequence;
    }
}

// Check if the current active buffer is overflowing the container logic
function checkOverflow() {
    if (!activeBuffer) return false;
    // Get the visual height of the text content
    const contentHeight = activeBuffer.getBoundingClientRect().height;
    // Get the available window height minus some padding (e.g., 80px total vertical padding from CSS)
    const maxSafeHeight = window.innerHeight - 80;

    return contentHeight > maxSafeHeight;
}

// Hook up clearCaption to onComplete
const engine = new CaptionEngine(
    (words, currentIndex) => {
        // Direct update for smooth typing (no cross-fade on every word)
        renderHighlightedCaption(activeBuffer, words, currentIndex);
    },
    () => {
        // Auto-clear when done
        clearCaption();
    },
    checkOverflow
);


function updateCaption(text, duration, startOffsetMs = 0, immediate = false) {
    if (immediate) {
        displayImmediateCaption(text);
        return;
    }

    // If legacy call without duration, show immediately
    if (!duration || duration < 1000) {
        engine.stop();
        displayText(text);
        return;
    }

    prepareTimedCaptionBuffer();
    engine.start(text, duration, startOffsetMs);
}

function displayImmediateCaption(text) {
    if (text === null || text === undefined) return;

    engine.stop();
    if (!activeBuffer.classList.contains('active')) {
        activeBuffer.classList.remove('exit');
        activeBuffer.classList.add('active');
    }
    const words = splitCaptionWords(text);
    renderHighlightedCaption(activeBuffer, words, words.length - 1);
}

function splitCaptionWords(text) {
    return String(text || "").trim().split(/\s+/).filter(Boolean);
}

function renderHighlightedCaption(buffer, words, currentIndex) {
    if (!buffer) return;

    if (!words || words.length === 0) {
        buffer.textContent = "";
        return;
    }

    buffer.replaceChildren(...words.flatMap((word, index) => {
        const span = document.createElement('span');
        span.className = index === currentIndex ? 'caption-word current' : 'caption-word';
        span.textContent = word;

        if (index === words.length - 1) {
            return [span];
        }

        return [span, document.createTextNode(' ')];
    }));
}

function clearCaption() {
    clearPendingCaptionTimers();
    engine.stop();
    if (activeBuffer.textContent) {
        activeBuffer.classList.remove('active');
        activeBuffer.classList.add('exit');
    }
    setTimeout(() => {
        activeBuffer.textContent = "";
        inactiveBuffer.textContent = "";
    }, 500);
}

function prepareTimedCaptionBuffer() {
    const exitBuffer = activeBuffer;
    const enterBuffer = inactiveBuffer;

    enterBuffer.textContent = "";
    enterBuffer.classList.remove('active', 'exit');

    if (exitBuffer.textContent) {
        exitBuffer.classList.remove('active');
        exitBuffer.classList.add('exit');
    }

    // Timed captions are synchronized to audio, so do not spend the first
    // few hundred milliseconds fading in an empty buffer.
    enterBuffer.style.transition = 'none';
    enterBuffer.classList.add('active');
    void enterBuffer.offsetWidth;
    enterBuffer.style.transition = '';

    activeBuffer = enterBuffer;
    inactiveBuffer = exitBuffer;
}



// Renamed original updateCaption to displayText for internal use
function displayText(text) {
    if (text === null || text === undefined) return;

    // Swap buffers
    const exitBuffer = activeBuffer;
    const enterBuffer = inactiveBuffer;

    // 1. Prepare new buffer hidden
    enterBuffer.textContent = text;
    enterBuffer.classList.remove('active', 'exit');

    // Force reflow for animation restart
    void enterBuffer.offsetWidth;

    // 2. Animate out old buffer
    if (exitBuffer.textContent) {
        exitBuffer.classList.remove('active');
        exitBuffer.classList.add('exit');
    }

    // 3. Animate in new buffer
    enterBuffer.classList.add('active');

    // Update references
    activeBuffer = enterBuffer;
    inactiveBuffer = exitBuffer;
}



// Global controls
window.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() === 'd') {
        body.classList.toggle('show-debug');
    }
});

// exposed for the buttons in overlay.html
const setBg = (type) => {
    body.classList.remove('chroma-green', 'chroma-blue');
    if (type === 'green') body.classList.add('chroma-green');
    if (type === 'blue') body.classList.add('chroma-blue');
};

// Variable to stop previous test if clicked again
let testTimeout = null;

const testCaption = () => {
    const phrases = [
        "This is a test caption...",
        "...to demonstrate how the text...",
        "...will flow and animate...",
        "...in your OBS stream!",
        "Enjoy your new captions."
    ];

    // Clear any existing test loop
    if (testTimeout) clearTimeout(testTimeout);

    let i = 0;
    const playNext = () => {
        if (i < phrases.length) {
            displayText(phrases[i]);
            i++;
            testTimeout = setTimeout(playNext, 1200 + Math.random() * 500); // Random natural pause
        }
    };

    playNext();
};

// Setup Button Listeners (CSP Compliance)
document.getElementById('bg-transparent').addEventListener('click', () => setBg('transparent'));
document.getElementById('bg-green').addEventListener('click', () => setBg('green'));
document.getElementById('bg-blue').addEventListener('click', () => setBg('blue'));
document.getElementById('test-btn').addEventListener('click', testCaption);

// Initial state
setTimeout(() => {
    buffer1.classList.add('active');
}, 500);

// Auto-show debug menu for 3 seconds on first load
body.classList.add('show-debug');
setTimeout(() => {
    // Check if initial text is still there
    if (activeBuffer.textContent === "Waiting for ChatGPT TTS...") {
        body.classList.remove('show-debug');
    }
}, 5000);
