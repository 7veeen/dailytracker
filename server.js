'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const db = require('./db');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const SYNC_TOKEN = (process.env.SYNC_TOKEN || '').trim();
const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5 MB

const PUBLIC_DIR = path.join(__dirname, 'public');
const DOWNLOADS_DIR = path.join(__dirname, 'downloads');
const SAMPLE_DIR = path.join(__dirname, 'sample-data');
const APK_PATH = path.join(DOWNLOADS_DIR, 'daytracker.apk');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.csv': 'text/csv; charset=utf-8',
  '.apk': 'application/vnd.android.package-archive',
  '.txt': 'text/plain; charset=utf-8',
};

/** @type {Set<http.ServerResponse>} */
const sseClients = new Set();

function broadcastEvent(eventName, payload) {
  const data = JSON.stringify(payload);
  const frame = `event: ${eventName}\ndata: ${data}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(frame);
    } catch {
      sseClients.delete(res);
    }
  }
}

// Keep SSE connections alive through proxies & mobile NAT
setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(': keepalive\n\n');
    } catch {
      sseClients.delete(res);
    }
  }
}, 25000).unref();

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Sync-Token');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendText(res, statusCode, text, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;

    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        reject(Object.assign(new Error('Request body too large (max 5 MB).'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (total === 0) {
        resolve({});
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(text));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload.'), { statusCode: 400 }));
      }
    });

    req.on('error', reject);
  });
}

function extractToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  const headerToken = req.headers['x-sync-token'];
  if (typeof headerToken === 'string') return headerToken.trim();
  return '';
}

function safeEqual(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function requireWriteAuth(req, res) {
  if (!SYNC_TOKEN) return true;
  const provided = extractToken(req);
  if (provided && safeEqual(provided, SYNC_TOKEN)) return true;
  sendJson(res, 401, {
    ok: false,
    error: 'Unauthorized. Please provide a valid Sync Token in Settings.',
  });
  return false;
}

function getApkInfo() {
  try {
    const stat = fs.statSync(APK_PATH);
    if (!stat.isFile()) return { available: false };
    return {
      available: true,
      filename: 'daytracker.apk',
      sizeBytes: stat.size,
      updatedAt: stat.mtime.toISOString(),
      downloadUrl: '/download/daytracker.apk',
    };
  } catch {
    return { available: false };
  }
}

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      const isIPv4 = net.family === 'IPv4' || net.family === 4;
      if (isIPv4 && !net.internal) {
        addresses.push({ interface: name, address: net.address });
      }
    }
  }
  return addresses;
}

function serveStaticFile(req, res, filePath, { downloadName = null, cacheControl = null } = {}) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      sendJson(res, 404, { ok: false, error: 'File not found.' });
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const headers = {
      'Content-Type': contentType,
      'Content-Length': stat.size,
    };

    if (downloadName) {
      headers['Content-Disposition'] = `attachment; filename="${downloadName}"`;
      headers['Cache-Control'] = 'no-store';
    } else if (cacheControl) {
      headers['Cache-Control'] = cacheControl;
    } else if (ext === '.html' || filePath.endsWith('sw.js')) {
      headers['Cache-Control'] = 'no-cache';
    } else {
      headers['Cache-Control'] = 'public, max-age=3600';
    }

    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) {
        sendText(res, 500, 'Failed to read file.');
      } else {
        res.destroy();
      }
    });
    stream.pipe(res);
  });
}

function buildSampleLogs() {
  const pad = (n) => String(n).padStart(2, '0');
  const formatLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = new Date();
  const makeDate = (offsetDays) =>
    formatLocal(new Date(today.getFullYear(), today.getMonth(), today.getDate() - offsetDays));

  return [
    {
      date: makeDate(0),
      source: 'sample',
      notes: 'Focused sprint on backend API and mobile dashboard UI.',
      entries: [
        { appName: 'VS Code', category: 'Work', minutes: 195, note: 'API & dashboard' },
        { appName: 'Chrome', category: 'Browser', minutes: 80, note: 'Docs & testing' },
        { appName: 'Notion', category: 'Study', minutes: 55, note: 'Architecture notes' },
        { appName: 'Teams', category: 'Communication', minutes: 45, note: 'Daily standup & sync' },
        { appName: 'YouTube', category: 'Media', minutes: 35, note: 'Tech talks' },
      ],
    },
    {
      date: makeDate(1),
      source: 'sample',
      notes: 'Documentation reading and weekly review.',
      entries: [
        { appName: 'VS Code', category: 'Work', minutes: 150, note: 'Bug fixes' },
        { appName: 'Obsidian', category: 'Study', minutes: 90, note: 'SQL notes' },
        { appName: 'Chrome', category: 'Browser', minutes: 65, note: 'Research' },
        { appName: 'Slack', category: 'Communication', minutes: 40, note: 'Team review' },
        { appName: 'Spotify', category: 'Media', minutes: 60, note: 'Focus playlist' },
      ],
    },
    {
      date: makeDate(2),
      source: 'sample',
      notes: 'Deep learning session and code refactoring.',
      entries: [
        { appName: 'VS Code', category: 'Work', minutes: 210, note: 'Refactor' },
        { appName: 'Terminal', category: 'Work', minutes: 50, note: 'Builds & tests' },
        { appName: 'Chrome', category: 'Browser', minutes: 70, note: 'MDN & StackOverflow' },
        { appName: 'Discord', category: 'Communication', minutes: 30, note: 'Study group' },
      ],
    },
    {
      date: makeDate(3),
      source: 'sample',
      notes: 'Lighter day with courses and evening gaming.',
      entries: [
        { appName: 'Coursera', category: 'Study', minutes: 110, note: 'Systems module' },
        { appName: 'Chrome', category: 'Browser', minutes: 55, note: 'Articles' },
        { appName: 'YouTube', category: 'Media', minutes: 75, note: 'Documentaries' },
        { appName: 'Steam', category: 'Gaming', minutes: 65, note: 'Break' },
      ],
    },
    {
      date: makeDate(4),
      source: 'sample',
      notes: 'Project kickoff and planning.',
      entries: [
        { appName: 'Figma', category: 'Work', minutes: 120, note: 'Wireframes' },
        { appName: 'VS Code', category: 'Work', minutes: 130, note: 'Setup repo' },
        { appName: 'Zoom', category: 'Communication', minutes: 60, note: 'Kickoff call' },
        { appName: 'Chrome', category: 'Browser', minutes: 50, note: 'References' },
      ],
    },
  ];
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const method = req.method;

  if (pathname === '/api/health' && method === 'GET') {
    const stats = db.getStats(7);
    sendJson(res, 200, {
      ok: true,
      name: 'DayTracker Server',
      version: '1.0.0',
      serverTime: new Date().toISOString(),
      authRequired: Boolean(SYNC_TOKEN),
      connectedClients: sseClients.size,
      totalDays: stats.totalDays,
      latestDate: stats.latestDate,
      apk: getApkInfo(),
    });
    return;
  }

  if (pathname === '/api/events' && method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ serverTime: new Date().toISOString() })}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    req.on('error', () => sseClients.delete(res));
    return;
  }

  if (pathname === '/api/download-info' && method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      apk: getApkInfo(),
      lanUrls: getLanAddresses().map((n) => `http://${n.address}:${PORT}`),
    });
    return;
  }

  if (pathname === '/api/stats' && method === 'GET') {
    const days = url.searchParams.get('days') || '7';
    sendJson(res, 200, {
      ok: true,
      stats: db.getStats(days),
    });
    return;
  }

  if (pathname === '/api/usage' && method === 'GET') {
    const from = url.searchParams.get('from') || undefined;
    const to = url.searchParams.get('to') || undefined;
    const limit = url.searchParams.get('limit') || '180';
    const logs = db.listDailyLogs({ from, to, limit });
    sendJson(res, 200, { ok: true, count: logs.length, logs });
    return;
  }

  if (pathname === '/api/usage' && method === 'POST') {
    if (!requireWriteAuth(req, res)) return;
    const body = await readJsonBody(req);
    const saved = db.upsertDailyLog({
      date: body.date,
      entries: body.entries,
      notes: body.notes || '',
      source: body.source || 'manual',
      mode: body.mode === 'merge' ? 'merge' : 'replace',
    });
    broadcastEvent('usage-updated', {
      date: saved.date,
      totalMinutes: saved.totalMinutes,
      updatedAt: saved.updatedAt,
    });
    sendJson(res, 201, {
      ok: true,
      log: saved,
      notifiedClients: sseClients.size,
    });
    return;
  }

  if (pathname === '/api/usage/bulk' && method === 'POST') {
    if (!requireWriteAuth(req, res)) return;
    const body = await readJsonBody(req);
    const days = Array.isArray(body.days) ? body.days : [];
    if (days.length === 0) {
      sendJson(res, 400, { ok: false, error: 'Expected non-empty "days" array.' });
      return;
    }
    const mode = body.mode === 'merge' ? 'merge' : 'replace';
    const source = body.source || 'csv';
    const saved = [];
    for (const day of days) {
      const log = db.upsertDailyLog({
        date: day.date,
        entries: day.entries,
        notes: day.notes || '',
        source: day.source || source,
        mode,
      });
      saved.push(log);
    }
    broadcastEvent('usage-updated', {
      dates: saved.map((d) => d.date),
      count: saved.length,
      updatedAt: new Date().toISOString(),
    });
    sendJson(res, 201, {
      ok: true,
      count: saved.length,
      logs: saved,
      notifiedClients: sseClients.size,
    });
    return;
  }

  if (pathname === '/api/sample-seed' && method === 'POST') {
    if (!requireWriteAuth(req, res)) return;
    const samples = buildSampleLogs();
    const saved = samples.map((day) =>
      db.upsertDailyLog({
        date: day.date,
        entries: day.entries,
        notes: day.notes,
        source: 'sample',
        mode: 'replace',
      })
    );
    broadcastEvent('usage-updated', {
      dates: saved.map((d) => d.date),
      count: saved.length,
      updatedAt: new Date().toISOString(),
    });
    sendJson(res, 201, {
      ok: true,
      count: saved.length,
      notifiedClients: sseClients.size,
    });
    return;
  }

  if (pathname === '/api/export' && method === 'GET') {
    const format = (url.searchParams.get('format') || 'json').toLowerCase();
    const logs = db.listDailyLogs({ limit: 1000 });
    const stamp = new Date().toISOString().slice(0, 10);
    if (format === 'csv') {
      const csv = db.toCsv(logs);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="daytracker-export-${stamp}.csv"`,
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(csv),
      });
      res.end(csv);
      return;
    }
    const json = JSON.stringify({ exportedAt: new Date().toISOString(), count: logs.length, days: logs }, null, 2);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="daytracker-export-${stamp}.json"`,
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(json),
    });
    res.end(json);
    return;
  }

  const singleDateMatch = pathname.match(/^\/api\/usage\/(\d{4}-\d{2}-\d{2})$/);
  if (singleDateMatch) {
    const date = singleDateMatch[1];
    if (method === 'GET') {
      const log = db.getDailyLog(date);
      if (!log) {
        sendJson(res, 404, { ok: false, error: `No usage recorded for ${date}.` });
        return;
      }
      sendJson(res, 200, { ok: true, log });
      return;
    }
    if (method === 'DELETE') {
      if (!requireWriteAuth(req, res)) return;
      const deleted = db.deleteDailyLog(date);
      if (!deleted) {
        sendJson(res, 404, { ok: false, error: `No usage recorded for ${date}.` });
        return;
      }
      broadcastEvent('usage-deleted', { date, updatedAt: new Date().toISOString() });
      sendJson(res, 200, { ok: true, deletedDate: date, notifiedClients: sseClients.size });
      return;
    }
  }

  sendJson(res, 404, { ok: false, error: `Unknown API route: ${method} ${pathname}` });
}

