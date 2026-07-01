'use strict';

// Popup script for ChatGPT TTS Reader

let currentStatus = {
  isPlaying: false,
  isPaused: false,
  currentMessage: 0,
  totalMessages: 0,
  currentChunk: 0,
  totalChunks: 0
};

// DOM elements
// let storedVoiceName = null; // Removed redundant variable
const startBtn = document.getElementById('startBtn');
const pauseBtn = document.getElementById('pauseBtn');
const resumeBtn = document.getElementById('resumeBtn');
const stopBtn = document.getElementById('stopBtn');
const downloadBtn = document.getElementById('downloadBtn');
const overlayBtn = document.getElementById('overlayBtn');
const findBtn = document.getElementById('findBtn');
const exportChatBtn = document.getElementById('exportChatBtn');
const exportFormat = document.getElementById('exportFormat');
const hideVoiceBtn = document.getElementById('hideVoiceBtn');
const restoreVoicesBtn = document.getElementById('restoreVoicesBtn');
const statusDiv = document.getElementById('status');
const messageCountDiv = document.getElementById('messageCount');
const messagesListDiv = document.getElementById('messagesList');
const voiceSelect = document.getElementById('voiceSelect');
const rateInput = document.getElementById('rateInput');
const rateValue = document.getElementById('rateValue');
const ttsSource = document.getElementById('ttsSource');
const apiKeyInput = document.getElementById('apiKey');
const elevenLabsApiKeyInput = document.getElementById('elevenLabsApiKey');

const apiKeyContainer = document.getElementById('apiKeyContainer');
const elevenLabsApiKeyContainer = document.getElementById('elevenLabsApiKeyContainer');
const autoPlayCheckbox = document.getElementById('autoPlayCheckbox');

// VoiceManager is now loaded from voice_manager.js
const voiceManager = new VoiceManager(voiceSelect, ttsSource);

// Initialize
document.addEventListener('DOMContentLoaded', () => {
  voiceManager.initialize();
  loadSettings();
  initializeUI();
  checkStatus();

  // Status polling
  setInterval(checkStatus, 1000);
});

function initializeUI() {
  setupEventListeners();
}

// Setup event listeners
function setupEventListeners() {
  startBtn.addEventListener('click', handleStart);
  pauseBtn.addEventListener('click', handlePause);
  resumeBtn.addEventListener('click', handleResume);
  stopBtn.addEventListener('click', handleStop);
  downloadBtn.addEventListener('click', handleDownloadZip);
  overlayBtn.addEventListener('click', handleOpenOverlay);
  findBtn.addEventListener('click', handleFindMessages);
  exportChatBtn.addEventListener('click', handleExportChat);

  rateInput.addEventListener('input', (e) => {
    rateValue.textContent = e.target.value;
    saveSettings();
    updateLiveSettings();
  });

  voiceSelect.addEventListener('change', () => {
    saveSettings();
    updateLiveSettings();
  });

  ttsSource.addEventListener('change', () => {
    toggleApiKeyInput();
    voiceManager.render(); // Use manager
    saveSettings();
    updateLiveSettings();
    updateInterfaceForSource(); // Apply UI restrictions
  });


  apiKeyInput.addEventListener('input', () => {
    saveSettings();
    updateLiveSettings();
  });

  elevenLabsApiKeyInput.addEventListener('input', () => {
    saveSettings();
    // maybe trigger voice reload if key changes?
    voiceManager.loadElevenLabsVoices(elevenLabsApiKeyInput.value);
    updateLiveSettings();
  });


  autoPlayCheckbox.addEventListener('change', () => {
    saveSettings();
    updateLiveSettings();
  });

  hideVoiceBtn.addEventListener('click', () => {
    const voice = voiceSelect.value;
    if (voice && ttsSource.value === 'system') {
      voiceManager.hideVoice(voice);
      saveSettings(); // Ensure settings are saved (e.g. selection changes)
      updateHideButtonState(); // Update UI
    }
  });

  restoreVoicesBtn.addEventListener('click', () => {
    if (confirm("Restore all hidden voices?")) {
      voiceManager.restoreHidden();
      updateHideButtonState();
    }
  });
}

