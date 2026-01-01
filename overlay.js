'use strict';

/**
 * OBS Caption Overlay Logic
 * Listens for caption updates from the ChatGPT TTS Reader extension.
 */

const buffer1 = document.getElementById('caption-buffer-1');
const buffer2 = document.getElementById('caption-buffer-2');
const body = document.body;

let activeBuffer = buffer1;
let inactiveBuffer = buffer2;

let typingInterval = null;

// Listen for messages from the background script
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'captionUpdate') {
        updateCaption(request.text);
    } else if (request.action === 'captionClear') {
        clearCaption();
    }
});

function updateCaption(text) {
    if (!text) return;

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

function clearCaption() {
    if (activeBuffer.textContent) {
        activeBuffer.classList.remove('active');
        activeBuffer.classList.add('exit');
    }
    // Don't fully clear text immediately so it fades out nicely
    setTimeout(() => {
        activeBuffer.textContent = "";
        inactiveBuffer.textContent = "";
    }, 500);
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
            updateCaption(phrases[i]);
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
