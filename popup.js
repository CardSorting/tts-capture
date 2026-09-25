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
const noticeDiv = document.getElementById('notice');
const messageCountDiv = document.getElementById('messageCount');
const messagesListDiv = document.getElementById('messagesList');
const messageSearchInput = document.getElementById('messageSearch');
const searchWrap = document.getElementById('searchWrap');
const emptyStateDiv = document.getElementById('emptyState');
const voiceSelect = document.getElementById('voiceSelect');
const rateInput = document.getElementById('rateInput');
const rateValue = document.getElementById('rateValue');
const ttsSource = document.getElementById('ttsSource');
const apiKeyInput = document.getElementById('apiKey');
const elevenLabsApiKeyInput = document.getElementById('elevenLabsApiKey');

const apiKeyContainer = document.getElementById('apiKeyContainer');
const elevenLabsApiKeyContainer = document.getElementById('elevenLabsApiKeyContainer');
const autoPlayCheckbox = document.getElementById('autoPlayCheckbox');
const sourceHintDiv = document.getElementById('sourceHint');
const sourceHintSettingsDiv = document.getElementById('sourceHintSettings');

let connectionAvailable = false;
let activeTabId = null;
let activeMessageIndex = null;
let operationStatus = null;
let operationStatusTimeout = null;
const liveMessageIndexes = new Map();

// VoiceManager is now loaded from voice_manager.js
const voiceManager = new VoiceManager(voiceSelect, ttsSource);

