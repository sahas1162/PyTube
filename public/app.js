const API_STORAGE_KEY = 'pytube_api_base';
// After deploying your backend (e.g. to Render/Railway), paste its URL here:
// Example: const DEFAULT_API_BASE = 'https://pytube-api.onrender.com';
const DEFAULT_API_BASE = '';

const els = {
  urlInput: document.getElementById('urlInput'),
  pasteBtn: document.getElementById('pasteBtn'),
  suggestBox: document.getElementById('suggestBox'),
  channelOnlyCheck: document.getElementById('channelOnlyCheck'),
  fetchBtn: document.getElementById('fetchBtn'),
  statusMsg: document.getElementById('statusMsg'),
  channelCard: document.getElementById('channelCard'),
  channelHeading: document.getElementById('channelHeading'),
  channelList: document.getElementById('channelList'),
  loadMoreBtn: document.getElementById('loadMoreBtn'),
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
let convertTimer = null;
let channelState = { query: '', offset: 0, channelOnly: false };

function stopConvertProgress() {
  if (convertTimer) {
    clearInterval(convertTimer);
    convertTimer = null;
  }
}

function startConvertProgress(durationSeconds) {
  if (convertTimer) return;
  const startedAt = Date.now();
  const estimatedSec = Math.max(8, Math.min(90, (Number(durationSeconds) || 180) * 0.025));
  els.progressPercent.textContent = '0%';
  els.progressFill.style.width = '0%';

  convertTimer = setInterval(() => {
    const elapsedSec = (Date.now() - startedAt) / 1000;
    // Smooth exponential approach toward 99% scaled by video duration
    const pct = Math.min(99, Math.round(99 * (1 - Math.exp(-elapsedSec / estimatedSec))));
    els.progressPercent.textContent = `${pct}%`;
    els.progressFill.style.width = `${pct}%`;
    els.progressMeta.textContent = `Elapsed: ${Math.floor(elapsedSec)}s`;
  }, 300);
}

function getApiBase() {
  const saved = (localStorage.getItem(API_STORAGE_KEY) || '').trim().replace(/\/+$/, '');
  if (saved) return saved;
  return DEFAULT_API_BASE.trim().replace(/\/+$/, '');
}

async function readJsonResponse(res) {
  const text = await res.text();
  if (!text) {
    const err = new Error(
      `Backend API not reachable (HTTP ${res.status}, empty response). Check your Node server or ⚙ Server Settings.`
    );
    err.retryable = res.status >= 502 || res.status === 0;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    const err = new Error(
      `Backend API returned an invalid response (HTTP ${res.status}). Check your Node server or ⚙ Server Settings.`
    );
    err.retryable = res.status >= 502;
    throw err;
  }
}

async function fetchApiJson(path, options = {}, onRetry = null) {
  const url = apiUrl(path);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, options);
      const data = await readJsonResponse(res);
      return { res, data };
    } catch (err) {
      const isNetworkOrWake =
        attempt === 0 && (err.retryable || err.name === 'TypeError');
      if (!isNetworkOrWake) throw err;
      if (onRetry) onRetry();
      await new Promise((r) => setTimeout(r, 3000));
    }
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

function isDirectVideoUrl(input) {
  try {
    const parsed = new URL(input.trim());
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtu.be') return parsed.pathname.length > 1;
    if (host.includes('youtube.com')) {
      return (
        parsed.searchParams.has('v') ||
        parsed.pathname.startsWith('/shorts/') ||
        parsed.pathname.startsWith('/live/')
      );
    }
    return false;
  } catch {
    return false;
  }
}

function renderChannelVideos(data, append = false) {
  if (!append) {
    els.channelHeading.textContent = data.channelUrl
      ? `${data.channelName} — Recent Videos`
      : `Related Videos — "${data.channelName}"`;
    els.channelList.innerHTML = '';
    channelState.offset = 0;
  }

  if (data.channelUrl) {
    channelState.query = data.channelUrl;
  }

  if (!data.videos || data.videos.length === 0) {
    if (!append) {
      setStatus('No recent videos found for that channel.', true);
    }
    els.loadMoreBtn.classList.add('hidden');
    return;
  }

  for (const video of data.videos) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'channel-item';

    const img = document.createElement('img');
    img.src = video.thumbnail || '';
    img.alt = video.title;

    const infoDiv = document.createElement('div');
    infoDiv.className = 'channel-item-info';

    const titleEl = document.createElement('div');
    titleEl.className = 'channel-item-title';
    titleEl.textContent = video.title;

    const metaEl = document.createElement('div');
    metaEl.className = 'channel-item-meta';
    metaEl.textContent = [video.uploader, video.durationFormatted].filter(Boolean).join(' • ');

    infoDiv.appendChild(titleEl);
    infoDiv.appendChild(metaEl);
    btn.appendChild(img);
    btn.appendChild(infoDiv);

    btn.addEventListener('click', () => {
      els.urlInput.value = video.url;
      loadVideoByUrl(video.url);
    });

    els.channelList.appendChild(btn);
  }

  channelState.offset += data.videos.length;
  els.loadMoreBtn.classList.toggle('hidden', !data.hasMore);
  els.channelCard.classList.remove('hidden');
}

