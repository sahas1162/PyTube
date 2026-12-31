const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const YTDlpWrap = require('yt-dlp-wrap').default;
const ffmpegPath = require('ffmpeg-static');

const BIN_DIR = path.join(__dirname, '..', 'bin');
const TMP_DIR = path.join(os.tmpdir(), 'pytube-downloads');
const BINARY_NAME = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
const BINARY_PATH = path.join(BIN_DIR, BINARY_NAME);

let initPromise = null;
let ytDlpInstance = null;

/**
 * Ensures tmp and bin directories exist and yt-dlp binary is available.
 */
async function ensureYtDlp() {
  if (ytDlpInstance) return ytDlpInstance;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    fs.mkdirSync(BIN_DIR, { recursive: true });
    fs.mkdirSync(TMP_DIR, { recursive: true });

    if (!fs.existsSync(BINARY_PATH)) {
      console.log(`[yt-dlp] Downloading binary to ${BINARY_PATH}...`);
      await YTDlpWrap.downloadFromGithub(BINARY_PATH);
      if (process.platform !== 'win32') {
        fs.chmodSync(BINARY_PATH, 0o755);
      }
      console.log('[yt-dlp] Download complete.');
    }

    ytDlpInstance = new YTDlpWrap(BINARY_PATH);
    return ytDlpInstance;
  })();

  try {
    return await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

/**
 * Validates whether a string is a supported YouTube URL.
 */
function isValidYouTubeUrl(input) {
  if (!input || typeof input !== 'string') return false;
  try {
    const parsed = new URL(input.trim());
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    return (
      host === 'youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'music.youtube.com' ||
      host === 'youtu.be'
    );
  } catch {
    return false;
  }
}

/**
 * Sanitizes a string for safe use as a download filename.
 */
function sanitizeFilename(name) {
  return (
    String(name || 'pytube-media')
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100) || 'pytube-media'
  );
}

/**
 * Formats duration in seconds to HH:MM:SS or MM:SS.
 */
function formatDuration(seconds) {
  if (!seconds || Number.isNaN(seconds)) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * Returns common yt-dlp arguments, including optional cookies from YOUTUBE_COOKIES env var.
 */
function getCommonYtDlpArgs() {
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--js-runtimes',
    'node',
    '--remote-components',
    'ejs:github',
  ];

  const cookiesContent = process.env.YOUTUBE_COOKIES;
  if (cookiesContent && cookiesContent.trim()) {
    fs.mkdirSync(TMP_DIR, { recursive: true });
    const cookiesPath = path.join(TMP_DIR, 'cookies.txt');
    fs.writeFileSync(cookiesPath, cookiesContent, 'utf8');
    args.push('--cookies', cookiesPath);
  }

  return args;
}

/**
 * Fetches video metadata and available quality options.
 */
async function getVideoInfo(url) {
  const ytDlp = await ensureYtDlp();
  const stdout = await ytDlp.execPromise([
    url,
    '--dump-single-json',
    '--ignore-no-formats-error',
    ...getCommonYtDlpArgs(),
  ]);

  const info = JSON.parse(stdout);
  const formats = Array.isArray(info.formats) ? info.formats : [];

  const heightSet = new Set();
  for (const f of formats) {
    if (f.vcodec && f.vcodec !== 'none' && f.height) {
      heightSet.add(f.height);
    }
  }

  const standardHeights = [2160, 1440, 1080, 720, 480, 360, 240];
  const availableHeights = standardHeights.filter((h) =>
    Array.from(heightSet).some((actual) => actual >= h * 0.9 && actual <= h * 1.1)
  );

  // Fallback if non-standard resolutions
  if (availableHeights.length === 0 && heightSet.size > 0) {
    const sorted = Array.from(heightSet).sort((a, b) => b - a);
    availableHeights.push(...sorted.slice(0, 5));
  }

  return {
    id: info.id,
    title: info.title || 'Untitled Video',
    uploader: info.uploader || info.channel || 'Unknown',
    duration: info.duration || 0,
    durationFormatted: formatDuration(info.duration),
    thumbnail: info.thumbnail || '',
    webpageUrl: info.webpage_url || url,
    videoQualities: availableHeights.map((h) => ({
      value: String(h),
      label: h >= 2160 ? '4K (2160p)' : h >= 1440 ? '2K (1440p)' : `${h}p`,
    })),
    audioFormats: [
      { value: 'mp3', label: 'MP3 (Universal)' },
      { value: 'm4a', label: 'M4A (AAC High Quality)' },
      { value: 'opus', label: 'OPUS (Smallest Size)' },
      { value: 'wav', label: 'WAV (Lossless)' },
    ],
  };
}

