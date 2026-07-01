'use strict';

// ChatGPT TTS Content Script
// Finds all instances of "ChatGPT said:" and reads them aloud using dynamic queueing

/**
 * Configuration constants for TTS behavior.
 * @constant
 */
const TTS_CONFIG = {
  MAX_CHUNK_LENGTH: 450,
  MONITOR_INTERVAL_MS: 25,
  FETCH_RETRY_DELAY_MS: 200,
  BUFFER_SIZE: 3,
  AUDIO_OVERLAP_S: 0.1,
  AUDIO_START_BUFFER_S: 0.05
};

/**
 * Centralized logger for consistent debugging.
 */
class Logger {
  static debug(message, ...args) {
    // console.debug(`[TTS-Debug] ${message}`, ...args);
  }

  static info(message, ...args) {
    console.log(`[TTS-Info] ${message}`, ...args);
  }

  static warn(message, ...args) {
    console.warn(`[TTS-Warn] ${message}`, ...args);
  }

  static error(message, ...args) {
    console.error(`[TTS-Error] ${message}`, ...args);
  }
}

/**
 * Client for interacting with Remote TTS APIs (OpenAI, ElevenLabs) via background script and managing AudioContext.
 */
class ApiTTSClient {
  constructor() {
    this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
    this.nextStartTime = 0;
    this.scheduledSources = [];
    this.metadataQueue = [];
    this.onPlaybackStatusChange = null;
    this.onPlaybackScheduled = null;
    this.lastReportedIndex = -1;

    this.startMonitoring();
  }

  /**
   * Starts the playback monitoring loop to trigger UI updates.
   */
  startMonitoring() {
    this.stopMonitoring(); // clear existing if any
    this.monitoringInterval = setInterval(() => {
      if (!this.audioContext || this.audioContext.state === 'suspended') return;

      const currentTime = this.audioContext.currentTime;

      // Find currently playing item
      // Allow for a small window of overlap or gap
      const activeItem = this.metadataQueue.find(item =>
        currentTime >= item.startTime && currentTime < item.endTime
      );

      if (activeItem) {
        if (activeItem.index !== this.lastReportedIndex) {
          this.lastReportedIndex = activeItem.index;
          if (this.onPlaybackStatusChange) {
            // Pass the whole item or merge timing into meta
            const callbackMeta = {
              ...activeItem.meta,
              startTime: activeItem.startTime,
              endTime: activeItem.endTime,
              playbackOffsetMs: Math.max(0, (currentTime - activeItem.startTime) * 1000)
            };
            this.onPlaybackStatusChange(callbackMeta, activeItem.text);
          }
        }
      }

      // Cleanup old items (keep last 5 for safety)
      const obsoleteIndex = this.metadataQueue.findIndex(item => item.endTime < currentTime - 5);
      if (obsoleteIndex > 0) {
        this.metadataQueue.splice(0, obsoleteIndex);
      }

      // Optimization: Prune scheduledSources to prevent memory leak
      const now = this.audioContext.currentTime;
      for (let i = this.scheduledSources.length - 1; i >= 0; i--) {
        if (this.scheduledSources[i].endTime && this.scheduledSources[i].endTime < now - 2) {
          // Finished over 2 seconds ago
          this.scheduledSources.splice(i, 1);
        }
      }

    }, TTS_CONFIG.MONITOR_INTERVAL_MS);
  }

  stopMonitoring() {
    if (this.monitoringInterval) {
      clearInterval(this.monitoringInterval);
      this.monitoringInterval = null;
    }
  }

  dispose() {
    this.stopMonitoring();
    this.stop();
    if (this.audioContext && this.audioContext.state !== 'closed') {
      this.audioContext.close().catch(() => { });
    }
  }

  /**
   * Generates speech using the background script to bypass CSP.
   * @param {string} text - The text to synthesize.
   * @param {string} voice - The voice model name.
   * @param {string} apiKey - OpenAI API Key.
   * @param {number} rate - Playback speed.
   * @returns {Promise<AudioBuffer>} The decoded audio buffer.
   */
  async generateSpeech(text, voice, apiKey, rate, source) {
    try {
      let action = 'generateSpeech'; // Default OpenAI
      let extraParams = {};

      if (source === 'elevenlabs') {
        action = 'generateElevenLabsSpeech';
        extraParams = { voiceId: voice };
      } else {
        extraParams = { voice: voice };
      }

      // Delegate to background script
      const result = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({
          action: action,
          text,
          apiKey,
          rate,
          ...extraParams
        }, response => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else if (response && response.success) {
            resolve(response);
          } else {
            reject(new Error(response?.error || 'Unknown error from background script'));
          }
        });
      });

      // Decode the base64/dataURI response
      const res = await fetch(result.audioData);
      const arrayBuffer = await res.arrayBuffer();
      const audioBuffer = await this.audioContext.decodeAudioData(arrayBuffer);
      return audioBuffer;

    } catch (error) {
      Logger.error('OpenAI TTS Error:', error);
      throw error;
    }
  }

  /**
   * Generates raw speech data (base64) using the background script.
   * @param {string} text
   * @param {string} voice
   * @param {string} apiKey
   * @param {number} rate
   * @returns {Promise<string>} Base64 audio data
   */
  async fetchSpeechRaw(text, voice, apiKey, rate) {
    try {
      const result = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({
          action: 'generateSpeech',
          text,
          voice,
          apiKey,
          rate
        }, response => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else if (response && response.success) {
            resolve(response.audioData);
          } else {
            reject(new Error(response?.error || 'Unknown error from background script'));
          }
        });
      });
      return result;
    } catch (error) {
      Logger.error('OpenAI TTS Raw Fetch Error:', error);
      throw error;
    }
  }

  /**
   * Schedules an audio buffer to play at the correct time.
   * @param {AudioBuffer} audioBuffer - The audio to play.
   * @param {Object} metadata - Metadata associated with this chunk.
   */
  async scheduleAudio(audioBuffer, metadata) {
    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }

    const currentTime = this.audioContext.currentTime;
    // ensure we don't schedule in the past
    // Add a tiny buffer to avoid "glitch" if exactly at now
    const startTime = Math.max(this.nextStartTime, currentTime + TTS_CONFIG.AUDIO_START_BUFFER_S);
    const endTime = startTime + audioBuffer.duration;

    const source = this.audioContext.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.audioContext.destination);

    source.start(startTime);

    if (this.onPlaybackScheduled) {
      this.onPlaybackScheduled({
        ...metadata,
        startTime,
        endTime,
        startAtMs: Date.now() + Math.max(0, startTime - currentTime) * 1000,
        durationMs: audioBuffer.duration * 1000
      }, metadata.text);
    }

    // Update next start time
    this.nextStartTime = endTime;

    // cleanup & tracking
    const sourceEntry = { source, endTime }; // Store endTime for robust cleanup
    this.scheduledSources.push(sourceEntry);

    // Add to metadata queue for monitoring
    this.metadataQueue.push({
      startTime,
      endTime,
      meta: metadata,
      text: metadata.text,
      index: metadata.chunkIndex // simpler tracking
    });

    // Clean up source node when done (event based backup)
    source.onended = () => {
      const idx = this.scheduledSources.indexOf(sourceEntry);
      if (idx > -1) this.scheduledSources.splice(idx, 1);
    };
  }

  reset() {
    this.stop(); // Stop everything
    this.nextStartTime = 0; // Reset time tracker
    this.metadataQueue = [];
    this.lastReportedIndex = -1;
  }

  stop() {
    // Create a copy to iterate safely because onended modifies the original array
    const sourcesToStop = [...this.scheduledSources];
    // Clear the original array immediately to prevent race conditions
    this.scheduledSources = [];

    sourcesToStop.forEach(entry => {
      try {
        entry.source.stop();
      } catch (e) { }
    });

    // Reset next start time to now so next play starts fresh
    if (this.audioContext) {
      this.nextStartTime = this.audioContext.currentTime;
    }
  }

  isAudioActive() {
    if (!this.audioContext) return false;
    // If current time is less than the scheduled end time + small buffer, we are still playing
    return this.audioContext.currentTime < (this.nextStartTime + 0.1);
  }
}