async function loadMoreChannelVideos() {
  if (!channelState.query) return;

  els.loadMoreBtn.disabled = true;
  els.loadMoreBtn.textContent = 'Loading...';

  try {
    const { res, data } = await fetchApiJson(
      `/api/channel?query=${encodeURIComponent(channelState.query)}&limit=5&offset=${channelState.offset}&channelOnly=${channelState.channelOnly}`,
      {},
      () => {
        els.loadMoreBtn.textContent = 'Server waking up...';
      }
    );
    if (!res.ok) {
      throw new Error(data.error || 'Could not load more videos.');
    }
    renderChannelVideos(data, true);
  } catch (err) {
    setStatus(err.message || 'Failed to load more videos.', true);
  } finally {
    els.loadMoreBtn.disabled = false;
    els.loadMoreBtn.textContent = 'Load More Videos';
  }
}

async function loadVideoByUrl(url) {
  setStatus('Fetching video details...');
  els.fetchBtn.disabled = true;
  els.resultCard.classList.add('hidden');
  els.progressBox.classList.add('hidden');

  try {
    const { res, data } = await fetchApiJson(
      `/api/info?url=${encodeURIComponent(url)}`,
      {},
      () => setStatus('Server is waking up, retrying...')
    );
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
    els.resultCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (err) {
    setStatus(err.message || 'Failed to fetch video info.', true);
  } finally {
    els.fetchBtn.disabled = false;
  }
}

async function fetchVideoInfo() {
  const input = els.urlInput.value.trim();
  if (!input) {
    setStatus('Please paste a YouTube link or enter a channel name / @handle.', true);
    return;
  }

  if (isDirectVideoUrl(input)) {
    els.channelCard.classList.add('hidden');
    await loadVideoByUrl(input);
    return;
  }

  setStatus('Searching channel recent videos...');
  els.fetchBtn.disabled = true;
  els.channelCard.classList.add('hidden');
  els.resultCard.classList.add('hidden');
  els.progressBox.classList.add('hidden');

  try {
    const channelOnly = Boolean(els.channelOnlyCheck.checked);
    channelState = { query: input, offset: 0, channelOnly };
    const { res, data } = await fetchApiJson(
      `/api/channel?query=${encodeURIComponent(input)}&limit=5&offset=0&channelOnly=${channelOnly}`,
      {},
      () => setStatus('Server is waking up, retrying...')
    );
    if (!res.ok) {
      throw new Error(data.error || 'Could not fetch channel videos.');
    }
    setStatus('');
    renderChannelVideos(data, false);
  } catch (err) {
    setStatus(err.message || 'Failed to fetch channel videos.', true);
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
  stopConvertProgress();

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
    const { res, data } = await fetchApiJson(
      '/api/prepare',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      () => {
        els.progressLabel.textContent = 'Server waking up, retrying...';
      }
    );
    if (!res.ok || !data.jobId) {
      throw new Error(data.error || 'Failed to start download.');
    }

    const evtSource = new EventSource(apiUrl(`/api/progress/${data.jobId}`));
    activeEventSource = evtSource;

    evtSource.onmessage = (event) => {
      const update = JSON.parse(event.data);
      const pct = typeof update.percent === 'number' ? Math.round(update.percent) : null;

      if (update.status === 'downloading') {
        stopConvertProgress();
        if (pct !== null) {
          els.progressPercent.textContent = `${pct}%`;
          els.progressFill.style.width = `${pct}%`;
        }
        els.progressLabel.textContent = 'Downloading...';
        const parts = [];
        if (update.totalSize) parts.push(`Size: ${update.totalSize}`);
        if (update.currentSpeed) parts.push(`Speed: ${update.currentSpeed}`);
        if (update.eta) parts.push(`ETA: ${update.eta}`);
        els.progressMeta.textContent = parts.join(' • ');
      } else if (update.status === 'processing') {
        els.progressLabel.textContent = update.message || 'Converting...';
        startConvertProgress(currentInfo?.duration);
      } else if (update.status === 'ready') {
        stopConvertProgress();
        els.progressLabel.textContent = 'Download starting!';
        els.progressPercent.textContent = '100%';
        els.progressFill.style.width = '100%';
        els.progressMeta.textContent = update.fileName || '';
        els.downloadBtn.disabled = false;
        evtSource.close();
        activeEventSource = null;
        triggerFileDownload(update.downloadUrl, update.fileName);
      } else if (update.status === 'error') {
        stopConvertProgress();
        els.progressLabel.textContent = 'Error';
        els.progressMeta.textContent = update.message || 'Download failed.';
        els.downloadBtn.disabled = false;
        evtSource.close();
        activeEventSource = null;
      }
    };

    evtSource.onerror = () => {
      stopConvertProgress();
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

let suggestTimer = null;
let activeSuggestIndex = -1;

function hideSuggestions() {
  activeSuggestIndex = -1;
  els.suggestBox.classList.add('hidden');
  els.suggestBox.innerHTML = '';
}

function updateActiveSuggestion() {
  const items = els.suggestBox.querySelectorAll('.suggest-item');
  items.forEach((item, idx) => {
    const isActive = idx === activeSuggestIndex;
    item.classList.toggle('active', isActive);
    item.setAttribute('aria-selected', String(isActive));
    if (isActive) {
      els.urlInput.value = item.dataset.value || els.urlInput.value;
    }
  });
}

function renderSuggestions(items) {
  if (!items || items.length === 0) {
    hideSuggestions();
    return;
  }

  activeSuggestIndex = -1;
  els.suggestBox.innerHTML = '';
  for (const text of items) {
    const row = document.createElement('div');
    row.className = 'suggest-item';
    row.dataset.value = text;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', 'false');

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'suggest-main';

    const icon = document.createElement('span');
    icon.className = 'suggest-icon';
    icon.textContent = '🔍';

    const label = document.createElement('span');
    label.textContent = text;

    mainBtn.appendChild(icon);
    mainBtn.appendChild(label);
    mainBtn.addEventListener('click', () => {
      els.urlInput.value = text;
      hideSuggestions();
      fetchVideoInfo();
    });

    const fillBtn = document.createElement('button');
    fillBtn.type = 'button';
    fillBtn.className = 'suggest-fill';
    fillBtn.textContent = '↖';
    fillBtn.title = 'Fill search box';
    fillBtn.setAttribute('aria-label', `Fill "${text}" into search box`);
    fillBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      els.urlInput.value = `${text} `;
      els.urlInput.focus();
      els.urlInput.dispatchEvent(new Event('input'));
    });

    row.appendChild(mainBtn);
    row.appendChild(fillBtn);
    els.suggestBox.appendChild(row);
  }

  els.suggestBox.classList.remove('hidden');
}

els.urlInput.addEventListener('input', () => {
  const q = els.urlInput.value.trim();
  if (suggestTimer) clearTimeout(suggestTimer);

  if (q.length < 2 || /^https?:\/\//i.test(q) || q.startsWith('@')) {
    hideSuggestions();
    return;
  }

  suggestTimer = setTimeout(async () => {
    try {
      const res = await fetch(apiUrl(`/api/suggest?q=${encodeURIComponent(q)}`));
      if (!res.ok) return;
      const data = await res.json();
      if (els.urlInput.value.trim() === q) {
        renderSuggestions(data.suggestions);
      }
    } catch {
      // Ignore autocomplete network errors
    }
  }, 250);
});

els.fetchBtn.addEventListener('click', () => {
  hideSuggestions();
  fetchVideoInfo();
});

els.urlInput.addEventListener('keydown', (e) => {
  const items = els.suggestBox.querySelectorAll('.suggest-item');
  const isOpen = !els.suggestBox.classList.contains('hidden') && items.length > 0;

  if (e.key === 'ArrowDown' && isOpen) {
    e.preventDefault();
    activeSuggestIndex = (activeSuggestIndex + 1) % items.length;
    updateActiveSuggestion();
  } else if (e.key === 'ArrowUp' && isOpen) {
    e.preventDefault();
    activeSuggestIndex = activeSuggestIndex <= 0 ? items.length - 1 : activeSuggestIndex - 1;
    updateActiveSuggestion();
  } else if (e.key === 'Enter') {
    if (isOpen && activeSuggestIndex >= 0 && items[activeSuggestIndex]) {
      e.preventDefault();
      els.urlInput.value = items[activeSuggestIndex].dataset.value || els.urlInput.value;
    }
    hideSuggestions();
    fetchVideoInfo();
  } else if (e.key === 'Escape') {
    hideSuggestions();
  }
});

document.addEventListener('click', (e) => {
  if (!els.suggestBox.contains(e.target) && e.target !== els.urlInput) {
    hideSuggestions();
  }
});

els.tabVideo.addEventListener('click', () => switchTab('video'));
els.tabAudio.addEventListener('click', () => switchTab('audio'));
els.downloadBtn.addEventListener('click', startDownload);
els.loadMoreBtn.addEventListener('click', loadMoreChannelVideos);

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

// Pre-warm backend on page load (helps wake sleeping cloud instances like Render free tier)
fetch(apiUrl('/api/health')).catch(() => {});
