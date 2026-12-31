const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const {
  ensureYtDlp,
  isValidYouTubeUrl,
  getVideoInfo,
  getChannelVideos,
  startDownloadJob,
  cleanupOldTempFiles,
} = require('./src/ytdlp');

const app = express();
const PORT = process.env.PORT || 3000;

// Allow requests from Capacitor WebView origins (capacitor://localhost, http://localhost, etc.)
app.use(
  cors({
    origin: true,
    methods: ['GET', 'POST', 'OPTIONS'],
    exposedHeaders: ['Content-Disposition', 'Content-Length'],
  })
);
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// In-memory job store for active download/conversion jobs
const jobs = new Map();

// Periodic cleanup of stale temp files & expired jobs
setInterval(() => {
  cleanupOldTempFiles(30 * 60 * 1000);
  const now = Date.now();
  for (const [id, job] of jobs.entries()) {
    if (now - job.createdAt > 30 * 60 * 1000) {
      jobs.delete(id);
    }
  }
}, 5 * 60 * 1000);

function emitJobUpdate(job, payload) {
  job.state = { ...job.state, ...payload };
  const data = `data: ${JSON.stringify(job.state)}\n\n`;
  for (const client of job.clients) {
    client.write(data);
  }
}

app.get('/api/health', async (_req, res) => {
  try {
    await ensureYtDlp();
    res.json({ ok: true, status: 'ready' });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/info', async (req, res) => {
  const { url } = req.query;
  if (!isValidYouTubeUrl(url)) {
    return res.status(400).json({ error: 'Please provide a valid YouTube URL.' });
  }

  try {
    const info = await getVideoInfo(url.trim());
    res.json(info);
  } catch (err) {
    console.error('[api/info] Error:', err.message);
    const lines = String(err.message || '').split(/\r?\n/);
    const ytdlpError = lines.find((l) => l.includes('ERROR:')) || lines[0] || '';
    res.status(500).json({
      error: ytdlpError
        ? `Failed to fetch video info: ${ytdlpError}`
        : 'Failed to fetch video info. Make sure the video is public and the link is valid.',
    });
  }
});

app.get('/api/suggest', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) {
    return res.json({ suggestions: [] });
  }

  try {
    const url = `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=${encodeURIComponent(
      q
    )}`;
    const response = await fetch(url);
    const data = await response.json();
    const list = Array.isArray(data?.[1]) ? data[1].slice(0, 6) : [];
    res.json({ suggestions: list });
  } catch (err) {
    console.error('[api/suggest] Error:', err.message);
    res.json({ suggestions: [] });
  }
});

app.get('/api/channel', async (req, res) => {
  const query = String(req.query.query || '').trim();
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 5, 1), 20);
  const offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
  const channelOnly = req.query.channelOnly === 'true' || req.query.channelOnly === '1';

  if (!query) {
    return res.status(400).json({ error: 'Please enter a channel name or @handle.' });
  }

  try {
    const result = await getChannelVideos(query, limit, offset, channelOnly);
    res.json(result);
  } catch (err) {
    console.error('[api/channel] Error:', err.message);
    const lines = String(err.message || '').split(/\r?\n/);
    const ytdlpError = lines.find((l) => l.includes('ERROR:')) || lines[0] || '';
    res.status(500).json({
      error: ytdlpError
        ? `Failed to fetch channel videos: ${ytdlpError}`
        : 'Failed to fetch channel videos.',
    });
  }
});

app.post('/api/prepare', async (req, res) => {
  const { url, type = 'video', quality = '1080', format = 'mp3', title = 'pytube-media' } =
    req.body || {};

  if (!isValidYouTubeUrl(url)) {
    return res.status(400).json({ error: 'Please provide a valid YouTube URL.' });
  }

  const jobEntry = {
    createdAt: Date.now(),
    clients: new Set(),
    filePath: null,
    fileName: null,
    state: {
      status: 'starting',
      percent: 0,
      message: 'Preparing download...',
    },
  };

  const { jobId, promise } = startDownloadJob(
    { url: url.trim(), type, quality, format, title },
    (progress) => {
      emitJobUpdate(jobEntry, progress);
    }
  );

  jobs.set(jobId, jobEntry);

  promise
    .then((result) => {
      jobEntry.filePath = result.filePath;
      jobEntry.fileName = result.fileName;
      emitJobUpdate(jobEntry, {
        status: 'ready',
        percent: 100,
        message: 'Ready to save!',
        downloadUrl: `/api/file/${jobId}`,
        fileName: result.fileName,
      });
    })
    .catch((err) => {
      console.error(`[job ${jobId}] Failed:`, err.message);
      emitJobUpdate(jobEntry, {
        status: 'error',
        message: err.message || 'Download failed.',
      });
    });

  res.json({ jobId });
});

app.get('/api/progress/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) {
    return res.status(404).json({ error: 'Job not found.' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  // Send current state immediately
  res.write(`data: ${JSON.stringify(job.state)}\n\n`);
  job.clients.add(res);

  req.on('close', () => {
    job.clients.delete(res);
  });
});

app.get('/api/file/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job || !job.filePath || !fs.existsSync(job.filePath)) {
    return res.status(404).json({ error: 'File not ready or expired.' });
  }

  const stat = fs.statSync(job.filePath);
  const filePath = job.filePath;
  const fileName = job.fileName;

  res.setHeader('Content-Length', stat.size);
  res.setHeader(
    'Content-Disposition',
    `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`
  );

  const stream = fs.createReadStream(filePath);
  stream.pipe(res);

  const cleanup = () => {
    fs.unlink(filePath, () => {});
    jobs.delete(req.params.jobId);
  };

  res.on('finish', cleanup);
  res.on('close', () => {
    stream.destroy();
  });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`PyTube server running at http://localhost:${PORT}`);
  // Pre-warm yt-dlp binary in background
  ensureYtDlp().catch((err) => {
    console.warn('[yt-dlp] Pre-warm warning:', err.message);
  });
});