/**
 * Simple queue implementation for text chunks.
 */
class TextQueue {
  constructor() {
    this.queue = [];
  }

  enqueue(text) {
    this.queue.push(text);
  }

  dequeue() {
    return this.queue.shift();
  }

  clear() {
    this.queue = [];
  }

  get length() {
    return this.queue.length;
  }

  isEmpty() {
    return this.queue.length === 0;
  }
}

/**
 * Manages injection and interaction of speaker icons next to messages.
 */
class SpeakerIconManager {
  /**
   * @param {ChatGPTTTSReader} ttsReader - The main TTS reader instance.
   */
  constructor(ttsReader) {
    this.ttsReader = ttsReader;
    // this.icons = new Map(); // Unused, removed for memory optimization
    this.activeIcon = null;
    this.observer = null;

    // Bind methods
    this.handleGlobalClick = this.handleGlobalClick.bind(this);
    this.startObserving();
  }

  createControls() {
    const container = document.createElement('div');
    container.className = 'tts-icon-container';

    // Speaker Icon
    const speakerBtn = document.createElement('div');
    speakerBtn.className = 'tts-speaker-icon';
    speakerBtn.title = 'Read this message';
    speakerBtn.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
        <path stroke-linecap="round" stroke-linejoin="round" d="M19.114 5.636a9 9 0 010 12.728M16.463 8.288a5.25 5.25 0 010 7.424M6.75 8.25l4.72-4.72a.75.75 0 011.28.53v15.88a.75.75 0 01-1.28.53l-4.72-4.72H4.51c-.88 0-1.704-.507-1.938-1.354A9.01 9.01 0 012.25 12c0-.83.112-1.633.322-2.396C2.806 8.756 3.63 8.25 4.51 8.25H6.75z" />
      </svg>
    `;

    // Download Icon
    const downloadBtn = document.createElement('div');
    downloadBtn.className = 'tts-download-icon';
    downloadBtn.title = 'Download this message';
    downloadBtn.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
        <path stroke-linecap="round" stroke-linejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M12 12.75l-3-3m0 0l3-3m-3 3h7.5M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    `;
    // Using a different download icon maybe? Arrow down tray is better.
    // Replaced with Arrow Down Trayish one
    downloadBtn.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
        <path stroke-linecap="round" stroke-linejoin="round" d="M9 12.75l3 3m0 0l3-3m-3 3v-7.5M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    `;


    container.appendChild(speakerBtn);
    container.appendChild(downloadBtn);

    return container;
  }

  injectIcons() {
    const containers = new Set();

    // Strategy 1: Data Attribute
    const assistantContainers = document.querySelectorAll('[data-message-author-role="assistant"]');
    assistantContainers.forEach(c => containers.add(c));

    // Strategy 2: "ChatGPT said" text fallback (similar to findChatGPTMessages)
    const xpath = "//text()[contains(., 'ChatGPT said:')]";
    try {
      const result = document.evaluate(xpath, document, null, XPathResult.UNORDERED_NODE_ITERATOR_TYPE, null);
      let node;
      while (node = result.iterateNext()) {
        // Traverse up to find a stable container
        let container = node.parentElement;
        let depth = 0;
        while (container && container !== document.body && depth < 10) {
          // Look for the article or a major wrapper
          if (container.tagName === 'ARTICLE' || container.classList.contains('w-full') || container.classList.contains('group')) {
            containers.add(container);
            break;
          }
          container = container.parentElement;
          depth++;
        }
      }
    } catch (e) {
      Logger.warn("XPath search failed", e);
    }

    const newContainers = [];
    containers.forEach(container => {
      // Double check validity - must have some content
      const markdownDiv = container.querySelector('.markdown') || container.querySelector('.prose') || container;
      if (!markdownDiv.textContent.trim()) return;

      // Check if we already injected
      if (container.querySelector('.tts-icon-container')) return;

      // Ensure relative positioning
      const style = window.getComputedStyle(container);
      if (style.position === 'static') {
        container.style.position = 'relative';
      }

      const controls = this.createControls();
      // Append to container
      container.appendChild(controls);

      newContainers.push(container);
    });

    return newContainers;
  }

  handleGlobalClick(e) {
    const speakerBtn = e.target.closest('.tts-speaker-icon');
    const downloadBtn = e.target.closest('.tts-download-icon');

    if (speakerBtn) {
      e.stopPropagation();
      e.preventDefault();
      const container = speakerBtn.closest('.tts-icon-container')?.parentElement;
      if (container) {
        this.handleIconClick(speakerBtn, container);
      }
    } else if (downloadBtn) {
      e.stopPropagation();
      e.preventDefault();
      const container = downloadBtn.closest('.tts-icon-container')?.parentElement;
      if (container) {
        this.handleDownloadClick(downloadBtn, container);
      }
    }
  }

  handleIconClick(btn, container) {
    // Extract text content fresh
    const markdownDiv = container.querySelector('.markdown') || container.querySelector('.prose');
    const text = markdownDiv ? (markdownDiv.textContent || markdownDiv.innerText) : "";

    if (!text) return;

    // Toggle logic
    if (this.activeIcon === btn && this.ttsReader.isPlaying) {
      this.ttsReader.stopReading();
      this.setActiveIcon(null);
    } else {
      // Identify just this message
      this.setActiveIcon(btn);
      this.ttsReader.playAdHoc(text, () => {
        // On complete
        this.setActiveIcon(null);
      });
    }
  }