const server = http.createServer(async (req, res) => {
  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  let url;
  try {
    url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    sendJson(res, 400, { ok: false, error: 'Malformed request URL.' });
    return;
  }

  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }

    if (url.pathname === '/download/daytracker.apk' && (req.method === 'GET' || req.method === 'HEAD')) {
      if (!getApkInfo().available) {
        sendJson(res, 404, {
          ok: false,
          error: 'No daytracker.apk found yet. Place your built APK at downloads/daytracker.apk or install the PWA from /download.',
        });
        return;
      }
      serveStaticFile(req, res, APK_PATH, { downloadName: 'daytracker.apk' });
      return;
    }

    if (url.pathname.startsWith('/sample-data/') && (req.method === 'GET' || req.method === 'HEAD')) {
      const safeName = path.basename(url.pathname);
      const target = path.join(SAMPLE_DIR, safeName);
      if (path.dirname(target) !== SAMPLE_DIR) {
        sendJson(res, 403, { ok: false, error: 'Forbidden.' });
        return;
      }
      serveStaticFile(req, res, target, { downloadName: safeName });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return;
    }

    // Friendly page routes
    let relPath = decodeURIComponent(url.pathname);
    if (relPath === '/' || relPath === '/app' || relPath === '/history' || relPath === '/settings') {
      relPath = '/index.html';
    } else if (relPath === '/upload' || relPath === '/share') {
      relPath = '/upload.html';
    } else if (relPath === '/download' || relPath === '/apk') {
      relPath = '/download.html';
    }

    const resolved = path.normalize(path.join(PUBLIC_DIR, relPath));
    if (!resolved.startsWith(PUBLIC_DIR)) {
      sendJson(res, 403, { ok: false, error: 'Forbidden.' });
      return;
    }

    serveStaticFile(req, res, resolved);
  } catch (err) {
    const status = err.statusCode || (err.message && /Invalid|required/i.test(err.message) ? 400 : 500);
    console.error(`[${new Date().toISOString()}] ${req.method} ${url.pathname} ->`, err.message);
    if (!res.headersSent) {
      sendJson(res, status, { ok: false, error: err.message || 'Internal server error.' });
    }
  }
});

