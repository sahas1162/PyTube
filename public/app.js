const API_STORAGE_KEY = 'pytube_api_base';
// After deploying your backend (e.g. to Render/Railway), paste its URL here:
// Example: const DEFAULT_API_BASE = 'https://pytube-api.onrender.com';
const DEFAULT_API_BASE = '';

const els = {
  urlInput: document.getElementById('urlInput'),
  pasteBtn: document.getElementById('pasteBtn'),
  fetchBtn: document.getElementById('fetchBtn'),
  statusMsg: document.getElementById('statusMsg'),
  resultCard: document.getElementById('resultCard'),
  thumbImg: document.getElementById('thumbImg'),
  durationBadge: document.getElementById('durationBadge'),
  videoTitle: document.getElementById('videoTitle'),
  videoChannel: document.getElementById('videoChannel'),
  tabVideo: document.getElementById('tabVideo'),
  tabAudio: document.getElementById('tabAudio'),
  videoOptions: document.getElementById('videoOptions'),
  audioOptions: document.getElementById('audioOptions'),
  videoQuality: document.getElementById('videoQuality'),
  audioFormat: document.getElementById('audioFormat'),
  audioQuality: document.getElementById('audioQuality'),
  downloadBtn: document.getElementById('downloadBtn'),
  progressBox: document.getElementById('progressBox'),
  progressLabel: document.getElementById('progressLabel'),
  progressPercent: document.getElementById('progressPercent'),
  progressFill: document.getElementById('progressFill'),
  progressMeta: document.getElementById('progressMeta'),
  settingsBtn: document.getElementById('settingsBtn'),
  settingsModal: document.getElementById('settingsModal'),
  modalBackdrop: document.getElementById('modalBackdrop'),
  closeModalBtn: document.getElementById('closeModalBtn'),
  apiBaseInput: document.getElementById('apiBaseInput'),
  saveApiBtn: document.getElementById('saveApiBtn'),
  resetApiBtn: document.getElementById('resetApiBtn'),
};

let currentType = 'video';
let currentInfo = null;
let activeEventSource = null;

function getApiBase() {
  const saved = (localStorage.getItem(API_STORAGE_KEY) || '').trim().replace(/\/+$/, '');
  if (saved) return saved;
  return DEFAULT_API_BASE.trim().replace(/\/+$/, '');
}

async function readJsonResponse(res) {
  const text = await res.text();
  if (!text) {
    throw new Error(
      'Backend API not reachable (empty response). Set your Node server URL in ⚙ Server Settings.'
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      'Backend API returned an invalid response. Set your Node server URL in ⚙ Server Settings.'
    );
  }
}

function apiUrl(path) {
  return `${getApiBase()}${path}`;
}

function setStatus(message, isError = false) {
  if (!message) {
    els.statusMsg.classList.add('hidden');
    els.statusMsg.textContent = '';
    els.statusMsg.classList.remove('error');
    return;
  }
  els.statusMsg.textContent = message;
  els.statusMsg.classList.remove('hidden');
  els.statusMsg.classList.toggle('error', isError);
}

function switchTab(type) {
  currentType = type;
  const isVideo = type === 'video';
  els.tabVideo.classList.toggle('active', isVideo);
  els.tabAudio.classList.toggle('active', !isVideo);
  els.tabVideo.setAttribute('aria-selected', String(isVideo));
  els.tabAudio.setAttribute('aria-selected', String(!isVideo));
  els.videoOptions.classList.toggle('hidden', !isVideo);
  els.audioOptions.classList.toggle('hidden', isVideo);
}

function populateOptions(info) {
  els.videoQuality.innerHTML = '';
  const qualities =
    info.videoQualities && info.videoQualities.length
      ? info.videoQualities
      : [
          { value: '1080', label: '1080p' },
          { value: '720', label: '720p' },
          { value: '480', label: '480p' },
          { value: '360', label: '360p' },
        ];

  for (const q of qualities) {
    const opt = document.createElement('option');
    opt.value = q.value;
    opt.textContent = q.label;
    els.videoQuality.appendChild(opt);
  }

  els.audioFormat.innerHTML = '';
  const formats =
    info.audioFormats && info.audioFormats.length
      ? info.audioFormats
      : [{ value: 'mp3', label: 'MP3 (Universal)' }];

  for (const f of formats) {
    const opt = document.createElement('option');
    opt.value = f.value;
    opt.textContent = f.label;
    els.audioFormat.appendChild(opt);
  }
}

async function fetchVideoInfo() {
  const url = els.urlInput.value.trim();
  if (!url) {
    setStatus('Please paste a YouTube link first.', true);
    return;
  }

  setStatus('Fetching video details...');
  els.fetchBtn.disabled = true;
  els.resultCard.classList.add('hidden');
  els.progressBox.classList.add('hidden');

  try {
    const res = await fetch(apiUrl(`/api/info?url=${encodeURIComponent(url)}`));
    const data = await readJsonResponse(res);
    if (!res.ok) {
      throw new Error(data.error || 'Could not fetch video info.');
    }

    currentInfo = data;
    els.thumbImg.src = data.thumbnail || '';
    els.durationBadge.textContent = data.durationFormatted || '0:00';
    els.videoTitle.textContent = data.title;
    els.videoChannel.textContent = data.uploader;

    populateOptions(data);
    setStatus('');
    els.resultCard.classList.remove('hidden');
  } catch (err) {
    setStatus(err.message || 'Failed to fetch video info.', true);
  } finally {
    els.fetchBtn.disabled = false;
  }
}

