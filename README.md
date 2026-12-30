# PyTube — YouTube Video & Audio Downloader

A full-stack Node.js web app for downloading YouTube videos (MP4) and audio (MP3, M4A, OPUS, WAV), structured for mobile packaging with **Capacitor**.

## Features
- **Video & Audio Extraction**: Download MP4 videos up to 4K/1080p/720p/etc., or extract audio in MP3, M4A, OPUS, or WAV.
- **Real-Time Progress**: Server-Sent Events (SSE) stream download & conversion progress to the UI.
- **Zero Manual Binary Setup**: Uses `yt-dlp-wrap` (auto-downloads `yt-dlp` on first run) and `ffmpeg-static`.
- **Capacitor-Ready**: Mobile-first UI with `capacitor.config.json` and configurable API Server URL in the Settings (`⚙`) modal.

## Run the Web App

```bash
npm install
npm start
```

Open `http://localhost:3000` in your browser.

## Build as a Mobile App (Capacitor)

1. Install a native platform (Android or iOS):
   ```bash
   npx cap add android
   # or
   npx cap add ios
   ```
2. Sync the `public/` web assets into the native project:
   ```bash
   npx cap sync
   ```
3. Open in Android Studio / Xcode:
   ```bash
   npx cap open android
   ```
4. Since YouTube extraction runs on the Node.js backend, start your Node server (`npm start`) and set its URL (e.g., `http://<your-lan-ip>:3000` or your deployed HTTPS URL) inside the app's **⚙ Server Settings**.