  async handleDownloadClick(btn, container) {
    const markdownDiv = container.querySelector('.markdown') || container.querySelector('.prose');
    const text = markdownDiv ? (markdownDiv.textContent || markdownDiv.innerText) : "";

    if (!text) return;

    // Visual feedback
    const originalHTML = btn.innerHTML;
    btn.innerHTML = '...'; // Spinner or something simple

    try {
      // We need settings. Since we only have 'this.ttsReader', we use its internal values.
      // Note: ideally we should ensure ttsReader has fresh settings.
      // The updateSettings message should keep it fresh if popup was opened.
      // If popup never opened, defaults might be used.

      const settings = {
        voiceName: this.ttsReader.voiceName || 'alloy',
        rate: this.ttsReader.rate || 1.0,
        source: this.ttsReader.source || 'system',
        apiKey: this.ttsReader.apiKey,
        lang: this.ttsReader.lang || (this.ttsReader.voiceManager ? this.ttsReader.voiceManager.getLangForVoice(this.ttsReader.voiceName) : 'en-US')
      };

      console.log('[TTS Debug] handleDownloadClick settings:', JSON.stringify(settings));
      console.log('[TTS Debug] Resolved lang:', settings.lang);
      console.log('[TTS Debug] Current VoiceName:', this.ttsReader.voiceName);

      // Use the manager
      const zipBlob = await this.ttsReader.downloadManager.download([text], settings);

      // Trigger download
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement("a");
      a.href = url;
      // Clean text for filename
      const safeText = text.substring(0, 30).replace(/[^a-z0-9]/gi, '_');
      a.download = `clip_${safeText}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

    } catch (e) {
      console.error("Single clip download failed", e);
      alert("Download failed: " + e.message);
    } finally {
      btn.innerHTML = originalHTML;
    }
  }

  setActiveIcon(btn) {
    if (this.activeIcon) {
      this.activeIcon.classList.remove('active');
    }
    this.activeIcon = btn;
    if (this.activeIcon) {
      this.activeIcon.classList.add('active');
    }
  }

  startObserving() {
    // Run once
    this.injectIcons();

    // Use event delegation on body
    document.body.addEventListener('click', this.handleGlobalClick);

    // Observe for new messages
    this.observer = new MutationObserver((mutations) => {
      let shouldInject = false;
      for (const mutation of mutations) {
        if (mutation.addedNodes.length) {
          shouldInject = true;
          break;
        }
      }
      if (shouldInject) {
        const newContainers = this.injectIcons();
        if (newContainers && newContainers.length > 0) {
          newContainers.forEach(container => {
            this.ttsReader.handleNewMessageFound(container);
          });
        }
      }
    });

    this.observer.observe(document.body, {
      childList: true,
      subtree: true
    });
  }

  reset() {
    this.setActiveIcon(null);
  }

  dispose() {
    this.reset();
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    document.body.removeEventListener('click', this.handleGlobalClick);
  }
}

/**
 * Main controller for the ChatGPT TTS Reader.
 */
class ChatGPTTTSReader {
  constructor() {
    this.synthesis = window.speechSynthesis;
    this.apiClient = new ApiTTSClient();
    this.textQueue = new TextQueue();
    this.currentMessageIndex = 0;
    this.currentChunkIndex = 0;
    this.totalChunksInMessage = 0;

    this.isPlaying = false;
    this.isPaused = false;
    this.messages = [];

    // Icon Manager
    this.iconManager = new SpeakerIconManager(this);
    this.voiceManager = new VoiceManager(); // For settings management
    this.captionManager = new CaptionManager();

    // Bind the progress callback
    this.apiClient.onPlaybackStatusChange = (meta, text) => {
      this.currentChunkIndex = meta.chunkIndex;
      this.sendMessage({
        type: 'progress',
        status: this.getStatus()
      });

    };

    this.apiClient.onPlaybackScheduled = (meta, text) => {
      if (text) {
        this.captionManager.broadcastCaption(text, meta.durationMs, {
          startAtMs: meta.startAtMs
        });
      }
    };

    // Preferences
    this.voiceName = null;
    this.rate = 1.0;
    this.source = 'system'; // 'system' or 'openai' or 'elevenlabs'
    this.apiKey = '';
    this.elevenLabsApiKey = '';
    this.playOnce = false;
    this.autoPlay = false;

    // Initialize Downloader
    this.downloadManager = new DownloadManager(this);

    // Initialize Settings from Storage
    this.loadSettings();

    // Initialize AutoPlay Manager
    this.autoPlayManager = new AutoPlayManager({
      onMessageComplete: (text, container) => {
        if (!this.isPlaying) {
          Logger.info("Auto-play started via Manager");
          this.playAdHoc(text, () => {
            Logger.info("Auto-play complete");
          });
        }
      },
      onDebugLog: Logger.debug
    });

    // Listen for storage changes
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.ttsSettings) {
        this.updateSettings(changes.ttsSettings.newValue);
      }
    });
  }

  // Helper to validate OpenAI voice names
  getValidOpenAIVoice(voiceName) {
    const validVoices = ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'];
    if (validVoices.includes(voiceName)) return voiceName;
    return 'alloy'; // Default fallback
  }

  async loadSettings() {
    if (this.voiceManager) {
      this.voiceManager.initialize(); // Ensure voices are loaded
      const settings = await this.voiceManager.loadSettings();
      this.updateSettings(settings);
    }
  }

  // --- NEW: Ad-Hoc Playback for Single Messages ---
  playAdHoc(text, onComplete) {
    // Stop any existing playback
    this.stopReading(true);

    if (!text) return;

    this.messages = [text]; // Treat as single message list
    this.currentMessageIndex = 0;
    this.currentChunkIndex = 0;
    this.textQueue.clear();

    this.isPlaying = true;
    this.isPaused = false;
    this.onCompleteCallback = onComplete; // Store callback

    this.playOnce = true; // Ensure we don't try to go to next message
    this.queueMessage(0);
    // this.speakNext() is legacy stub. Use startProcessingQueue to kick off loops (including captions)
    this.startProcessingQueue();
  }

  // --- NEW: Download as ZIP ---
  async downloadAllMessagesAsZip(settings) {
    if (settings.source === 'openai' && !settings.apiKey) {
      this.notifyError("OpenAI API Key is required for downloading.");
      return;
    }
    if (settings.source === 'elevenlabs' && !settings.elevenLabsApiKey) {
      this.notifyError("ElevenLabs API Key is required for downloading.");
      return;
    }

    if (typeof JSZip === 'undefined') {
      this.notifyError("JSZip library not loaded. Please reload the page.");
      return;
    }

    this.stopReading(true);

    try {
      const messages = this.findChatGPTMessages();
      if (messages.length === 0) {
        this.notifyNoMessages();
        return;
      }

      this.updateStatus(`Preparing to download ${messages.length} messages...`);

      // Use Manager
      const zipBlob = await this.downloadManager.download(messages, settings, (status) => {
        this.updateStatus(status);
      });

      this.updateStatus("Download ready.");

      // Trigger download
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `chatgpt_conversation_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      this.sendMessage({ type: 'downloadComplete' });

    } catch (error) {
      Logger.error("Download failed", error);
      this.notifyError(`Download failed: ${error.message}`);
    }
  }