/**
 * Starts a download/conversion job and emits progress updates.
 */
function startDownloadJob({ url, type, quality, format, title }, onProgress) {
  const jobId = crypto.randomUUID();
  const isAudio = type === 'audio';
  const allowedAudioFormats = ['mp3', 'm4a', 'opus', 'wav'];
  const targetExt = isAudio
    ? allowedAudioFormats.includes(format)
      ? format
      : 'mp3'
    : 'mp4';

  const outputTemplate = path.join(TMP_DIR, `${jobId}.%(ext)s`);
  const expectedFile = path.join(TMP_DIR, `${jobId}.${targetExt}`);
  const safeName = `${sanitizeFilename(title)}.${targetExt}`;

  const args = [url, ...getCommonYtDlpArgs(), '--newline', '-o', outputTemplate];

  if (ffmpegPath) {
    args.push('--ffmpeg-location', ffmpegPath);
  }

  if (isAudio) {
    const bitrate = ['320', '192', '128'].includes(String(quality)) ? String(quality) : '192';
    args.push(
      '-f',
      'bestaudio/best',
      '-x',
      '--audio-format',
      targetExt,
      '--audio-quality',
      targetExt === 'wav' ? '0' : `${bitrate}K`
    );
  } else {
    const maxHeight = Number.parseInt(quality, 10) || 1080;
    args.push(
      '-f',
      `bestvideo[height<=${maxHeight}]+bestaudio/best[height<=${maxHeight}]/best`,
      '--merge-output-format',
      'mp4'
    );
  }

  const promise = (async () => {
    const ytDlp = await ensureYtDlp();
    return new Promise((resolve, reject) => {
      const emitter = ytDlp.exec(args);

      emitter.on('progress', (progress) => {
        if (onProgress) {
          onProgress({
            status: 'downloading',
            percent: typeof progress.percent === 'number' ? progress.percent : null,
            totalSize: progress.totalSize || null,
            currentSpeed: progress.currentSpeed || null,
            eta: progress.eta || null,
          });
        }
      });

      emitter.on('ytDlpEvent', (eventType, eventData) => {
        if (eventType === 'ExtractAudio' || eventType === 'Merger') {
          if (onProgress) {
            onProgress({
              status: 'processing',
              percent: 0,
              message: isAudio ? 'Converting audio...' : 'Merging video & audio...',
            });
          }
        }
      });

      emitter.on('error', (err) => reject(err));

      emitter.on('close', () => {
        if (fs.existsSync(expectedFile)) {
          resolve({
            jobId,
            filePath: expectedFile,
            fileName: safeName,
            ext: targetExt,
          });
        } else {
          // Fallback: find any file matching jobId.* in TMP_DIR
          const files = fs.readdirSync(TMP_DIR).filter((f) => f.startsWith(`${jobId}.`));
          if (files.length > 0) {
            const actualPath = path.join(TMP_DIR, files[0]);
            const actualExt = path.extname(files[0]).slice(1) || targetExt;
            resolve({
              jobId,
              filePath: actualPath,
              fileName: `${sanitizeFilename(title)}.${actualExt}`,
              ext: actualExt,
            });
          } else {
            reject(new Error('Output file was not created by yt-dlp.'));
          }
        }
      });
    });
  })();

  return { jobId, promise };
}

/**
 * Resolves a plain channel name to its YouTube /videos URL using YouTube's channel search filter.
 */