function toggleApiKeyInput() {
  const mode = ttsSource.value;
  apiKeyContainer.style.display = 'none';
  elevenLabsApiKeyContainer.style.display = 'none';

  if (mode === 'openai') {
    apiKeyContainer.style.display = 'block';
  } else if (mode === 'elevenlabs') {
    elevenLabsApiKeyContainer.style.display = 'block';
  }
}

// Populate voice dropdown (Delegated to VoiceManager)
// Function removed as it is now handled by VoiceManager
// onvoiceschanged listener removed as it is handled by VoiceManager

// Save settings to chrome.storage.local
function saveSettings() {
  const settings = {
    voiceName: voiceSelect.value,
    rate: parseFloat(rateInput.value),
    source: ttsSource.value,
    apiKey: apiKeyInput.value,
    elevenLabsApiKey: elevenLabsApiKeyInput.value,
    lang: voiceSelect.selectedOptions[0]?.dataset.lang,
    autoPlay: autoPlayCheckbox.checked
  };
  voiceManager.saveSettings(settings);
}

// Load settings
// Load settings
// Load settings
async function loadSettings() {
  const settings = await voiceManager.loadSettings();

  // Config fallback
  if (typeof CONFIG !== 'undefined' && CONFIG.openaiApiKey && !settings.apiKey) {
    settings.apiKey = CONFIG.openaiApiKey;
    apiKeyInput.value = CONFIG.openaiApiKey;
  }

  if (settings.source) ttsSource.value = settings.source;
  if (settings.apiKey) apiKeyInput.value = settings.apiKey;
  if (settings.elevenLabsApiKey) elevenLabsApiKeyInput.value = settings.elevenLabsApiKey;

  if (settings.rate) {
    rateInput.value = settings.rate;
    rateValue.textContent = settings.rate;
  }
  if (settings.autoPlay) {
    autoPlayCheckbox.checked = settings.autoPlay;
  }

  toggleApiKeyInput();

  // Set stored preference before populating
  if (settings.voiceName) {
    voiceManager.setPreferredVoice(settings.voiceName);
  }

  if (settings.voiceName) {
    voiceManager.setPreferredVoice(settings.voiceName);
  }

  voiceManager.render(); // Re-populate based on loaded source using manager
  updateInterfaceForSource(); // Apply initial UI state
  updateHideButtonState();
}

function updateHideButtonState() {
  // Only show hide button for system voices
  if (ttsSource.value === 'system') {
    hideVoiceBtn.style.display = 'inline-block';
    if (voiceManager.hiddenVoices.size > 0) {
      restoreVoicesBtn.style.display = 'inline-block';
      restoreVoicesBtn.textContent = `Restore ${voiceManager.hiddenVoices.size} Hidden Voices`;
    } else {
      restoreVoicesBtn.style.display = 'none';
    }
  } else {
    hideVoiceBtn.style.display = 'none';
    restoreVoicesBtn.style.display = 'none';
  }
}

// Update UI based on source selection
function updateInterfaceForSource() {
  const mode = ttsSource.value;
  const playbackControls = [startBtn, pauseBtn, resumeBtn, stopBtn];

  if (mode === 'openai') {
    // Disable/Hide playback controls
    playbackControls.forEach(btn => {
      btn.style.display = 'none';
    });

    // Ensure download button is visible and primary
    downloadBtn.style.display = 'inline-block';
    downloadBtn.classList.remove('btn-secondary');
    downloadBtn.classList.add('btn-primary');

    // Update status to inform user
    if (!currentStatus.isPlaying) { // Only override if not doing something active
      statusDiv.textContent = "OpenAI Mode: Download Only";
      statusDiv.style.color = "#10a37f"; // ChatGPT green-ish
    }

  } else if (mode === 'elevenlabs') {
    // ElevenLabs Mode - Allow Playback for now? Or just download? 
    // OpenAI was download only due to cost/latency? Or just implementation?
    // Assuming ElevenLabs is similar latency/cost, maybe stick to download only?
    // Wait, let's allow playback if the user wants to burn credits. 
    // Actually, standard TTS often allows playback. OpenAI mode was likely restricted due to streaming complexity?
    // Let's allow Playback for ElevenLabs if possible, but safely fallback to download only if implementation is complex.
    // Implementation plan says "Verify audio plays", so we want playback.

    // RESTORE CONTROLS
    playbackControls.forEach(btn => {
      btn.style.display = 'inline-block';
    });

    downloadBtn.classList.remove('btn-primary');
    downloadBtn.classList.add('btn-secondary');

    if (statusDiv.textContent === "OpenAI Mode: Download Only") {
      statusDiv.textContent = "Ready";
      statusDiv.style.color = "";
    }

  } else {
    // Restore System Mode
    playbackControls.forEach(btn => {
      btn.style.display = 'inline-block';
    });

    downloadBtn.classList.remove('btn-primary');
    downloadBtn.classList.add('btn-secondary');

    // Reset status text if it was the placeholder
    if (statusDiv.textContent === "OpenAI Mode: Download Only") {
      statusDiv.textContent = "Ready";
      statusDiv.style.color = "";
    }
  }
  updateHideButtonState();
}