  // --- NEW: Download Single Segment ---
  async downloadSegment(index, settings) {
    if (index === undefined || index < 0 || index >= this.messages.length) return;

    const text = this.messages[index];
    this.updateStatus("Preparing single clip download...");

    try {
      // Use Manager for single item
      const zipBlob = await this.downloadManager.download([text], settings);

      // Trigger download
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement("a");
      a.href = url;
      // Clean text for filename
      const safeText = text.substring(0, 30).replace(/[^a-z0-9]/gi, '_');
      a.download = `clip_${index + 1}_${safeText}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      this.updateStatus("Download complete!");
      setTimeout(() => this.updateStatus("Ready"), 2000);

    } catch (error) {
      Logger.error("Single download failed", error);
      this.notifyError(`Download failed: ${error.message}`);
    }
  }

  // --- NEW: Auto-Play Logic ---
  handleNewMessageFound(container) {
    const markdownDiv = container.querySelector('.markdown') || container.querySelector('.prose'); // || container; 
    // Fallback: if no markdown div, maybe use container text directly but be careful of buttons
    const text = markdownDiv ? (markdownDiv.textContent || markdownDiv.innerText) : "";

    if (!text) return;

    // Notify Popup to auto-add
    this.sendMessage({
      type: 'newMessageFound',
      text: text
    });

    if (this.autoPlay) {
      this.autoPlayManager.handleNewMessage(container);
    }
  }

  updateStatus(msg) {
    chrome.runtime.sendMessage({
      type: 'downloadProgress',
      message: msg
    }).catch(() => { });
  }

  // Split text into caption-friendly, natural chunks for TTS.
  splitTextIntoChunks(text) {
    if (!text) return [];

    // Short chunks keep heuristic word timing from drifting far away from the audio.
    const MAX_CHUNK_LENGTH = TTS_CONFIG.MAX_CHUNK_LENGTH;

    // 1. Normalize line endings
    let normalText = text.replace(/\r\n/g, '\n');

    // 2. Split by double newlines (paragraphs)
    // Refined: Split by actual paragraphs, but keep the delimiter concept for reconstruction if needed
    let paragraphs = normalText.split(/\n\s*\n/);

    const finalChunks = [];
    let currentChunk = "";

    for (let i = 0; i < paragraphs.length; i++) {
      let paragraph = paragraphs[i].trim();
      if (paragraph.length === 0) continue;

      // 3. Within paragraphs, replace single newlines with spaces to avoid robotic pauses
      // Simple regex to check for list items:
      const isList = /^[\-*] |\d+\. /.test(paragraph);

      if (!isList) {
        // Join lines with spaces for normal paragraphs
        paragraph = paragraph.replace(/\n/g, ' ');
      }
      // If it is a list, we leave \n which usually pauses, which is good for lists.

      // 4. Accumulate
      if (currentChunk.length + paragraph.length + 2 <= MAX_CHUNK_LENGTH) {
        currentChunk += (currentChunk.length > 0 ? "\n\n" : "") + paragraph;
      } else {
        // Current chunk is full-ish
        if (currentChunk.length > 0) {
          finalChunks.push(currentChunk);
          currentChunk = "";
        }

        // Case: New paragraph starts fresh
        if (paragraph.length > MAX_CHUNK_LENGTH) {
          // 5. Huge paragraph needs internal splitting by sentence
          const subChunks = this.splitLongChunk(paragraph, MAX_CHUNK_LENGTH);
          finalChunks.push(...subChunks);
        } else {
          currentChunk = paragraph;
        }
      }
    }

    // Push remainder
    if (currentChunk.length > 0) {
      finalChunks.push(currentChunk);
    }

    return finalChunks;
  }

  // Helper to split a very long sentence/paragraph
  splitLongChunk(text, maxLength) {
    const chunks = [];
    let current = text;

    while (current.length > maxLength) {
      let scanLimit = maxLength;
      let cutPoint = -1;

      // Priority 1: Strong sentence terminators followed by space and capital letter (or end of quote)
      // We search backwards from the limit by finding the *last* valid match in the range
      // Added lookbehind to avoid splitting on common abbreviations (negative lookbehind support in Chrome)
      const sentenceEndRegex = /(?<!\b(Mr|Mrs|Ms|Dr|Jr|Sr|Prof|St))([.?!])\s+(?=[A-Z"'])/g;
      let match;
      let lastGoodMatchIndex = -1;

      while ((match = sentenceEndRegex.exec(current)) !== null) {
        if (match.index + match[0].length <= scanLimit) {
          // match.index is start of punctuation. 
          // We want to cut AFTER the punctuation (and maybe the space?)
          // Original logic was `match.index + 1`. This keeps the punctuation.
          // But disregards the space. The space becomes leading space of next chunk (trimmed).
          lastGoodMatchIndex = match.index + 1;
        } else {
          break;
        }
      }

      if (lastGoodMatchIndex !== -1) {
        cutPoint = lastGoodMatchIndex;
      } else {
        // Priority 2: Semi-structured breaks (semicolons, colons)
        const secondaryRegex = /([:;])\s+/g;
        while ((match = secondaryRegex.exec(current)) !== null) {
          if (match.index + 1 <= scanLimit) {
            lastGoodMatchIndex = match.index + 1;
          }
        }

        if (lastGoodMatchIndex !== -1) {
          cutPoint = lastGoodMatchIndex;
        } else {
          // Priority 3: Commas
          // Just find the last comma within limit
          let lastComma = current.lastIndexOf(',', scanLimit);
          if (lastComma !== -1) {
            cutPoint = lastComma + 1;
          } else {
            // Priority 4: Any space
            // Find last space within limit
            let lastSpace = current.lastIndexOf(' ', scanLimit);
            if (lastSpace !== -1) {
              cutPoint = lastSpace;
            } else {
              // Priority 5: Hard chop
              cutPoint = scanLimit;
            }
          }
        }
      }

      chunks.push(current.substring(0, cutPoint).trim());
      current = current.substring(cutPoint).trim();
    }

    if (current.length > 0) chunks.push(current);
    return chunks;
  }

  // Find all instances of "ChatGPT said:" in the DOM
  findChatGPTMessages() {
    const messages = [];
    const seenMessages = new Set();

    // Helper to process a potential message container
    const processContainer = (container) => {
      if (!container) return;

      // Extract text from markdown container if present
      const markdownDiv = container.querySelector('.markdown') || container.querySelector('.prose');
      let textToProcess = '';

      if (markdownDiv) {
        textToProcess = markdownDiv.textContent || markdownDiv.innerText;
      } else {
        // Fallback: try to get text from the container, cleaning up "ChatGPT said:" if found
        const fullText = container.textContent || container.innerText;
        // Check if it starts with standard label (handling hidden elements)
        const match = fullText.match(/ChatGPT said:\s*([\s\S]+)/);
        if (match && match[1]) {
          textToProcess = match[1];
        } else {
          // If found via data-attribute, we might not have "ChatGPT said:", so just take the text
          textToProcess = fullText;
        }
      }

      if (textToProcess) {
        let responseText = textToProcess.trim();
        // Generate hash to deduplicate
        const textHash = responseText.substring(0, 100) + responseText.length;

        if (responseText && !seenMessages.has(textHash)) {
          seenMessages.add(textHash);
          messages.push(responseText);
        }
      }
    };

    try {
      // Strategy 1: Look for containers explicitly marked as assistant messages
      // This is the most robust method for modern ChatGPT updates
      const assistantContainers = document.querySelectorAll('[data-message-author-role="assistant"]');

      if (assistantContainers.length > 0) {
        assistantContainers.forEach(container => processContainer(container));
      } else {
        // Strategy 2: Fallback to searching for "ChatGPT said:" text
        // This handles older layouts or cases where attributes might be missing
        const xpath = "//text()[contains(., 'ChatGPT said:')]";
        const result = document.evaluate(
          xpath,
          document,
          null,
          XPathResult.UNORDERED_NODE_ITERATOR_TYPE,
          null
        );

        let node;
        const nodes = [];
        const MAX_NODES = 500;

        while ((node = result.iterateNext()) && nodes.length < MAX_NODES) {
          nodes.push(node);
        }

        // Sort nodes by position to ensure reading order
        nodes.sort((a, b) => {
          return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1;
        });

        for (let node of nodes) {
          // Traverse up to find the main message container
          let container = node.parentElement;
          let depth = 0;
          const MAX_DEPTH = 20;
          let validContainer = null;

          while (container && container !== document.body && depth < MAX_DEPTH) {
            depth++;
            if (container.classList && (
              container.classList.contains('group') ||
              container.classList.contains('w-full') ||
              container.querySelector('.markdown') ||
              container.tagName === 'ARTICLE'
            )) {
              validContainer = container;
              if (container.querySelector('.markdown')) break;
            }
            container = container.parentElement;
          }
          processContainer(validContainer || node.parentElement.parentElement);
        }
      }
    } catch (error) {
      Logger.error('Error finding messages:', error);
    }

    return messages;
  }

  /**
   * Extracts image URLs from a message container.
   * Looks for img tags and link anchors that point to image files.
   * Returns an array of URL strings.
   */
  extractImagesFromContainer(container) {
    const imageUrls = new Set();

    if (!container) return [];

    // Strategy 1: img tags with src
    const imgs = container.querySelectorAll('img[src]');
    for (const img of imgs) {
      const src = img.getAttribute('src') || img.src;
      // Skip tiny icons, avatars, and data URIs (inline SVGs etc.)
      if (src && !src.startsWith('data:') && !src.startsWith('blob:')) {
        // Filter by reasonable size (not tiny icons)
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        if (w === 0 || h === 0 || (w >= 50 && h >= 50)) {
          imageUrls.add(src);
        }
      }
    }

    // Strategy 2: anchor links to image files (DALL-E generated images etc.)
    const links = container.querySelectorAll('a[href]');
    for (const link of links) {
      const href = link.getAttribute('href') || link.href;
      if (href && /\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(href)) {
        imageUrls.add(href);
      }
    }

    // Strategy 3: elements with background-image style
    const bgEls = container.querySelectorAll('[style*="background-image"]');
    for (const el of bgEls) {
      const style = el.getAttribute('style') || '';
      const match = style.match(/url\(["']?(.*?)["']?\)/);
      if (match && match[1] && !match[1].startsWith('data:')) {
        imageUrls.add(match[1]);
      }
    }

    return Array.from(imageUrls);
  }

  /**
   * Extracts the full conversation (user + assistant messages) in document order.
   * Returns an array of { role, text, images? } objects.
   */
  extractFullConversation() {
    const messages = [];

    // Strategy 1: Use data-message-author-role attribute (modern ChatGPT)
    const roleContainers = document.querySelectorAll('[data-message-author-role]');
    if (roleContainers.length > 0) {
      // Convert NodeList to array and sort by document position
      const sorted = Array.from(roleContainers).sort((a, b) => {
        return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1;
      });

      for (const container of sorted) {
        const role = container.getAttribute('data-message-author-role') || 'unknown';

        // Extract text from markdown container if present
        const markdownDiv = container.querySelector('.markdown') || container.querySelector('.prose');
        let text = '';
        if (markdownDiv) {
          text = markdownDiv.textContent || markdownDiv.innerText;
        } else {
          text = container.textContent || container.innerText;
        }
        text = text.trim();

        // Collect images
        const images = this.extractImagesFromContainer(container);

        // Skip empty messages and system/tool messages
        if ((text || images.length > 0) && role !== 'tool') {
          messages.push({ role, text, images });
        }
      }
      return messages;
    }

    // Strategy 2: Fallback to XPath for "ChatGPT said:" and "You said:" patterns
    const patterns = [
      { role: 'assistant', xpath: "//text()[contains(., 'ChatGPT said:')]" },
      { role: 'user', xpath: "//text()[contains(., 'You said:')]" }
    ];

    const allNodes = [];
    for (const { role, xpath } of patterns) {
      try {
        const result = document.evaluate(xpath, document, null, XPathResult.UNORDERED_NODE_ITERATOR_TYPE, null);
        let node;
        while ((node = result.iterateNext())) {
          allNodes.push({ node, role });
        }
      } catch (e) {
        // ignore
      }
    }

    // Sort by document position
    allNodes.sort((a, b) => {
      return (a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1;
    });

    for (const { node, role } of allNodes) {
      let container = node.parentElement;
      let depth = 0;
      const MAX_DEPTH = 20;
      let validContainer = null;

      while (container && container !== document.body && depth < MAX_DEPTH) {
        depth++;
        if (container.classList && (
          container.classList.contains('group') ||
          container.classList.contains('w-full') ||
          container.querySelector('.markdown') ||
          container.tagName === 'ARTICLE'
        )) {
          validContainer = container;
          if (container.querySelector('.markdown')) break;
        }
        container = container.parentElement;
      }

      const targetContainer = validContainer || node.parentElement.parentElement;
      if (!targetContainer) continue;

      const markdownDiv = targetContainer.querySelector('.markdown') || targetContainer.querySelector('.prose');
      let text = '';
      if (markdownDiv) {
        text = markdownDiv.textContent || markdownDiv.innerText;
      } else {
        text = targetContainer.textContent || targetContainer.innerText;
      }
      text = text.trim();

      // Remove the "said:" prefix
      text = text.replace(/^(ChatGPT said:|You said:)\s*/i, '').trim();

      // Collect images from the target container
      const images = this.extractImagesFromContainer(targetContainer);

      if (text || images.length > 0) {
        messages.push({ role, text, images });
      }
    }

    return messages;
  }

  /**
   * Fetches an image URL via the background proxy to bypass CORS.
   * Returns a Blob.
   */
  async fetchImageBlob(url) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({
        action: 'proxyFetch',
        url: url
      }, async response => {
        if (chrome.runtime.lastError) {
          return reject(new Error(chrome.runtime.lastError.message));
        }
        if (response && response.success) {
          try {
            const res = await fetch(response.data);
            const blob = await res.blob();
            resolve(blob);
          } catch (e) {
            reject(new Error('Failed to decode image: ' + e.message));
          }
        } else {
          reject(new Error(response?.error || 'Failed to fetch image'));
        }
      });
    });
  }

  /**
   * Derives a file extension from a URL or content type.
   */
  getImageExtension(url, contentType) {
    if (contentType) {
      const ctMap = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/bmp': 'bmp' };
      if (ctMap[contentType]) return ctMap[contentType];
    }
    const match = url.match(/\.(\w{3,4})(?:\?|$)/i);
    if (match) {
      const ext = match[1].toLowerCase();
      if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp'].includes(ext)) return ext;
    }
    return 'png'; // default
  }

  /**
   * Exports the full conversation in the specified format.
   * Supported formats: 'txt', 'json', 'md'
   * If images are found in the chat, they are bundled into a ZIP alongside the conversation file.
   */
  async exportChat(format = 'txt') {
    this.updateStatus('Extracting conversation...');

    try {
      const messages = this.extractFullConversation();

      if (messages.length === 0) {
        this.notifyNoMessages();
        return;
      }

      // Collect all image URLs across messages
      const allImages = [];
      for (const msg of messages) {
        if (msg.images && msg.images.length > 0) {
          for (const url of msg.images) {
            allImages.push({ url, messageRole: msg.role });
          }
        }
      }

      const timestamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const hasImages = allImages.length > 0 && typeof JSZip !== 'undefined';

      this.updateStatus(`Exporting ${messages.length} messages${hasImages ? ` + ${allImages.length} images` : ''}...`);

      // Build conversation content
      let content = '';
      let mimeType = 'text/plain';
      let fileExt = 'txt';

      if (format === 'json') {
        mimeType = 'application/json';
        fileExt = 'json';
        content = JSON.stringify({
          exportedAt: new Date().toISOString(),
          source: window.location.href,
          messageCount: messages.length,
          imageCount: allImages.length,
          messages: messages.map(m => ({
            role: m.role,
            text: m.text,
            images: m.images || [],
            imageFiles: (m.images || []).map((url, i) => {
              const idx = allImages.findIndex(a => a.url === url);
              return idx !== -1 ? `images/image_${idx + 1}.${this.getImageExtension(url)}` : null;
            })
          }))
        }, null, 2);
      } else if (format === 'md') {
        mimeType = 'text/markdown';
        fileExt = 'md';
        const lines = [`# ChatGPT Conversation`, ``, `> Exported: ${new Date().toISOString()}`, `> Source: ${window.location.href}`, `> Messages: ${messages.length}`, `> Images: ${allImages.length}`, ``, `---`, ``];
        for (const msg of messages) {
          if (msg.role === 'user') {
            lines.push(`### 🧑 User`, ``, msg.text, ``);
          } else if (msg.role === 'assistant') {
            lines.push(`### 🤖 ChatGPT`, ``, msg.text, ``);
          } else {
            lines.push(`### ${msg.role}`, ``, msg.text, ``);
          }
          // Add image references
          if (msg.images && msg.images.length > 0) {
            lines.push(`**Images:**`, ``);
            for (let i = 0; i < msg.images.length; i++) {
              const url = msg.images[i];
              const idx = allImages.findIndex(a => a.url === url);
              const ext = this.getImageExtension(url);
              if (idx !== -1) {
                lines.push(`![image](images/image_${idx + 1}.${ext})`);
              } else {
                lines.push(`![image](${url})`);
              }
            }
            lines.push(``);
          }
          lines.push(`---`, ``);
        }
        content = lines.join('\n');
      } else {
        // Default: txt
        const lines = [`ChatGPT Conversation Export`, `Exported: ${new Date().toISOString()}`, `Source: ${window.location.href}`, `Messages: ${messages.length}`, `Images: ${allImages.length}`, `${'='.repeat(60)}`, ``];
        for (let i = 0; i < messages.length; i++) {
          const msg = messages[i];
          const speaker = msg.role === 'user' ? 'You' : (msg.role === 'assistant' ? 'ChatGPT' : msg.role);
          lines.push(`[${i + 1}] ${speaker}:`);
          if (msg.text) lines.push(msg.text);
          if (msg.images && msg.images.length > 0) {
            for (let j = 0; j < msg.images.length; j++) {
              const url = msg.images[j];
              const idx = allImages.findIndex(a => a.url === url);
              const ext = this.getImageExtension(url);
              if (idx !== -1) {
                lines.push(`[Image: images/image_${idx + 1}.${ext}]`);
              } else {
                lines.push(`[Image: ${url}]`);
              }
            }
          }
          lines.push('');
          lines.push('-'.repeat(60));
          lines.push('');
        }
        content = lines.join('\n');
      }

      if (hasImages) {
        // Build ZIP with conversation + images
        const zip = new JSZip();

        // Add conversation file
        const convFilename = `conversation.${fileExt}`;
        zip.file(convFilename, content);

        // Add images
        const imgFolder = zip.folder('images');
        for (let i = 0; i < allImages.length; i++) {
          const { url } = allImages[i];
          this.updateStatus(`Downloading image ${i + 1}/${allImages.length}...`);
          try {
            const blob = await this.fetchImageBlob(url);
            const ext = this.getImageExtension(url, blob.type);
            imgFolder.file(`image_${i + 1}.${ext}`, blob);
          } catch (err) {
            Logger.warn(`Failed to fetch image ${i + 1}: ${url}`, err);
            // Add a placeholder note file
            imgFolder.file(`image_${i + 1}_FAILED.txt`, `Failed to download: ${url}\nError: ${err.message}`);
          }
        }

        // Add a manifest
        const manifest = {
          exportedAt: new Date().toISOString(),
          source: window.location.href,
          messageCount: messages.length,
          imageCount: allImages.length,
          images: allImages.map((img, i) => ({
            index: i + 1,
            originalUrl: img.url,
            fromRole: img.messageRole,
            file: `images/image_${i + 1}.${this.getImageExtension(img.url)}`
          }))
        };
        zip.file('manifest.json', JSON.stringify(manifest, null, 2));

        this.updateStatus('Creating ZIP archive...');
        const zipBlob = await zip.generateAsync({ type: 'blob' });

        // Trigger download
        const zipUrl = URL.createObjectURL(zipBlob);
        const a = document.createElement('a');
        a.href = zipUrl;
        a.download = `chatgpt_conversation_${timestamp}.zip`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(zipUrl);

      } else {
        // No images — download conversation file directly
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `chatgpt_conversation_${timestamp}.${fileExt}`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }

      this.sendMessage({ type: 'downloadComplete' });

    } catch (error) {
      Logger.error('Export failed', error);
      this.notifyError(`Export failed: ${error.message}`);
    }
  }

  // Start the reading process
  startReading(settings = {}) {
    Logger.info("startReading called with:", JSON.stringify(settings));

    // 1. Stop existing playback mechanisms directly to avoid side-effects of stopReading()
    if (this.source === 'openai' || this.source === 'elevenlabs') {
      this.apiClient.reset();
    }
    this.synthesis.cancel();

    // 2. Clear queues
    this.textQueue.clear();
    this.audioBufferQueue = [];

    // 3. Apply settings
    if (settings.voiceName !== undefined) this.voiceName = settings.voiceName;
    if (settings.rate !== undefined) this.rate = settings.rate;
    if (settings.source !== undefined) this.source = settings.source;
    if (settings.apiKey !== undefined) this.apiKey = settings.apiKey;
    if (settings.elevenLabsApiKey !== undefined) this.elevenLabsApiKey = settings.elevenLabsApiKey;
    this.playOnce = !!settings.playOnce;

    // Validate voice name if source is OpenAI
    if (this.source === 'openai') {
      this.voiceName = this.getValidOpenAIVoice(this.voiceName);
    }

    try {
      const messages = this.findChatGPTMessages();

      if (messages.length === 0) {
        this.notifyNoMessages();
        return;
      }

      this.messages = messages;

      // 4. Determine Start Index cleanly
      let newIndex = 0;
      if (settings.startIndex !== undefined && settings.startIndex !== null) {
        newIndex = parseInt(settings.startIndex, 10);
        if (isNaN(newIndex)) newIndex = 0;
        // Clamp
        if (newIndex < 0) newIndex = 0;
        if (newIndex >= messages.length) newIndex = 0;
      }

      this.currentMessageIndex = newIndex;
      Logger.info(`Final resolved currentMessageIndex: ${this.currentMessageIndex} `);

      this.currentChunkIndex = 0;

      // 5. Update State
      this.isPlaying = true;
      this.isPaused = false;
      this.onCompleteCallback = null;
      if (this.iconManager) this.iconManager.reset();

      this.notifyStarted(messages.length, this.currentMessageIndex);

      this.queueMessage(this.currentMessageIndex);
      this.speakNext();

    } catch (error) {
      Logger.error('Error starting reading:', error);
      this.notifyError(error.message);
    }
  }

  // Update settings on the fly
  updateSettings(settings) {
    if (!settings) return;

    if (settings.apiKey !== undefined) this.apiKey = settings.apiKey;
    if (settings.elevenLabsApiKey !== undefined) this.elevenLabsApiKey = settings.elevenLabsApiKey;

    // Handle both 'voice' and 'voiceName' keys for compatibility
    if (settings.voice !== undefined) this.voiceName = settings.voice;
    if (settings.voiceName !== undefined) this.voiceName = settings.voiceName;

    if (settings.rate !== undefined) this.rate = Number(settings.rate);
    if (settings.source !== undefined) this.source = settings.source;
    if (settings.lang !== undefined) this.lang = settings.lang;
    if (settings.autoPlay !== undefined) this.autoPlay = settings.autoPlay;

    // Propagate to internal client if needed
    // NOTE: apiClient doesn't store settings, it takes them on generateSpeech. 
    // But if we had updateSettings on it, we'd call it. openAIClient.updateSettings doesn't exist in the class def I saw properly? 
    // Wait, I didn't see updateSettings in ApiTTSClient (formerly OpenAITTSClient).
    // Let's remove the call or check if it existed.
    // It seems it was: this.openAIClient.updateSettings(this.apiKey, this.voiceName, this.rate);
    // But in Step 13, OpenAITTSClient did NOT have updateSettings method. It had startMonitoring, generateSpeech, scheduleAudio, reset, stop, isAudioActive, dispose.
    // So line 1102 was calling a non-existent method? Or I missed it.
    // Let's assume it doesn't exist and I should remove it.
    if (this.source === 'openai') {
      this.voiceName = this.getValidOpenAIVoice(this.voiceName);
    }
  }

  // Queue the chunks for a specific message index
  queueMessage(index) {
    if (index >= this.messages.length) return;

    const text = this.messages[index];
    const chunks = this.splitTextIntoChunks(text);
    this.totalChunksInMessage = chunks.length;
    this.totalChunksInMessage = chunks.length;
    // this.currentChunkIndex = 0; // Reset for display purposes -- handled by playback loop now


    chunks.forEach(chunk => this.textQueue.enqueue(chunk));
  }

  // --- NEW: Audio Buffering Logic ---

  async startProcessingQueue() {
    this.audioBufferQueue = [];
    this.isFetching = false;

    // Create a new session ID
    this.currentSessionId = Date.now().toString();
    const session = this.currentSessionId;

    // Start the two independent loops
    this.fetchLoop(session);
    this.playLoop(session);
  }

  async fetchLoop(sessionId) {
    while (this.isPlaying && !this.isPaused) {
      try {
        // Session Check: If we stopped/restarted, this loop is stale. Die.
        if (sessionId !== this.currentSessionId) return;
        if (!this.isPlaying) return; // Guard

        // 1. Check if we need to fetch more
        // Keep up to 3 chunks in audio buffer to ensure smooth playback
        if (this.audioBufferQueue.length < TTS_CONFIG.BUFFER_SIZE && !this.textQueue.isEmpty()) {
          const chunkText = this.textQueue.dequeue();

          try {
            if (this.source === 'openai' || this.source === 'elevenlabs') {
              const isOn = this.source === 'openai';
              const activeKey = isOn ? this.apiKey : this.elevenLabsApiKey;

              if (!activeKey) {
                this.notifyError(`Missing ${isOn ? 'OpenAI' : 'ElevenLabs'} API Key`);
                this.isPlaying = false;
                return;
              }

              let voiceToUse = this.voiceName;
              if (isOn) {
                voiceToUse = this.getValidOpenAIVoice(this.voiceName);
              }

              const audio = await this.apiClient.generateSpeech(chunkText, voiceToUse, activeKey, this.rate, this.source);
              if (!this.isPlaying || sessionId !== this.currentSessionId) return; // Guard after await

              this.audioBufferQueue.push({ type: 'audio', data: audio, text: chunkText });
            } else {
              // For system TTS, we can't really "buffer" audio objects easily without playing them.
              // So we push a "task" that playLoop will execute directly.
              this.audioBufferQueue.push({ type: 'system', text: chunkText });
            }
          } catch (e) {
            console.error("Fetch error", e);
            // Re-queue the text so we don't lose it? Or skip?
            // Conservative: skip to avoid stuck loop, but notify user
            // Optimization: Add retry counter to prevent infinite retry loops
            this.notifyError("Fetch error: " + e.message);

            // For now, if fetch fails, we pause/stop to prevent rapid fire errors
            this.isPlaying = false;
            return;
          }
        } else if (this.textQueue.isEmpty() && this.currentMessageIndex < this.messages.length - 1 && !this.playOnce) {
          // Queue next message text
          this.currentMessageIndex++;
          this.queueMessage(this.currentMessageIndex);
          // Loop will continue and pick up new text chunks
        } else if (this.textQueue.isEmpty() && this.audioBufferQueue.length === 0 && !this.isPlayingAudio) {
          // Everything done?
          // For OpenAI/ElevenLabs, check if audio is still active using robust timestamp check
          const apiActive = ((this.source === 'openai' || this.source === 'elevenlabs') && this.apiClient.isAudioActive());

          if (!apiActive) {
            this.complete();
            return;
          } else {
            // Still playing audio, wait
            await new Promise(r => setTimeout(r, TTS_CONFIG.FETCH_RETRY_DELAY_MS));
            if (!this.isPlaying) return; // Guard
          }
        } else {
          // Buffer full or waiting for queue, wait a bit
          await new Promise(r => setTimeout(r, TTS_CONFIG.FETCH_RETRY_DELAY_MS));
          if (!this.isPlaying) return; // Guard
        }
      } catch (outerError) {
        console.error("Critical error in fetchLoop", outerError);
        this.isPlaying = false;
        return;
      }
    }
  }

  async playLoop(sessionId) {
    while (this.isPlaying) {
      try {
        // Session Check
        if (sessionId !== this.currentSessionId) return;
        if (!this.isPlaying) return; // Guard

        if (this.isPaused) {
          await new Promise(r => setTimeout(r, 200));
          continue; // Loop check will handle isPlaying
        }

        // If OpenAI/ElevenLabs, we can schedule ahead
        if (this.source === 'openai' || this.source === 'elevenlabs') {
          if (this.audioBufferQueue.length > 0) {
            const item = this.audioBufferQueue.shift();

            // If it's a "system" item in openai mode (shouldn't happen but safe guard)
            // or if it's actual audio data
            // We rely on the monitoring loop for UI updates
            const meta = {
              chunkIndex: this.currentChunkIndex + 1
            };

            await this.apiClient.scheduleAudio(
              item.data,
              {
                chunkIndex: this.currentChunkIndex, // This will be emitted when played
                text: item.text
              }
            );
            if (!this.isPlaying) return; // Guard

            this.currentChunkIndex++; // Move to next chunk for scheduling purposes
          } else {
            // Buffer empty, waiting via simple loop (could be optmized but fine for now)
            await new Promise(r => setTimeout(r, 100));
            if (!this.isPlaying) return; // Guard
          }
        } else {
          // SYSTEM MODE (Existing Logic)
          if (this.audioBufferQueue.length > 0) {
            const item = this.audioBufferQueue.shift();
            this.isPlayingAudio = true;
            this.currentChunkIndex++;

            this.sendMessage({
              type: 'progress',
              status: this.getStatus()
            });

            try {
              // Estimate duration for system TTS (approx 100ms per char / rate)
              // This is rough but better than nothing for pacing
              const estimatedDuration = (item.text.length * 80) / (this.rate || 1.0);

              await this.speakSystem(item.text, {
                estimatedDuration,
                onStart: () => {
                  this.captionManager.broadcastCaption(item.text, estimatedDuration);
                },
                onBoundary: (charIndex) => {
                  this.captionManager.broadcastImmediate(this.getCaptionTextAtBoundary(item.text, charIndex));
                }
              });
              if (!this.isPlaying) {
                this.isPlayingAudio = false;
                return; // Guard
              }
            } catch (e) {
              console.error("Playback error", e);
            }
            this.isPlayingAudio = false;
          } else {
            await new Promise(r => setTimeout(r, 100));
            if (!this.isPlaying) return; // Guard
          }
        }
      } catch (e) {
        console.error("Critical error in playLoop", e);
        // Don't crash the loop entirely, just pause a bit
        await new Promise(r => setTimeout(r, 1000));
        if (!this.isPlaying) return; // Guard
      }
    }
  }

  // Helper for system TTS validation wrapper to match async interface
  getCaptionTextAtBoundary(text, charIndex) {
    const safeIndex = Math.max(0, Math.min(Number(charIndex) || 0, text.length));
    const nextBreak = text.slice(safeIndex).search(/\s/);
    const endIndex = nextBreak === -1 ? text.length : safeIndex + nextBreak;

    return text.slice(0, endIndex).trim() || text.trim();
  }

  async speakSystem(text, options = {}) {
    // Check if voice is an extension voice
    let isExtension = false;
    if (this.voiceManager && this.voiceManager.systemVoices) {
      const voiceObj = this.voiceManager.systemVoices.find(v => v.name === this.voiceName);
      if (voiceObj && voiceObj.isExtensionVoice) {
        isExtension = true;
      }
    }

    if (isExtension) {
      return new Promise((resolve) => {
        // Send message to background
        chrome.runtime.sendMessage({
          action: 'speakSystemTts',
          text: text,
          voiceName: this.voiceName,
          rate: this.rate,
          emitCaptions: true,
          captionDuration: options.estimatedDuration || ((text.length * 80) / (this.rate || 1.0))
        }, (response) => {
          if (!response || !response.success) {
            Logger.warn("Extension TTS failed or timed out", response?.error);
          }
          resolve();
        });
      });
    }

    return new Promise(resolve => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = this.rate;
      if (this.voiceName) {
        const voices = this.synthesis.getVoices();
        const selected = voices.find(v => v.name === this.voiceName);
        if (selected) utterance.voice = selected;
      }

      // Safety timeout: If browser TTS hangs (common issue), resolve anyway
      const timeoutId = setTimeout(() => {
        Logger.warn("SpeechSynthesis timed out, skipping chunk");
        resolve();
      }, (text.length * 100) + 5000); // Rough estimate: 100ms per character + 5s buffer

      utterance.onend = () => {
        clearTimeout(timeoutId);
        resolve();
      };

      utterance.onstart = () => {
        if (options.onStart) {
          options.onStart();
        }
      };

      utterance.onerror = (e) => {
        clearTimeout(timeoutId);

        // Differentiate expected interruptions from actual errors
        if (e.error === 'interrupted' || e.error === 'canceled') {
          Logger.warn("SpeechSynthesis interrupted/canceled");
          resolve();
        } else {
          Logger.error("SpeechSynthesis error event:", e.error);
          // prevent rapid error loop
          setTimeout(resolve, 500);
        }
      };

      utterance.onboundary = (event) => {
        if (typeof event.charIndex === 'number' && options.onBoundary) {
          options.onBoundary(event.charIndex);
        }
      };

      this.synthesis.speak(utterance);
    });
  }

  // Legacy method stubs, flow is now controlled by startProcessingQueue
  speakNext() {
    this.startProcessingQueue();
  }

  pauseReading() {
    if (this.isPlaying && !this.isPaused) {
      if (this.source === 'openai' || this.source === 'elevenlabs') {
        this.apiClient.audioContext.suspend();
      } else {
        this.synthesis.pause();
      }
      this.isPaused = true;
      this.notifyPaused();
      this.captionManager.broadcastPause();
    }
  }

  resumeReading() {
    if (this.isPlaying && this.isPaused) {
      if (this.source === 'openai' || this.source === 'elevenlabs') {
        this.apiClient.audioContext.resume();
      } else {
        this.synthesis.resume();
      }
      this.isPaused = false;
      this.notifyResumed();
      this.captionManager.broadcastResume();
    }
  }

  stopReading(notify = true) {
    if (this.source === 'openai' || this.source === 'elevenlabs') {
      this.apiClient.reset(); // Use reset to clear schedule
    }
    try {
      this.synthesis.cancel();
    } catch (e) { }
    // Stop background TTS if any
    try {
      chrome.runtime.sendMessage({ action: 'stopSystemTts' }).catch(() => { });
    } catch (e) { }
    this.textQueue.clear();
    this.audioBufferQueue = []; // Clear buffer
    this.isPlaying = false;
    this.isPaused = false;
    this.currentMessageIndex = 0;
    this.currentChunkIndex = 0;
    this.onCompleteCallback = null;

    if (this.iconManager) this.iconManager.reset();

    if (notify) this.notifyStopped();
    this.captionManager.broadcastClear();
  }

  /**
   * Disposes of all resources to prevent memory leaks.
   */
  dispose() {
    this.stopReading(false);
    if (this.apiClient) {
      this.apiClient.dispose();
    }
    if (this.iconManager) {
      this.iconManager.dispose();
    }
    if (this.autoPlayManager) {
      this.autoPlayManager.dispose();
    }
  }

  complete() {
    this.isPlaying = false;
    if (this.onCompleteCallback) {
      this.onCompleteCallback();
      this.onCompleteCallback = null;
    }
    if (this.iconManager) this.iconManager.reset();
    this.notifyComplete();
  }

  // --- Notification Helpers ---

  notifyStarted(count, startIndex = 0) {
    this.sendMessage({ type: 'started', count, startIndex });
  }

  notifyPaused() {
    this.sendMessage({ type: 'paused' });
  }

  notifyResumed() {
    this.sendMessage({ type: 'resumed' });
  }

  notifyStopped() {
    this.sendMessage({ type: 'stopped' });
  }

  notifyComplete() {
    this.sendMessage({ type: 'complete' });
  }

  notifyNoMessages() {
    this.sendMessage({ type: 'noMessages' });
  }

  notifyError(error) {
    this.sendMessage({ type: 'error', error });
  }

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

  getStatus() {
    return {
      isPlaying: this.isPlaying,
      isPaused: this.isPaused,
      currentMessage: this.currentMessageIndex + 1,
      totalMessages: this.messages.length,
      currentChunk: this.currentChunkIndex,
      totalChunks: this.totalChunksInMessage
    };
  }


}