async function resolveChannelVideosUrl(query) {
  try {
    const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(
      query
    )}&sp=EgIQAg%3D%3D`;
    const res = await fetch(searchUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    const html = await res.text();
    const match = html.match(/"channelRenderer":\{"channelId":"(UC[a-zA-Z0-9_-]+)"/);
    if (match && match[1]) {
      return `https://www.youtube.com/channel/${match[1]}/videos`;
    }
  } catch {
    // Fall back to search if resolution fails
  }
  return null;
}

/**
 * Fetches videos for a channel URL/@handle, resolved channel (when channelOnly), or general YouTube search.
 */
async function getChannelVideos(query, limit = 5, offset = 0, channelOnly = false) {
  const ytDlp = await ensureYtDlp();
  const trimmed = String(query || '').trim();
  if (!trimmed) {
    throw new Error('Please provide a channel name, @handle, or channel URL.');
  }

  const safeOffset = Math.max(0, Number.parseInt(offset, 10) || 0);
  const safeLimit = Math.min(Math.max(1, Number.parseInt(limit, 10) || 5), 20);

  let target = null;
  if (/^https?:\/\//i.test(trimmed)) {
    const cleanUrl = trimmed.replace(/\/+$/, '');
    target = /\/(videos|streams|shorts)$/i.test(cleanUrl) ? cleanUrl : `${cleanUrl}/videos`;
  } else if (trimmed.startsWith('@')) {
    target = `https://www.youtube.com/${trimmed}/videos`;
  } else if (channelOnly) {
    target = (await resolveChannelVideosUrl(trimmed)) || null;
  }

  const isUrlTarget = Boolean(target);
  const fetchCount = safeLimit + 1;
  const args = [
    isUrlTarget ? target : `ytsearch${safeOffset + fetchCount}:${trimmed}`,
    '--flat-playlist',
    '--dump-single-json',
    '--no-warnings',
  ];

  if (isUrlTarget) {
    args.push('--playlist-start', String(safeOffset + 1));
    args.push('--playlist-end', String(safeOffset + fetchCount));
  }

  const stdout = await ytDlp.execPromise(args);
  const data = JSON.parse(stdout);
  const entries = (Array.isArray(data.entries) ? data.entries : []).filter((e) => e && e.id);
  const pageEntries = isUrlTarget
    ? entries.slice(0, safeLimit)
    : entries.slice(safeOffset, safeOffset + safeLimit);
  const hasMore = isUrlTarget
    ? entries.length > safeLimit
    : entries.length > safeOffset + safeLimit;

  return {
    channelName: data.channel || data.uploader || data.title || trimmed,
    channelUrl: isUrlTarget ? target : null,
    hasMore,
    videos: pageEntries.map((e) => {
      const videoUrl =
        e.webpage_url || e.url?.startsWith('http')
          ? e.webpage_url || e.url
          : `https://www.youtube.com/watch?v=${e.id}`;
      const thumb =
        (Array.isArray(e.thumbnails) && e.thumbnails.length
          ? e.thumbnails[e.thumbnails.length - 1].url
          : '') || `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg`;

      return {
        id: e.id,
        title: e.title || 'Untitled Video',
        url: videoUrl,
        thumbnail: thumb,
        durationFormatted: formatDuration(e.duration),
        uploader: e.uploader || e.channel || data.channel || data.uploader || '',
      };
    }),
  };
}

/**
 * Removes temporary files older than maxAgeMs.
 */
function cleanupOldTempFiles(maxAgeMs = 30 * 60 * 1000) {
  if (!fs.existsSync(TMP_DIR)) return;
  const now = Date.now();
  for (const entry of fs.readdirSync(TMP_DIR)) {
    const fullPath = path.join(TMP_DIR, entry);
    try {
      const stat = fs.statSync(fullPath);
      if (now - stat.mtimeMs > maxAgeMs) {
        fs.unlinkSync(fullPath);
      }
    } catch {
      // Ignore cleanup errors
    }
  }
}

module.exports = {
  ensureYtDlp,
  isValidYouTubeUrl,
  getVideoInfo,
  getChannelVideos,
  startDownloadJob,
  cleanupOldTempFiles,
  TMP_DIR,
};
