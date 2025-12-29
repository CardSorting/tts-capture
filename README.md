# ChatGPT TTS Reader

A browser extension that finds all instances of "ChatGPT said:" in ChatGPT conversation threads and reads them aloud using the browser's native text-to-speech API.

## Features

- Automatically locates all "ChatGPT said:" instances on ChatGPT conversation pages
- Reads responses aloud using the device's native TTS (Web Speech API)
- Simple popup interface with start, pause, resume, and stop controls
- Shows message count and current reading status
- Displays found messages for verification

## Installation

### Chrome/Edge (Chromium-based browsers)

1. Download or clone this repository
2. Open Chrome/Edge and navigate to `chrome://extensions/` (or `edge://extensions/` for Edge)
3. Enable "Developer mode" (toggle in the top right)
4. Click "Load unpacked"
5. Select the `tts-capture` folder
6. The extension should now appear in your extensions list

### Icon Files (Optional)

The manifest references icon files (`icon16.png`, `icon48.png`, `icon128.png`). If you want to add custom icons:

- Create PNG files with dimensions 16x16, 48x48, and 128x128 pixels
- Place them in the extension root directory
- Or remove the icon references from `manifest.json` if you don't need them

## Usage

1. Navigate to a ChatGPT conversation page (e.g., `https://chatgpt.com/c/...`)
2. Click the extension icon in your browser toolbar
3. Click "Find Messages" to see how many "ChatGPT said:" instances were found
4. Click "Start Reading" to begin reading all messages aloud
5. Use "Pause", "Resume", and "Stop" buttons to control playback

## How It Works

The extension uses a content script that:

1. Searches the DOM for text nodes containing "ChatGPT said:"
2. Extracts the response text that follows each instance
3. Uses the browser's Web Speech API (`speechSynthesis`) to read the text aloud
4. Queues multiple messages for sequential reading

## Technical Details

- **Manifest Version**: 3
- **Permissions**: `activeTab` (only accesses the current tab)
- **Host Permissions**: `https://chatgpt.com/*`
- **TTS Engine**: Native browser Web Speech API

## Troubleshooting

### No messages found
- Make sure you are on a ChatGPT conversation page
- The page must contain text matching "ChatGPT said:"
- Try refreshing the page and clicking "Find Messages" again

### TTS not working
- Check that your browser supports the Web Speech API (Chrome/Edge should support it)
- Ensure your system volume is not muted
- Try refreshing the page and reloading the extension

### Extension not loading
- Make sure Developer mode is enabled
- Check the browser console for any error messages
- Verify all files are present in the extension directory

## Development

### File Structure

```
tts-capture/
├── manifest.json       # Extension manifest
├── content.js          # Content script (runs on ChatGPT pages)
├── popup.html          # Extension popup UI
├── popup.js            # Popup interaction logic
├── styles.css          # Popup styling
└── README.md           # This file
```

### Testing

1. Load the extension in developer mode
2. Navigate to a ChatGPT conversation
3. Open the browser console to see debug messages
4. Test the extension popup controls

## Notes

- The extension only works on `chatgpt.com` domains
- It requires the page to be fully loaded before finding messages
- The Web Speech API uses your system's default TTS voice
- Long messages will be read in full - use pause/stop if needed

## License

This project is provided as-is for personal use.