// Update settings during playback
async function updateLiveSettings() {
  if (currentStatus.isPlaying) {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      await chrome.tabs.sendMessage(tabs[0].id, {
        action: 'updateSettings',
        settings: {
          voiceName: voiceSelect.value,
          rate: parseFloat(rateInput.value),
          source: ttsSource.value,
          apiKey: apiKeyInput.value,
          elevenLabsApiKey: elevenLabsApiKeyInput.value,
          lang: voiceSelect.selectedOptions[0]?.dataset.lang,
          autoPlay: autoPlayCheckbox.checked
        }
      });
    } catch (error) {
      console.log('Error updating settings:', error);
    }
  }
}

/**
 * Handles the click event for the Start button.
 * Initiates TTS playback on the active tab.
 */
async function handleStart() {
  const originalText = startBtn.textContent;
  startBtn.textContent = 'Starting...';
  startBtn.disabled = true;

  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const response = await chrome.tabs.sendMessage(tabs[0].id, {
      action: 'start',
      settings: {
        voiceName: voiceSelect.value,
        rate: parseFloat(rateInput.value),
        source: ttsSource.value,
        apiKey: apiKeyInput.value,
        elevenLabsApiKey: elevenLabsApiKeyInput.value,
        lang: voiceSelect.selectedOptions[0]?.dataset.lang
      }
    });

    if (response && response.success) {
      currentStatus = response.status;
      updateUI();
    } else {
      // If immediate failure without exception
      startBtn.textContent = originalText;
      startBtn.disabled = false;
    }
  } catch (error) {
    console.error('Error starting TTS:', error);
    showError('Failed to start reading. Make sure you are on a ChatGPT page.');
    startBtn.textContent = originalText;
    startBtn.disabled = false;
  }
}

// Handle pause button
async function handlePause() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const response = await chrome.tabs.sendMessage(tabs[0].id, { action: 'pause' });

    if (response && response.success) {
      currentStatus = response.status;
      updateUI();
    }
  } catch (error) {
    console.error('Error pausing TTS:', error);
  }
}

// Handle resume button
async function handleResume() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const response = await chrome.tabs.sendMessage(tabs[0].id, { action: 'resume' });

    if (response && response.success) {
      currentStatus = response.status;
      updateUI();
    }
  } catch (error) {
    console.error('Error resuming TTS:', error);
  }
}

// Handle stop button
async function handleStop() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const response = await chrome.tabs.sendMessage(tabs[0].id, { action: 'stop' });

    if (response && response.success) {
      currentStatus = response.status;
      updateUI();
    }
  } catch (error) {
    console.error('Error stopping TTS:', error);
  }
}

// Handle download ZIP button
async function handleDownloadZip() {
  const originalText = downloadBtn.textContent;
  downloadBtn.textContent = 'Starting...';
  downloadBtn.disabled = true;

  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.tabs.sendMessage(tabs[0].id, {
      action: 'downloadZip',
      action: 'downloadZip',
      settings: {
        voiceName: voiceSelect.value,
        rate: parseFloat(rateInput.value),
        source: ttsSource.value,
        apiKey: apiKeyInput.value,
        elevenLabsApiKey: elevenLabsApiKeyInput.value,
        lang: voiceSelect.selectedOptions[0]?.dataset.lang || 'en-US',
        autoPlay: autoPlayCheckbox.checked
      }
    });
    // Note: Progress updates come via onMessage
  } catch (error) {
    console.error('Error initiating download:', error);
    showError('Failed to start download.');
    downloadBtn.textContent = originalText;
    downloadBtn.disabled = false;
  }
}