// Initialize
document.addEventListener('DOMContentLoaded', () => {
  voiceManager.initialize();
  loadSettings();
  initializeUI();
  checkStatus();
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
  messageSearchInput.addEventListener('input', () => {
    currentPage = 1;
    renderCurrentPage();
  });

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

function getReaderSettings() {
  return {
    voiceName: voiceSelect.value,
    rate: Number(rateInput.value) || 1,
    source: ttsSource.value,
    apiKey: apiKeyInput.value,
    elevenLabsApiKey: elevenLabsApiKeyInput.value,
    lang: voiceSelect.selectedOptions[0]?.dataset.lang || 'en-US',
    autoPlay: autoPlayCheckbox.checked
  };
}

function isSupportedChatUrl(url) {
  if (!url) return false;
  try {
    const hostname = new URL(url).hostname;
    return hostname === 'chatgpt.com' || hostname.endsWith('.chatgpt.com') ||
      hostname === 'chat.openai.com' || hostname.endsWith('.chat.openai.com');
  } catch (_) {
    return false;
  }
}

async function getActiveChatTab() {
  activeTabId = null;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) throw new Error('No active browser tab is available.');

  activeTabId = tab.id;
  const url = tab.url || tab.pendingUrl;
  if (!isSupportedChatUrl(url)) {
    throw new Error('Open a conversation on chatgpt.com, then try again.');
  }
  return tab;
}

async function sendToActiveChat(request) {
  const tab = await getActiveChatTab();
  try {
    return await chrome.tabs.sendMessage(tab.id, request);
  } catch (error) {
    const message = error?.message || '';
    if (/receiving end does not exist|could not establish connection|message port closed/i.test(message)) {
      throw new Error('The reader is not connected to this page. Reload the ChatGPT tab, then try again.');
    }
    throw error;
  }
}

function toggleApiKeyInput() {
  const mode = ttsSource.value;
  apiKeyContainer.hidden = mode !== 'openai';
  elevenLabsApiKeyContainer.hidden = mode !== 'elevenlabs';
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
  try {
    const settings = await voiceManager.loadSettings();

    if (typeof CONFIG !== 'undefined' && CONFIG.openaiApiKey && !settings.apiKey) {
      settings.apiKey = CONFIG.openaiApiKey;
      apiKeyInput.value = CONFIG.openaiApiKey;
    }

    if (settings.source) ttsSource.value = settings.source;
    if (settings.apiKey) apiKeyInput.value = settings.apiKey;
    if (settings.elevenLabsApiKey) elevenLabsApiKeyInput.value = settings.elevenLabsApiKey;

    if (settings.rate !== undefined && settings.rate !== null) {
      rateInput.value = settings.rate;
      rateValue.value = settings.rate;
      rateValue.textContent = settings.rate;
    }
    autoPlayCheckbox.checked = Boolean(settings.autoPlay);

    toggleApiKeyInput();
    if (settings.voiceName) voiceManager.setPreferredVoice(settings.voiceName);
    await voiceManager.render();
    updateInterfaceForSource();
    updateHideButtonState();
  } catch (error) {
    console.error('Could not load reader settings:', error);
    showError('Could not load saved voice settings. Your current choices will still work for this session.');
  }
}

function updateHideButtonState() {
  // Only show hide button for system voices
  if (ttsSource.value === 'system') {
    hideVoiceBtn.hidden = false;
    if (voiceManager.hiddenVoices.size > 0) {
      restoreVoicesBtn.hidden = false;
      restoreVoicesBtn.textContent = `Restore ${voiceManager.hiddenVoices.size} hidden voices`;
    } else {
      restoreVoicesBtn.hidden = true;
    }
  } else {
    hideVoiceBtn.hidden = true;
    restoreVoicesBtn.hidden = true;
  }
}

// Update UI based on source selection
function updateInterfaceForSource() {
  const descriptions = {
    system: 'Uses voices installed in your browser or operating system.',
    openai: 'OpenAI voices support playback and downloads. An API key is required.',
    elevenlabs: 'ElevenLabs voices support playback and downloads. An API key is required.'
  };
  const description = descriptions[ttsSource.value] || descriptions.system;
  sourceHintDiv.textContent = description;
  sourceHintSettingsDiv.textContent = description;
  updateHideButtonState();
}

// Update settings during playback
async function updateLiveSettings() {
  if (currentStatus.isPlaying) {
    try {
      await sendToActiveChat({
        action: 'updateSettings',
        settings: getReaderSettings()
      });
    } catch (error) {
      console.debug('Live settings were not sent:', error.message);
    }
  }
}

/**
 * Handles the click event for the Start button.
 * Initiates TTS playback on the active tab.
 */
async function handleStart() {
  clearNotice();
  startBtn.disabled = true;
  startBtn.textContent = 'Starting…';
  activeMessageIndex = null;

  try {
    const response = await sendToActiveChat({ action: 'start', settings: getReaderSettings() });
    if (!response || !response.success) throw new Error(response?.error || 'The reader could not start.');
    currentStatus = response.status || currentStatus;
    updateUI();
  } catch (error) {
    showError(error.message || 'Could not start reading.');
  } finally {
    startBtn.textContent = 'Start reading';
    updateUI();
  }
}

async function sendPlaybackAction(action) {
  clearNotice();
  try {
    const response = await sendToActiveChat({ action });
    if (!response || !response.success) throw new Error(response?.error || 'The playback action did not complete.');
    currentStatus = response.status || currentStatus;
    if (action === 'stop') activeMessageIndex = null;
    updateUI();
  } catch (error) {
    showError(error.message || 'Could not control playback.');
  }
}

function handlePause() {
  return sendPlaybackAction('pause');
}

function handleResume() {
  return sendPlaybackAction('resume');
}

function handleStop() {
  return sendPlaybackAction('stop');
}

async function handleDownloadZip() {
  clearNotice();
  downloadBtn.disabled = true;
  downloadBtn.textContent = 'Preparing…';

  try {
    const response = await sendToActiveChat({ action: 'downloadZip', settings: getReaderSettings() });
    if (!response || !response.success) throw new Error(response?.error || 'The audio archive could not be created.');
  } catch (error) {
    showError(error.message || 'Could not start the audio download.');
  } finally {
    downloadBtn.disabled = false;
    downloadBtn.textContent = 'Download audio ZIP';
  }
}

async function handleFindMessages() {
  clearNotice();
  findBtn.disabled = true;
  findBtn.textContent = 'Scanning…';
  messageCountDiv.textContent = 'Scanning the conversation…';
  messageCountDiv.className = 'message-count';

  try {
    const response = await sendToActiveChat({ action: 'findMessages' });
    if (!response || !response.success) throw new Error(response?.error || 'Responses could not be found.');

    allMessages = Array.isArray(response.messages) ? response.messages.filter(text => typeof text === 'string') : [];
    liveMessageIndexes.clear();
    if (Array.isArray(response.messageIds)) {
      response.messageIds.forEach((messageId, index) => {
        if (messageId && index < allMessages.length) liveMessageIndexes.set(messageId, index);
      });
    }
    currentPage = 1;
    activeMessageIndex = null;
    renderCurrentPage();
  } catch (error) {
    console.error('Error finding responses:', error);
    showError(error.message || 'Could not scan this page.');
    allMessages = [];
    liveMessageIndexes.clear();
    messagesListDiv.replaceChildren();
    searchWrap.hidden = true;
    emptyStateDiv.hidden = false;
    emptyStateDiv.textContent = 'Open a ChatGPT conversation and try Find responses again.';
  } finally {
    findBtn.disabled = false;
    findBtn.textContent = 'Find responses';
  }
}

function getFilteredMessages() {
  const query = messageSearchInput.value.trim().toLocaleLowerCase();
  return allMessages
    .map((text, index) => ({ text, index }))
    .filter(item => !query || item.text.toLocaleLowerCase().includes(query));
}

function renderCurrentPage() {
  const filteredMessages = getFilteredMessages();
  const totalPages = Math.max(1, Math.ceil(filteredMessages.length / ITEMS_PER_PAGE));
  currentPage = Math.min(Math.max(1, currentPage), totalPages);
  const startIndex = (currentPage - 1) * ITEMS_PER_PAGE;
  const pageItems = filteredMessages.slice(startIndex, startIndex + ITEMS_PER_PAGE);

  searchWrap.hidden = allMessages.length === 0;
  if (allMessages.length === 0) {
    emptyStateDiv.textContent = 'No assistant responses were found. Let the response finish loading, then scan again.';
    emptyStateDiv.hidden = false;
  } else if (filteredMessages.length === 0) {
    emptyStateDiv.textContent = 'No responses match that search. Try a different word or phrase.';
    emptyStateDiv.hidden = false;
  } else {
    emptyStateDiv.hidden = true;
  }

  const query = messageSearchInput.value.trim();
  messageCountDiv.textContent = query
    ? `${filteredMessages.length} of ${allMessages.length} responses`
    : `${allMessages.length} response${allMessages.length === 1 ? '' : 's'}`;
  messageCountDiv.className = 'message-count';

  displayMessages(pageItems);
  renderPagination(filteredMessages.length);
}

function renderPagination(filteredCount) {
  document.querySelector('.pagination-controls')?.remove();
  if (filteredCount <= ITEMS_PER_PAGE) return;

  const totalPages = Math.ceil(filteredCount / ITEMS_PER_PAGE);
  const nav = document.createElement('nav');
  nav.className = 'pagination-controls';
  nav.setAttribute('aria-label', 'Response pages');

  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'pagination-btn';
  prevBtn.textContent = 'Previous';
  prevBtn.setAttribute('aria-label', 'Previous page');
  prevBtn.disabled = currentPage === 1;
  prevBtn.addEventListener('click', () => {
    if (currentPage > 1) {
      currentPage--;
      renderCurrentPage();
    }
  });

  const info = document.createElement('span');
  info.className = 'pagination-info';
  info.setAttribute('aria-live', 'polite');
  info.textContent = `Page ${currentPage} of ${totalPages}`;

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'pagination-btn';
  nextBtn.textContent = 'Next';
  nextBtn.setAttribute('aria-label', 'Next page');
  nextBtn.disabled = currentPage === totalPages;
  nextBtn.addEventListener('click', () => {
    if (currentPage < totalPages) {
      currentPage++;
      renderCurrentPage();
    }
  });

  nav.append(prevBtn, info, nextBtn);
  messagesListDiv.appendChild(nav);
}

async function checkStatus() {
  try {
    const response = await sendToActiveChat({ action: 'status' });
    connectionAvailable = true;
    if (response?.success && response.status) currentStatus = response.status;
    if (noticeDiv.textContent.includes('not connected')) clearNotice();
    updateUI();
  } catch (error) {
    connectionAvailable = false;
    if (error.message && error.message.startsWith('The reader is not connected')) showError(error.message);
    updateUI();
  }
}

// Pagination State
let allMessages = [];
let currentPage = 1;
const ITEMS_PER_PAGE = 10;

// Update UI based on current status
function updateUI() {
  if (operationStatus) {
    statusDiv.textContent = operationStatus.text;
    statusDiv.className = `status${operationStatus.state ? ` ${operationStatus.state}` : ''}`;
  } else if (currentStatus.isPlaying) {
    if (currentStatus.isPaused) {
      statusDiv.textContent = 'Paused';
      statusDiv.className = 'status paused';
      startBtn.disabled = true;
      pauseBtn.disabled = true;
      resumeBtn.disabled = false;
      stopBtn.disabled = false;
    } else {
      const messageNumber = currentStatus.currentMessage || 1;
      const totalMessages = currentStatus.totalMessages || 1;
      statusDiv.textContent = `Reading response ${messageNumber} of ${totalMessages}`;
      statusDiv.className = 'status playing';
      startBtn.disabled = true;
      pauseBtn.disabled = false;
      resumeBtn.disabled = true;
      stopBtn.disabled = false;
    }
  } else {
    statusDiv.textContent = currentStatus.completed
      ? 'Reading complete'
      : (connectionAvailable ? 'Ready' : 'Open ChatGPT to begin');
    statusDiv.className = currentStatus.completed ? 'status complete' : 'status';
    startBtn.disabled = false;
    pauseBtn.disabled = true;
    resumeBtn.disabled = true;
    stopBtn.disabled = true;
  }

  updateActiveMessageCard();
}

function updateActiveMessageCard() {
  const statusIndex = currentStatus.isPlaying && currentStatus.totalMessages > 0
    ? currentStatus.currentMessage - 1
    : null;
  const selectedIndex = activeMessageIndex !== null ? activeMessageIndex : statusIndex;

  messagesListDiv.querySelectorAll('.message-item').forEach(item => {
    const isActive = Number(item.dataset.messageIndex) === selectedIndex;
    item.classList.toggle('active', isActive);
    const playButton = item.querySelector('.message-play');
    if (isActive) playButton?.setAttribute('aria-current', 'true');
    else playButton?.removeAttribute('aria-current');
  });
}

// Update status display
function updateStatus() {
  updateUI();
}

// Display found messages
function displayMessages(items) {
  messagesListDiv.replaceChildren();
  if (!items || items.length === 0) return;

  const title = document.createElement('h3');
  title.textContent = 'Conversation replies';
  messagesListDiv.appendChild(title);

  items.forEach(({ text, index }) => {
    const wordCount = text.trim().split(/\s+/).filter(Boolean).length;
    const item = document.createElement('article');
    item.className = 'message-item';
    item.dataset.messageIndex = String(index);

    const badge = document.createElement('span');
    badge.className = 'message-badge';
    badge.textContent = String(index + 1);
    badge.setAttribute('aria-hidden', 'true');

    const playButton = document.createElement('button');
    playButton.type = 'button';
    playButton.className = 'message-play';
    playButton.setAttribute('aria-label', `Read response ${index + 1}, ${wordCount} words`);

    const preview = document.createElement('span');
    preview.className = 'message-preview';
    preview.textContent = text;

    const meta = document.createElement('span');
    meta.className = 'message-meta';
    meta.textContent = `${wordCount} words`;
    playButton.append(preview, meta);
    playButton.addEventListener('click', () => playMessage(index));

    const actions = document.createElement('div');
    actions.className = 'message-actions';

    const downloadButton = document.createElement('button');
    downloadButton.type = 'button';
    downloadButton.className = 'msg-download-btn';
    downloadButton.title = 'Download this response';
    downloadButton.setAttribute('aria-label', `Download response ${index + 1}`);
    downloadButton.innerHTML = `
      <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" stroke-width="1.7" stroke="currentColor">
        <path stroke-linecap="round" stroke-linejoin="round" d="M12 3v12m0 0 4-4m-4 4-4-4M5 16.5v2A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5v-2" />
      </svg>
    `;
    downloadButton.addEventListener('click', () => handleSingleDownload(index, downloadButton));
    actions.appendChild(downloadButton);

    item.append(badge, playButton, actions);
    messagesListDiv.appendChild(item);
  });

  updateActiveMessageCard();
}

async function playMessage(index) {
  const text = allMessages[index];
  if (typeof text !== 'string' || !text.trim()) {
    showError('That response is empty. Scan the conversation again and retry.');
    return;
  }

  clearNotice();
  activeMessageIndex = index;
  updateActiveMessageCard();

  try {
    const response = await sendToActiveChat({
      action: 'playMessage',
      text,
      settings: getReaderSettings()
    });
    if (!response || !response.success) throw new Error(response?.error || 'That response could not be played.');
    currentStatus = response.status || currentStatus;
    updateUI();
  } catch (error) {
    activeMessageIndex = null;
    updateActiveMessageCard();
    showError(error.message || 'Could not play that response.');
  }
}

async function handleSingleDownload(index, button) {
  const text = allMessages[index];
  if (typeof text !== 'string' || !text.trim()) {
    showError('That response is empty. Scan the conversation again and retry.');
    return;
  }

  clearNotice();
  const originalMarkup = button.innerHTML;
  button.disabled = true;
  button.setAttribute('aria-label', `Preparing download for response ${index + 1}`);
  button.innerHTML = '<span aria-hidden="true">…</span>';

  try {
    const response = await sendToActiveChat({
      action: 'downloadSegment',
      index,
      text,
      settings: getReaderSettings()
    });
    if (!response || !response.success) throw new Error(response?.error || 'The response download could not be created.');
  } catch (error) {
    showError(error.message || 'Could not download that response.');
  } finally {
    button.disabled = false;
    button.setAttribute('aria-label', `Download response ${index + 1}`);
    button.innerHTML = originalMarkup;
  }
}

function showError(message) {
  clearOperationStatus();
  const nextMessage = String(message || 'Something went wrong. Try again.');
  if (!noticeDiv.hidden && noticeDiv.textContent === nextMessage) return;
  noticeDiv.textContent = nextMessage;
  noticeDiv.hidden = false;
  noticeDiv.dataset.state = 'error';
  updateUI();
}

function clearNotice() {
  noticeDiv.textContent = '';
  noticeDiv.hidden = true;
  delete noticeDiv.dataset.state;
}

function showOperationStatus(text, state = 'processing', clearAfterMs = 0) {
  if (operationStatusTimeout) {
    clearTimeout(operationStatusTimeout);
    operationStatusTimeout = null;
  }

  const nextStatus = { text, state };
  operationStatus = nextStatus;
  updateUI();

  if (clearAfterMs > 0) {
    operationStatusTimeout = setTimeout(() => {
      if (operationStatus !== nextStatus) return;
      operationStatus = null;
      operationStatusTimeout = null;
      updateUI();
    }, clearAfterMs);
  }
}

function clearOperationStatus() {
  if (operationStatusTimeout) {
    clearTimeout(operationStatusTimeout);
    operationStatusTimeout = null;
  }
  operationStatus = null;
}

// Listen for messages from content script
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return;
  if (sender.tab && (activeTabId === null || sender.tab.id !== activeTabId)) return;

  switch (message.type) {
    case 'started':
      clearOperationStatus();
      currentStatus = {
        ...currentStatus,
        isPlaying: true,
        isPaused: false,
        completed: false,
        totalMessages: message.count,
        currentMessage: (message.startIndex || 0) + 1
      };
      activeMessageIndex = null;
      updateUI();
      break;
    case 'progress':
      if (message.status) {
        currentStatus = { ...message.status, completed: false };
        updateUI();
      }
      break;
    case 'paused':
      currentStatus = { ...currentStatus, isPlaying: true, isPaused: true, completed: false };
      updateUI();
      break;
    case 'resumed':
      currentStatus = { ...currentStatus, isPlaying: true, isPaused: false, completed: false };
      updateUI();
      break;
    case 'stopped':
      currentStatus = {
        ...currentStatus,
        isPlaying: false,
        isPaused: false,
        completed: false,
        currentMessage: 0,
        currentChunk: 0
      };
      activeMessageIndex = null;
      updateUI();
      break;
    case 'complete':
      currentStatus = {
        ...currentStatus,
        isPlaying: false,
        isPaused: false,
        completed: true,
        currentMessage: 0
      };
      activeMessageIndex = null;
      updateUI();
      break;
    case 'noMessages':
      currentStatus = { ...currentStatus, isPlaying: false, isPaused: false, completed: false };
      activeMessageIndex = null;
      showError('No "ChatGPT said:" messages found on this page.');
      updateUI();
      break;
    case 'warning':
      showOperationStatus(message.message || 'Warning', 'paused', 5000);
      break;
    case 'error':
      if (message.status) currentStatus = { ...message.status, completed: false };
      if (!currentStatus.isPlaying) activeMessageIndex = null;
      showError(message.error || 'An error occurred during reading.');
      updateUI();
      break;
    case 'downloadProgress':
      showOperationStatus(message.message || 'Preparing download…');
      break;
    case 'downloadComplete':
      showOperationStatus('Download complete', 'complete', 3000);
      break;

    case 'newMessageFound':
      if (typeof message.text !== 'string' || !message.text.trim()) break;

      const existingIndex = message.messageId ? liveMessageIndexes.get(message.messageId) : undefined;
      if (existingIndex !== undefined) {
        allMessages[existingIndex] = message.text;
      } else {
        const wasOnLastPage = currentPage === Math.max(1, Math.ceil(getFilteredMessages().length / ITEMS_PER_PAGE));
        const nextIndex = allMessages.length;
        allMessages.push(message.text);
        if (message.messageId) liveMessageIndexes.set(message.messageId, nextIndex);
        if (wasOnLastPage) currentPage = Math.max(1, Math.ceil(getFilteredMessages().length / ITEMS_PER_PAGE));
      }
      renderCurrentPage();
      break;
  }
});

async function handleOpenOverlay() {
  const originalText = overlayBtn.textContent;
  overlayBtn.disabled = true;
  overlayBtn.textContent = 'Opening…';
  clearNotice();
  try {
    const response = await chrome.runtime.sendMessage({ action: 'openOverlay' });
    if (!response?.success) throw new Error(response?.error || 'Captions could not be opened. Reload the extension and try again.');
  } catch (error) {
    showError(error.message || 'Could not open captions.');
  } finally {
    overlayBtn.disabled = false;
    overlayBtn.textContent = originalText;
  }
}

async function handleExportChat() {
  const originalText = exportChatBtn.textContent;
  exportChatBtn.textContent = 'Exporting...';
  exportChatBtn.disabled = true;
  clearNotice();

  try {
    const response = await sendToActiveChat({
      action: 'exportChat',
      format: exportFormat.value
    });
    if (!response || !response.success) throw new Error(response?.error || 'The conversation could not be exported.');
  } catch (error) {
    showError(error.message || 'Could not export this conversation.');
  } finally {
    exportChatBtn.textContent = originalText;
    exportChatBtn.disabled = false;
  }
}