const ttsReader = new ChatGPTTTSReader();

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  switch (request.action) {
    case 'start':
      ttsReader.startReading(request.settings);
      break;
    case 'pause':
      ttsReader.pauseReading();
      break;
    case 'resume':
      ttsReader.resumeReading();
      break;
    case 'stop':
      ttsReader.stopReading();
      break;
    case 'updateSettings':
      ttsReader.updateSettings(request.settings);
      break;
    case 'downloadZip':
      ttsReader.downloadAllMessagesAsZip(request.settings);
      break;
    case 'downloadSegment':
      ttsReader.downloadSegment(request.index, request.settings);
      break;
    case 'status':
      // Just return status immediately
      break;
    case 'findMessages':
      try {
        const messages = ttsReader.findChatGPTMessages();
        sendResponse({
          success: true,
          count: messages.length,
          messages: messages // Send all messages
        });
      } catch (error) {
        sendResponse({ success: false, error: error.message || 'Error finding messages' });
      }
      return false; // Don't keep open
    case 'exportChat':
      ttsReader.exportChat(request.format || 'txt');
      sendResponse({ success: true, status: ttsReader.getStatus() });
      return false;
  }

  // Always return status for control actions
  sendResponse({ success: true, status: ttsReader.getStatus() });
  return true;
});

window.chatGPTTTSReader = ttsReader;