/**
 * Handles the click event for the Find Messages button.
 * Scans the active tab for ChatGPT messages.
 */
async function handleFindMessages() {
  const originalText = findBtn.textContent;
  findBtn.textContent = 'Scanning...';
  findBtn.disabled = true;
  messageCountDiv.textContent = 'Searching...';
  messageCountDiv.className = 'message-count';

  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const response = await chrome.tabs.sendMessage(tabs[0].id, { action: 'findMessages' });

    if (response && response.success) {
      allMessages = response.messages;
      currentPage = 1;

      messageCountDiv.textContent = `Found ${response.count} message(s)`;
      messageCountDiv.className = 'message-count';

      if (response.count === 0) {
        messageCountDiv.textContent = 'No messages found. Make sure you are on a ChatGPT conversation page.';
        messageCountDiv.className = 'message-count error';
        messagesListDiv.innerHTML = '';
      } else {
        renderCurrentPage();
      }
    }
  } catch (error) {
    console.error('Error finding messages:', error);
    showError('Failed to find messages. Make sure you are on a ChatGPT page.');
  } finally {
    findBtn.textContent = originalText;
    findBtn.disabled = false;
  }
}

function renderCurrentPage() {
  const startIndex = (currentPage - 1) * ITEMS_PER_PAGE;
  const endIndex = startIndex + ITEMS_PER_PAGE;
  const pageMessages = allMessages.slice(startIndex, endIndex);

  // Pass true for `isPagination` to handle clearing/appending correctly if needed
  // simplified: displayMessages handles the list clearing.
  displayMessages(pageMessages, startIndex);
  renderPagination();
}

function renderPagination() {
  // Remove existing pagination if any
  const existingNav = document.querySelector('.pagination-controls');
  if (existingNav) existingNav.remove();

  if (allMessages.length <= ITEMS_PER_PAGE) return;

  const totalPages = Math.ceil(allMessages.length / ITEMS_PER_PAGE);

  const nav = document.createElement('div');
  nav.className = 'pagination-controls';

  const prevBtn = document.createElement('button');
  prevBtn.className = 'pagination-btn';
  prevBtn.textContent = 'Previous';
  prevBtn.disabled = currentPage === 1;
  prevBtn.onclick = () => {
    if (currentPage > 1) {
      currentPage--;
      renderCurrentPage();
    }
  };

  const info = document.createElement('span');
  info.className = 'pagination-info';
  info.textContent = `Page ${currentPage} of ${totalPages}`;

  const nextBtn = document.createElement('button');
  nextBtn.className = 'pagination-btn';
  nextBtn.textContent = 'Next';
  nextBtn.disabled = currentPage === totalPages;
  nextBtn.onclick = () => {
    if (currentPage < totalPages) {
      currentPage++;
      renderCurrentPage();
    }
  };

  nav.appendChild(prevBtn);
  nav.appendChild(info);
  nav.appendChild(nextBtn);

  messagesListDiv.appendChild(nav);
}

// Check current status
async function checkStatus() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const response = await chrome.tabs.sendMessage(tabs[0].id, { action: 'status' });

    if (response && response.success) {
      currentStatus = response.status;
      updateUI();
    }
  } catch (error) {
    // Content script might not be loaded yet, that's okay
    console.log('Could not get status:', error);
  }
}

// Pagination State
let allMessages = [];
let currentPage = 1;
const ITEMS_PER_PAGE = 10;

// Update UI based on current status
function updateUI() {
  if (currentStatus.isPlaying) {
    if (currentStatus.isPaused) {
      statusDiv.textContent = 'Paused';
      statusDiv.className = 'status paused';
      startBtn.disabled = true;
      pauseBtn.disabled = true;
      resumeBtn.disabled = false;
      stopBtn.disabled = false;
    } else {
      // New format: Message X of Y
      const msgNum = currentStatus.currentMessage || 1;
      const totalMsg = currentStatus.totalMessages || 0;
      let text = `Reading message ${msgNum} of ${totalMsg}`;

      // Optional: Show chunk info if available
      /*
      if (currentStatus.totalChunks > 1) {
        text += ` (part ${currentStatus.currentChunk}/${currentStatus.totalChunks})`;
      }
      */

      statusDiv.textContent = text;
      statusDiv.className = 'status playing';
      startBtn.disabled = true;
      pauseBtn.disabled = false;
      resumeBtn.disabled = true;
      stopBtn.disabled = false;
    }
  } else {
    statusDiv.textContent = 'Ready';
    statusDiv.className = 'status';
    startBtn.disabled = false;
    pauseBtn.disabled = true;
    resumeBtn.disabled = true;
    stopBtn.disabled = currentStatus.totalMessages === 0;
  }

  if (currentStatus.totalMessages > 0) {
    messageCountDiv.textContent = `${currentStatus.totalMessages} message(s) found`;
    messageCountDiv.className = 'message-count';
  }
}