// Initialize DB & folders before accepting connections
db.initDb();
fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });

server.listen(PORT, HOST, () => {
  const lan = getLanAddresses();
  const apk = getApkInfo();
  console.log('');
  console.log('======================================================');
  console.log('  DayTracker Server is running!');
  console.log('======================================================');
  console.log(`  Database : ${db.getDbPath()}`);
  console.log(`  Auth     : ${SYNC_TOKEN ? 'Enabled (SYNC_TOKEN required for uploads)' : 'Open (set SYNC_TOKEN env var to protect)'}`);
  console.log(`  APK file : ${apk.available ? 'Ready at /download/daytracker.apk' : 'Not placed yet (PWA ready!)'}`);
  console.log('');
  console.log('  Laptop / Local:');
  console.log(`    Dashboard : http://localhost:${PORT}`);
  console.log(`    Upload    : http://localhost:${PORT}/upload`);
  console.log(`    Download  : http://localhost:${PORT}/download`);
  if (lan.length > 0) {
    console.log('');
    console.log('  Phone on the SAME Wi-Fi:');
    for (const item of lan) {
      console.log(`    http://${item.address}:${PORT}   (${item.interface})`);
    }
  }
  console.log('======================================================');
  console.log('');
});

function shutdown() {
  for (const res of sseClients) {
    try {
      res.end();
    } catch {
      // ignore
    }
  }
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