function triggerFileDownload(downloadPath, fileName) {
  const fullUrl = apiUrl(downloadPath);
  // In Capacitor native WebView or mobile browser, opening/downloading via anchor works for attachment responses
  const a = document.createElement('a');
  a.href = fullUrl;
  a.download = fileName || '';
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function startDownload() {
  if (!currentInfo) return;

  if (activeEventSource) {
    activeEventSource.close();
    activeEventSource = null;
  }

  const payload = {
    url: els.urlInput.value.trim(),
    type: currentType,
    quality: currentType === 'video' ? els.videoQuality.value : els.audioQuality.value,
    format: els.audioFormat.value,
    title: currentInfo.title,
  };

  els.downloadBtn.disabled = true;
  els.progressBox.classList.remove('hidden');
  els.progressLabel.textContent = 'Starting job...';
  els.progressPercent.textContent = '0%';
  els.progressFill.style.width = '0%';
  els.progressMeta.textContent = '';

  try {
    const res = await fetch(apiUrl('/api/prepare'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const data = await readJsonResponse(res);
    if (!res.ok || !data.jobId) {
      throw new Error(data.error || 'Failed to start download.');
    }

    const evtSource = new EventSource(apiUrl(`/api/progress/${data.jobId}`));
    activeEventSource = evtSource;

    evtSource.onmessage = (event) => {
      const update = JSON.parse(event.data);
      const pct = typeof update.percent === 'number' ? Math.round(update.percent) : null;

      if (pct !== null) {
        els.progressPercent.textContent = `${pct}%`;
        els.progressFill.style.width = `${pct}%`;
      }

      if (update.status === 'downloading') {
        els.progressLabel.textContent = 'Downloading...';
        const parts = [];
        if (update.totalSize) parts.push(`Size: ${update.totalSize}`);
        if (update.currentSpeed) parts.push(`Speed: ${update.currentSpeed}`);
        if (update.eta) parts.push(`ETA: ${update.eta}`);
        els.progressMeta.textContent = parts.join(' • ');
      } else if (update.status === 'processing') {
        els.progressLabel.textContent = update.message || 'Processing...';
        els.progressMeta.textContent = 'Almost done...';
      } else if (update.status === 'ready') {
        els.progressLabel.textContent = 'Download starting!';
        els.progressPercent.textContent = '100%';
        els.progressFill.style.width = '100%';
        els.progressMeta.textContent = update.fileName || '';
        els.downloadBtn.disabled = false;
        evtSource.close();
        activeEventSource = null;
        triggerFileDownload(update.downloadUrl, update.fileName);
      } else if (update.status === 'error') {
        els.progressLabel.textContent = 'Error';
        els.progressMeta.textContent = update.message || 'Download failed.';
        els.downloadBtn.disabled = false;
        evtSource.close();
        activeEventSource = null;
      }
    };

    evtSource.onerror = () => {
      if (els.downloadBtn.disabled) {
        els.progressLabel.textContent = 'Connection lost';
        els.downloadBtn.disabled = false;
      }
      evtSource.close();
      activeEventSource = null;
    };
  } catch (err) {
    els.progressLabel.textContent = 'Error';
    els.progressMeta.textContent = err.message;
    els.downloadBtn.disabled = false;
  }
}

// Event listeners
els.pasteBtn.addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      els.urlInput.value = text.trim();
      els.urlInput.focus();
    }
  } catch {
    setStatus('Clipboard access denied. Please paste manually.', true);
  }
});

els.fetchBtn.addEventListener('click', fetchVideoInfo);
els.urlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') fetchVideoInfo();
});

els.tabVideo.addEventListener('click', () => switchTab('video'));
els.tabAudio.addEventListener('click', () => switchTab('audio'));
els.downloadBtn.addEventListener('click', startDownload);

// Settings modal
function openSettings() {
  els.apiBaseInput.value = localStorage.getItem(API_STORAGE_KEY) || '';
  els.settingsModal.classList.remove('hidden');
}

function closeSettings() {
  els.settingsModal.classList.add('hidden');
}

els.settingsBtn.addEventListener('click', openSettings);
els.closeModalBtn.addEventListener('click', closeSettings);
els.modalBackdrop.addEventListener('click', closeSettings);

els.saveApiBtn.addEventListener('click', () => {
  const val = els.apiBaseInput.value.trim().replace(/\/+$/, '');
  if (val) {
    localStorage.setItem(API_STORAGE_KEY, val);
  } else {
    localStorage.removeItem(API_STORAGE_KEY);
  }
  closeSettings();
});

els.resetApiBtn.addEventListener('click', () => {
  localStorage.removeItem(API_STORAGE_KEY);
  els.apiBaseInput.value = '';
  closeSettings();
});