// Update status display
function updateStatus() {
  updateUI();
}

// Display found messages
function displayMessages(messages, startIndexOffset = 0) {
  messagesListDiv.innerHTML = '';

  if (messages && messages.length > 0) {
    const title = document.createElement('h3');
    // Don't show total here, it's confusing with pagination. 
    // Just "Messages" or maybe "Page X"
    title.textContent = `Messages`;
    messagesListDiv.appendChild(title);

    messages.forEach((message, idx) => {
      const globalIndex = startIndexOffset + idx; // Calculate actual index in full list

      const messageDiv = document.createElement('div');
      messageDiv.className = 'message-item';
      if (currentStatus.isPlaying && currentStatus.currentMessage === globalIndex + 1) {
        messageDiv.classList.add('active');
      }

      // Badge
      const badge = document.createElement('div');
      badge.className = 'message-badge';
      badge.textContent = globalIndex + 1;

      // Unread/Read indicator could go here

      // Content Wrapper
      const wrapper = document.createElement('div');
      wrapper.className = 'message-content-wrapper';

      const preview = document.createElement('div');
      preview.className = 'message-preview';
      preview.textContent = message;

      const meta = document.createElement('div');
      meta.className = 'message-meta';
      const wordCount = message.split(/\s+/).length;
      meta.textContent = `${wordCount} words`;

      wrapper.appendChild(preview);
      wrapper.appendChild(meta);

      // Wrapper click triggers playback
      wrapper.addEventListener('click', () => {
        playMessage(globalIndex);
      });

      // Actions Container
      const actions = document.createElement('div');
      actions.className = 'message-actions';

      const downloadBtn = document.createElement('button');
      downloadBtn.className = 'msg-download-btn';
      downloadBtn.title = 'Download this message';
      downloadBtn.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M12 12.75l-3-3m0 0l3-3m-3 3h7.5" />
        </svg>
      `;
      downloadBtn.addEventListener('click', (e) => {
        e.stopPropagation(); // Prevent playback trigger
        handleSingleDownload(globalIndex);
      });

      actions.appendChild(downloadBtn);

      messageDiv.appendChild(badge);
      messageDiv.appendChild(wrapper);
      messageDiv.appendChild(actions);

      // Remove the direct click listener on messageDiv, delegate to wrapper
      // messageDiv.addEventListener('click', () => { ... });

      messagesListDiv.appendChild(messageDiv);
    });
  }
}

async function playMessage(index) {
  // Optimistic UI update
  const items = messagesListDiv.querySelectorAll('.message-item');
  items.forEach(item => item.classList.remove('active'));
  if (items[index]) items[index].classList.add('active');

  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    console.log(`Sending play request for index: ${index}`);
    await chrome.tabs.sendMessage(tabs[0].id, {
      action: 'start',
      settings: {
        voiceName: voiceSelect.value,
        rate: parseFloat(rateInput.value),
        source: ttsSource.value,
        apiKey: apiKeyInput.value,
        startIndex: index,
        playOnce: true
      }
    });
    // status update happens via message listener
  } catch (error) {
    console.error('Error playing specific message:', error);
  }
}

async function handleSingleDownload(index) {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.tabs.sendMessage(tabs[0].id, {
      action: 'downloadSegment',
      index: index,
      settings: {
        voiceName: voiceSelect.value,
        rate: parseFloat(rateInput.value),
        source: ttsSource.value,
        apiKey: apiKeyInput.value,
        lang: voiceSelect.selectedOptions[0]?.dataset.lang,
        autoPlay: autoPlayCheckbox.checked
      }
    });
  } catch (error) {
    console.error('Error requesting single download:', error);
    showError('Failed to start download.');
  }
}

// Show error message
function showError(message) {
  statusDiv.textContent = message;
  statusDiv.className = 'status error';
  setTimeout(() => {
    updateStatus();
  }, 3000);
}

// Listen for messages from content script
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  switch (message.type) {
    case 'started':
      currentStatus.isPlaying = true;
      currentStatus.isPaused = false;
      currentStatus.totalMessages = message.count;
      currentStatus.currentMessage = (message.startIndex || 0) + 1;
      updateUI();
      break;
    case 'progress':
      // Real-time progress update
      if (message.status) {
        currentStatus = message.status;
        updateUI();
      }
      break;
    case 'paused':
      currentStatus.isPaused = true;
      updateUI();
      break;
    case 'resumed':
      currentStatus.isPaused = false;
      updateUI();
      break;
    case 'stopped':
      currentStatus.isPlaying = false;
      currentStatus.isPaused = false;
      currentStatus.currentMessage = 0;
      currentStatus.currentChunk = 0;
      updateUI();
      break;
    case 'complete':
      currentStatus.isPlaying = false;
      currentStatus.isPaused = false;
      currentStatus.currentMessage = 0;
      statusDiv.textContent = 'Reading Complete';
      statusDiv.className = 'status complete';
      updateUI();
      break;
    case 'noMessages':
      showError('No "ChatGPT said:" messages found on this page.');
      break;
    case 'warning':
      statusDiv.textContent = message.message || 'Warning';
      statusDiv.className = 'status paused';
      setTimeout(() => {
        updateStatus();
      }, 5000);
      break;
    case 'error':
      showError(message.error || 'An error occurred during reading.');
      // Reset download button if it was active
      const dBtn = document.getElementById('downloadBtn');
      if (dBtn.disabled) {
        dBtn.textContent = 'Download ZIP';
        dBtn.disabled = false;
      }
      // Reset export button if it was active
      if (exportChatBtn && exportChatBtn.disabled) {
        exportChatBtn.textContent = 'Export';
        exportChatBtn.disabled = false;
      }
      break;
    case 'downloadProgress':
      statusDiv.textContent = message.message;
      statusDiv.className = 'status processing';
      break;
    case 'downloadComplete':
      statusDiv.textContent = 'Download Complete!';
      statusDiv.className = 'status complete';
      const dlBtn = document.getElementById('downloadBtn');
      dlBtn.textContent = 'Download ZIP';
      dlBtn.disabled = false;
      if (exportChatBtn) {
        exportChatBtn.textContent = 'Export';
        exportChatBtn.disabled = false;
      }
      setTimeout(() => {
        updateStatus(); // Reset to ready/playing state
      }, 3000);
      break;

    case 'newMessageFound':
      // Auto-add new message to the list
      allMessages.push(message.text);

      // Update count
      messageCountDiv.textContent = `Found ${allMessages.length} message(s)`;

      // Refresh list if we are on the last page or just auto-update
      // If we are on the last page, we might want to show it? 
      // For simplicity, just re-render if we are on the page that would show this new item
      const totalPages = Math.ceil(allMessages.length / ITEMS_PER_PAGE);
      if (currentPage === totalPages) {
        renderCurrentPage();
      }
      break;
  }
});

async function handleOpenOverlay() {
  try {
    const response = await chrome.runtime.sendMessage({ action: 'openOverlay' });
    if (chrome.runtime.lastError) {
      console.error("Runtime error sending openOverlay:", chrome.runtime.lastError);
      return;
    }
    console.log("Overlay toggle response:", response);

    if (!response) {
      alert("Please reload the extension to enable the overlay (Background script outdated).");
    } else if (!response.success) {
      console.error("Overlay error:", response.error);
    }
  } catch (e) {
    console.error("Exception in handleOpenOverlay:", e);
    alert("Error opening overlay. Check console.");
  }
}

async function handleExportChat() {
  const originalText = exportChatBtn.textContent;
  exportChatBtn.textContent = 'Exporting...';
  exportChatBtn.disabled = true;

  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.tabs.sendMessage(tabs[0].id, {
      action: 'exportChat',
      format: exportFormat.value
    });
    // Status updates come via onMessage (downloadProgress / downloadComplete)
  } catch (error) {
    console.error('Error exporting chat:', error);
    showError('Failed to export chat. Make sure you are on a ChatGPT page.');
    exportChatBtn.textContent = originalText;
    exportChatBtn.disabled = false;
  }
}

