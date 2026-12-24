'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, 'data');

const DB_PATH = path.join(DATA_DIR, 'daytracker.db');

const VALID_CATEGORIES = [
  'Work',
  'Study',
  'Browser',
  'Communication',
  'Media',
  'Gaming',
  'Other',
];

const PRODUCTIVE_CATEGORIES = new Set(['Work', 'Study']);

let db;

function normalizeCategory(raw) {
  if (!raw || typeof raw !== 'string') return 'Other';
  const cleaned = raw.trim().toLowerCase();
  const match = VALID_CATEGORIES.find((c) => c.toLowerCase() === cleaned);
  if (match) return match;
  if (/(code|dev|work|office|design|docs|excel|ide|prod)/.test(cleaned)) return 'Work';
  if (/(study|learn|course|read|notes|research|edu)/.test(cleaned)) return 'Study';
  if (/(browser|web|chrome|edge|firefox|brave|safari)/.test(cleaned)) return 'Browser';
  if (/(chat|slack|teams|discord|mail|email|zoom|meet|whatsapp|comm)/.test(cleaned)) return 'Communication';
  if (/(video|music|youtube|netflix|spotify|stream|social|media|reddit|twitter)/.test(cleaned)) return 'Media';
  if (/(game|gaming|steam|epic|valorant|minecraft)/.test(cleaned)) return 'Gaming';
  return 'Other';
}

function isValidDate(dateStr) {
  return typeof dateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateStr);
}

function initDb() {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS daily_logs (
      date TEXT PRIMARY KEY,
      total_minutes INTEGER NOT NULL DEFAULT 0,
      productive_minutes INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'manual',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      app_name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Other',
      minutes INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (date) REFERENCES daily_logs(date) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_app_entries_date ON app_entries(date);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wellbeing_logs (
      date TEXT PRIMARY KEY,
      sleep_minutes INTEGER NOT NULL DEFAULT 0,
      bedtime TEXT NOT NULL DEFAULT '',
      wake_time TEXT NOT NULL DEFAULT '',
      sleep_quality INTEGER NOT NULL DEFAULT 0,
      phone_minutes INTEGER NOT NULL DEFAULT 0,
      unlocks INTEGER NOT NULL DEFAULT 0,
      notifications INTEGER NOT NULL DEFAULT 0,
      steps INTEGER NOT NULL DEFAULT 0,
      active_minutes INTEGER NOT NULL DEFAULT 0,
      focus_minutes INTEGER NOT NULL DEFAULT 0,
      mood TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'manual',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wellbeing_apps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      app_name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Other',
      minutes INTEGER NOT NULL DEFAULT 0,
      opens INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (date) REFERENCES wellbeing_logs(date) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_wellbeing_apps_date ON wellbeing_apps(date);
  `);

  return db;
}

function sanitizeEntries(entries) {
  if (!Array.isArray(entries)) return [];
  const merged = new Map();

  for (const item of entries) {
    if (!item || typeof item !== 'object') continue;
    const rawName = item.appName ?? item.app_name ?? item.app ?? item.name ?? '';
    const appName = String(rawName).trim().slice(0, 100);
    if (!appName) continue;

    let minutes = Number(item.minutes);
    if (!Number.isFinite(minutes)) {
      const h = Number(item.hours) || 0;
      const m = Number(item.mins) || 0;
      minutes = h * 60 + m;
    }
    minutes = Math.round(minutes);
    if (minutes <= 0) continue;
    if (minutes > 1440) minutes = 1440;

    const category = normalizeCategory(item.category);
    const note = item.note ? String(item.note).trim().slice(0, 300) : '';
    const key = `${appName.toLowerCase()}||${category}`;

    if (merged.has(key)) {
      const existing = merged.get(key);
      existing.minutes = Math.min(1440, existing.minutes + minutes);
      if (note && !existing.note.includes(note)) {
        existing.note = existing.note ? `${existing.note}; ${note}`.slice(0, 300) : note;
      }
    } else {
      merged.set(key, { appName, category, minutes, note });
    }
  }

  return Array.from(merged.values()).sort((a, b) => b.minutes - a.minutes);
}

function computeTotals(entries) {
  let totalMinutes = 0;
  let productiveMinutes = 0;
  for (const e of entries) {
    totalMinutes += e.minutes;
    if (PRODUCTIVE_CATEGORIES.has(e.category)) {
      productiveMinutes += e.minutes;
    }
  }
  return { totalMinutes, productiveMinutes };
}

function upsertDailyLog({ date, entries, notes = '', source = 'manual', mode = 'replace' }) {
  const database = initDb();
  if (!isValidDate(date)) {
    throw new Error('Invalid date format. Expected YYYY-MM-DD.');
  }

  const incoming = sanitizeEntries(entries);
  if (incoming.length === 0) {
    throw new Error('At least one valid app usage entry with positive minutes is required.');
  }

  const cleanSource = ['manual', 'csv', 'json', 'sample'].includes(source) ? source : 'manual';
  const cleanNotes = typeof notes === 'string' ? notes.trim().slice(0, 1000) : '';
  const now = new Date().toISOString();

  let finalEntries = incoming;
  let finalNotes = cleanNotes;

  if (mode === 'merge') {
    const existing = getDailyLog(date);
    if (existing) {
      finalEntries = sanitizeEntries([...existing.entries, ...incoming]);
      if (!finalNotes) {
        finalNotes = existing.notes;
      } else if (existing.notes && !existing.notes.includes(finalNotes)) {
        finalNotes = `${existing.notes}\n${finalNotes}`.slice(0, 1000);
      }
    }
  }

  const { totalMinutes, productiveMinutes } = computeTotals(finalEntries);

  database.exec('BEGIN');
  try {
    database
      .prepare(
        `INSERT INTO daily_logs (date, total_minutes, productive_minutes, notes, source, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(date) DO UPDATE SET
           total_minutes = excluded.total_minutes,
           productive_minutes = excluded.productive_minutes,
           notes = excluded.notes,
           source = excluded.source,
           updated_at = excluded.updated_at`
      )
      .run(date, totalMinutes, productiveMinutes, finalNotes, cleanSource, now);

    database.prepare('DELETE FROM app_entries WHERE date = ?').run(date);

    const insertEntry = database.prepare(
      'INSERT INTO app_entries (date, app_name, category, minutes, note) VALUES (?, ?, ?, ?, ?)'
    );
    for (const e of finalEntries) {
      insertEntry.run(date, e.appName, e.category, e.minutes, e.note);
    }

    database.exec('COMMIT');
  } catch (err) {
    database.exec('ROLLBACK');
    throw err;
  }

  return getDailyLog(date);
}

function getDailyLog(date) {
  const database = initDb();
  if (!isValidDate(date)) return null;

  const row = database
    .prepare(
      'SELECT date, total_minutes, productive_minutes, notes, source, updated_at FROM daily_logs WHERE date = ?'
    )
    .get(date);

  if (!row) return null;

  const entries = database
    .prepare(
      'SELECT id, app_name, category, minutes, note FROM app_entries WHERE date = ? ORDER BY minutes DESC, app_name ASC'
    )
    .all(date)
    .map((e) => ({
      id: e.id,
      appName: e.app_name,
      category: e.category,
      minutes: e.minutes,
      note: e.note,
    }));

  const topApp = entries.length > 0 ? entries[0] : null;
  const productivityPct =
    row.total_minutes > 0 ? Math.round((row.productive_minutes / row.total_minutes) * 100) : 0;

  return {
    date: row.date,
    totalMinutes: row.total_minutes,
    productiveMinutes: row.productive_minutes,
    productivityPct,
    notes: row.notes,
    source: row.source,
    updatedAt: row.updated_at,
    appCount: entries.length,
    topApp: topApp ? { appName: topApp.appName, category: topApp.category, minutes: topApp.minutes } : null,
    entries,
  };
}

function listDailyLogs({ from, to, limit = 180 } = {}) {
  const database = initDb();
  const conditions = [];
  const params = [];

  if (from && isValidDate(from)) {
    conditions.push('date >= ?');
    params.push(from);
  }
  if (to && isValidDate(to)) {
    conditions.push('date <= ?');
    params.push(to);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 180, 1), 1000);
  params.push(safeLimit);

  const rows = database
    .prepare(
      `SELECT date, total_minutes, productive_minutes, notes, source, updated_at
       FROM daily_logs ${where}
       ORDER BY date DESC
       LIMIT ?`
    )
    .all(...params);

  const entriesStmt = database.prepare(
    'SELECT app_name, category, minutes, note FROM app_entries WHERE date = ? ORDER BY minutes DESC'
  );

  return rows.map((row) => {
    const entries = entriesStmt.all(row.date).map((e) => ({
      appName: e.app_name,
      category: e.category,
      minutes: e.minutes,
      note: e.note,
    }));
    const topApp = entries[0] || null;
    const productivityPct =
      row.total_minutes > 0 ? Math.round((row.productive_minutes / row.total_minutes) * 100) : 0;

    return {
      date: row.date,
      totalMinutes: row.total_minutes,
      productiveMinutes: row.productive_minutes,
      productivityPct,
      notes: row.notes,
      source: row.source,
      updatedAt: row.updated_at,
      appCount: entries.length,
      topApp: topApp ? { appName: topApp.appName, category: topApp.category, minutes: topApp.minutes } : null,
      entries,
    };
  });
}

function deleteDailyLog(date) {
  const database = initDb();
  if (!isValidDate(date)) return false;
  const result = database.prepare('DELETE FROM daily_logs WHERE date = ?').run(date);
  return result.changes > 0;
}

function getStats(days = 7) {
  const database = initDb();
  const countDays = Math.min(Math.max(parseInt(days, 10) || 7, 1), 90);

  const allLogs = database
    .prepare(
      'SELECT date, total_minutes, productive_minutes FROM daily_logs ORDER BY date DESC'
    )
    .all();

  const totalDays = allLogs.length;

  // Build rolling window ending on today (local YYYY-MM-DD)
  const today = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const formatLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  const logByDate = new Map(allLogs.map((r) => [r.date, r]));
  const trend = [];
  for (let i = countDays - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const key = formatLocal(d);
    const hit = logByDate.get(key);
    trend.push({
      date: key,
      totalMinutes: hit ? hit.total_minutes : 0,
      productiveMinutes: hit ? hit.productive_minutes : 0,
    });
  }

  // Compute current streak ending today or yesterday
  let streak = 0;
  for (let i = 0; i < 365; i++) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const key = formatLocal(d);
    if (logByDate.has(key)) {
      streak++;
    } else if (i === 0) {
      // Allow today to not be logged yet if yesterday was logged
      continue;
    } else {
      break;
    }
  }

  const startDate = trend[0]?.date;
  const endDate = trend[trend.length - 1]?.date;

  const categoryRows = startDate
    ? database
        .prepare(
          `SELECT category, SUM(minutes) AS minutes
           FROM app_entries
           WHERE date >= ? AND date <= ?
           GROUP BY category
           ORDER BY minutes DESC`
        )
        .all(startDate, endDate)
    : [];

  const topApps = startDate
    ? database
        .prepare(
          `SELECT app_name, category, SUM(minutes) AS minutes, COUNT(DISTINCT date) AS days_used
           FROM app_entries
           WHERE date >= ? AND date <= ?
           GROUP BY lower(app_name)
           ORDER BY minutes DESC
           LIMIT 10`
        )
        .all(startDate, endDate)
        .map((r) => ({
          appName: r.app_name,
          category: r.category,
          minutes: r.minutes,
          daysUsed: r.days_used,
        }))
    : [];

  const windowTotal = trend.reduce((sum, d) => sum + d.totalMinutes, 0);
  const windowProductive = trend.reduce((sum, d) => sum + d.productiveMinutes, 0);
  const activeDaysInWindow = trend.filter((d) => d.totalMinutes > 0).length;

  return {
    totalDays,
    streak,
    latestDate: allLogs[0]?.date || null,
    windowDays: countDays,
    windowTotalMinutes: windowTotal,
    windowProductiveMinutes: windowProductive,
    windowAvgMinutes: activeDaysInWindow > 0 ? Math.round(windowTotal / activeDaysInWindow) : 0,
    windowProductivityPct:
      windowTotal > 0 ? Math.round((windowProductive / windowTotal) * 100) : 0,
    trend,
    categories: categoryRows.map((c) => ({ category: c.category, minutes: c.minutes })),
    topApps,
  };
}

function toCsv(logs) {
  const escape = (val) => {
    const s = String(val ?? '');
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const header = 'date,app_name,category,minutes,note,daily_notes,source,updated_at';
  const lines = [header];
  for (const log of logs) {
    for (const e of log.entries) {
      lines.push(
        [
          log.date,
          e.appName,
          e.category,
          e.minutes,
          e.note,
          log.notes,
          log.source,
          log.updatedAt,
        ]
          .map(escape)
          .join(',')
      );
    }
  }
  return lines.join('\n') + '\n';
}

function sanitizePhoneApps(apps) {
  if (!Array.isArray(apps)) return [];
  const merged = new Map();
  for (const item of apps) {
    if (!item || typeof item !== 'object') continue;
    const rawName = item.appName ?? item.app_name ?? item.app ?? item.name ?? '';
    const appName = String(rawName).trim().slice(0, 100);
    if (!appName) continue;

    let minutes = Number(item.minutes);
    if (!Number.isFinite(minutes)) {
      minutes = (Number(item.hours) || 0) * 60 + (Number(item.mins) || 0);
    }
    minutes = Math.min(1440, Math.max(0, Math.round(minutes)));
    if (minutes <= 0) continue;

    const category = normalizeCategory(item.category);
    const opens = Math.max(0, Math.round(Number(item.opens ?? item.unlocks) || 0));
    const key = `${appName.toLowerCase()}||${category}`;
    if (merged.has(key)) {
      const ex = merged.get(key);
      ex.minutes = Math.min(1440, ex.minutes + minutes);
      ex.opens += opens;
    } else {
      merged.set(key, { appName, category, minutes, opens });
    }
  }
  return Array.from(merged.values()).sort((a, b) => b.minutes - a.minutes);
}

function clampInt(val, min, max) {
  const n = Math.round(Number(val) || 0);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function upsertWellbeingLog(payload = {}) {
  const database = initDb();
  const date = payload.date;
  if (!isValidDate(date)) {
    throw new Error('Invalid date format. Expected YYYY-MM-DD.');
  }

  const mode = payload.mode === 'merge' ? 'merge' : 'replace';
  const existing = mode === 'merge' ? getWellbeingLog(date) : null;

  const incomingApps = sanitizePhoneApps(payload.phoneApps ?? payload.apps ?? []);
  const finalApps =
    mode === 'merge' && existing
      ? sanitizePhoneApps([...existing.phoneApps, ...incomingApps])
      : incomingApps;

  const appsSumMinutes = finalApps.reduce((s, a) => s + a.minutes, 0);

  let sleepMinutes =
    payload.sleepMinutes !== undefined
      ? clampInt(payload.sleepMinutes, 0, 1440)
      : payload.sleepHours !== undefined
      ? clampInt(Number(payload.sleepHours) * 60 + (Number(payload.sleepMins) || 0), 0, 1440)
      : existing
      ? existing.sleepMinutes
      : 0;

  let phoneMinutes =
    payload.phoneMinutes !== undefined
      ? clampInt(payload.phoneMinutes, 0, 1440)
      : payload.phoneHours !== undefined
      ? clampInt(Number(payload.phoneHours) * 60 + (Number(payload.phoneMins) || 0), 0, 1440)
      : appsSumMinutes > 0
      ? appsSumMinutes
      : existing
      ? existing.phoneMinutes
      : 0;

  if (phoneMinutes === 0 && appsSumMinutes > 0) phoneMinutes = appsSumMinutes;
  if (mode === 'merge' && existing && sleepMinutes === 0) sleepMinutes = existing.sleepMinutes;

  const bedtime =
    payload.bedtime !== undefined && String(payload.bedtime).trim() !== ''
      ? String(payload.bedtime).trim().slice(0, 16)
      : existing
      ? existing.bedtime
      : '';
  const wakeTime =
    payload.wakeTime !== undefined && String(payload.wakeTime).trim() !== ''
      ? String(payload.wakeTime).trim().slice(0, 16)
      : payload.wake_time !== undefined && String(payload.wake_time).trim() !== ''
      ? String(payload.wake_time).trim().slice(0, 16)
      : existing
      ? existing.wakeTime
      : '';

  const sleepQuality =
    payload.sleepQuality !== undefined && Number(payload.sleepQuality) > 0
      ? clampInt(payload.sleepQuality, 0, 5)
      : existing
      ? existing.sleepQuality
      : 0;

  const unlocks =
    payload.unlocks !== undefined
      ? clampInt(payload.unlocks, 0, 5000)
      : existing
      ? existing.unlocks
      : 0;
  const notifications =
    payload.notifications !== undefined
      ? clampInt(payload.notifications, 0, 50000)
      : existing
      ? existing.notifications
      : 0;
  const steps =
    payload.steps !== undefined
      ? clampInt(payload.steps, 0, 200000)
      : existing
      ? existing.steps
      : 0;
  const activeMinutes =
    payload.activeMinutes !== undefined
      ? clampInt(payload.activeMinutes, 0, 1440)
      : existing
      ? existing.activeMinutes
      : 0;
  const focusMinutes =
    payload.focusMinutes !== undefined
      ? clampInt(payload.focusMinutes, 0, 1440)
      : existing
      ? existing.focusMinutes
      : 0;
  const mood =
    payload.mood !== undefined && String(payload.mood).trim() !== ''
      ? String(payload.mood).trim().slice(0, 40)
      : existing
      ? existing.mood
      : '';
  const notes =
    payload.notes !== undefined
      ? String(payload.notes).trim().slice(0, 1000)
      : existing
      ? existing.notes
      : '';

  const allowedSources = ['manual', 'csv', 'json', 'wellbeing', 'health_connect', 'android_auto', 'sample', 'webhook'];
  const source = allowedSources.includes(payload.source) ? payload.source : 'manual';

  const hasAnyData =
    sleepMinutes > 0 ||
    phoneMinutes > 0 ||
    unlocks > 0 ||
    notifications > 0 ||
    steps > 0 ||
    activeMinutes > 0 ||
    focusMinutes > 0 ||
    finalApps.length > 0 ||
    Boolean(notes);

  if (!hasAnyData) {
    throw new Error('Provide at least one wellbeing metric (sleep, phone usage, steps, activity, or phone app).');
  }

  const now = payload.updatedAt && !Number.isNaN(Date.parse(payload.updatedAt))
    ? new Date(payload.updatedAt).toISOString()
    : new Date().toISOString();

  database.exec('BEGIN');
  try {
    database
      .prepare(
        `INSERT INTO wellbeing_logs (
           date, sleep_minutes, bedtime, wake_time, sleep_quality,
           phone_minutes, unlocks, notifications, steps, active_minutes,
           focus_minutes, mood, notes, source, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(date) DO UPDATE SET
           sleep_minutes = excluded.sleep_minutes,
           bedtime = excluded.bedtime,
           wake_time = excluded.wake_time,
           sleep_quality = excluded.sleep_quality,
           phone_minutes = excluded.phone_minutes,
           unlocks = excluded.unlocks,
           notifications = excluded.notifications,
           steps = excluded.steps,
           active_minutes = excluded.active_minutes,
           focus_minutes = excluded.focus_minutes,
           mood = excluded.mood,
           notes = excluded.notes,
           source = excluded.source,
           updated_at = excluded.updated_at`
      )
      .run(
        date,
        sleepMinutes,
        bedtime,
        wakeTime,
        sleepQuality,
        phoneMinutes,
        unlocks,
        notifications,
        steps,
        activeMinutes,
        focusMinutes,
        mood,
        notes,
        source,
        now
      );

    database.prepare('DELETE FROM wellbeing_apps WHERE date = ?').run(date);
    const insApp = database.prepare(
      'INSERT INTO wellbeing_apps (date, app_name, category, minutes, opens) VALUES (?, ?, ?, ?, ?)'
    );
    for (const a of finalApps) {
      insApp.run(date, a.appName, a.category, a.minutes, a.opens);
    }

    database.exec('COMMIT');
  } catch (err) {
    database.exec('ROLLBACK');
    throw err;
  }

  return getWellbeingLog(date);
}

function formatWellbeingRow(row, phoneApps) {
  return {
    date: row.date,
    sleepMinutes: row.sleep_minutes,
    bedtime: row.bedtime,
    wakeTime: row.wake_time,
    sleepQuality: row.sleep_quality,
    phoneMinutes: row.phone_minutes,
    unlocks: row.unlocks,
    notifications: row.notifications,
    steps: row.steps,
    activeMinutes: row.active_minutes,
    focusMinutes: row.focus_minutes,
    mood: row.mood,
    notes: row.notes,
    source: row.source,
    updatedAt: row.updated_at,
    appCount: phoneApps.length,
    topApp: phoneApps[0] ? { appName: phoneApps[0].appName, category: phoneApps[0].category, minutes: phoneApps[0].minutes } : null,
    phoneApps,
  };
}

function getWellbeingLog(date) {
  const database = initDb();
  if (!isValidDate(date)) return null;
  const row = database
    .prepare('SELECT * FROM wellbeing_logs WHERE date = ?')
    .get(date);
  if (!row) return null;

  const phoneApps = database
    .prepare('SELECT id, app_name, category, minutes, opens FROM wellbeing_apps WHERE date = ? ORDER BY minutes DESC, app_name ASC')
    .all(date)
    .map((a) => ({
      id: a.id,
      appName: a.app_name,
      category: a.category,
      minutes: a.minutes,
      opens: a.opens,
    }));

  return formatWellbeingRow(row, phoneApps);
}

function listWellbeingLogs({ from, to, limit = 180 } = {}) {
  const database = initDb();
  const conditions = [];
  const params = [];
  if (from && isValidDate(from)) {
    conditions.push('date >= ?');
    params.push(from);
  }
  if (to && isValidDate(to)) {
    conditions.push('date <= ?');
    params.push(to);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 180, 1), 1000);
  params.push(safeLimit);

  const rows = database
    .prepare(`SELECT * FROM wellbeing_logs ${where} ORDER BY date DESC LIMIT ?`)
    .all(...params);

  const appStmt = database.prepare(
    'SELECT app_name, category, minutes, opens FROM wellbeing_apps WHERE date = ? ORDER BY minutes DESC'
  );

  return rows.map((row) => {
    const phoneApps = appStmt.all(row.date).map((a) => ({
      appName: a.app_name,
      category: a.category,
      minutes: a.minutes,
      opens: a.opens,
    }));
    return formatWellbeingRow(row, phoneApps);
  });
}

function deleteWellbeingLog(date) {
  const database = initDb();
  if (!isValidDate(date)) return false;
  const result = database.prepare('DELETE FROM wellbeing_logs WHERE date = ?').run(date);
  return result.changes > 0;
}

function getWellbeingStats(days = 7) {
  const database = initDb();
  const countDays = Math.min(Math.max(parseInt(days, 10) || 7, 1), 90);
  const allLogs = database
    .prepare('SELECT date, sleep_minutes, phone_minutes, unlocks, steps, active_minutes, focus_minutes FROM wellbeing_logs ORDER BY date DESC')
    .all();

  const pad = (n) => String(n).padStart(2, '0');
  const formatLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = new Date();
  const byDate = new Map(allLogs.map((r) => [r.date, r]));

  const trend = [];
  for (let i = countDays - 1; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const key = formatLocal(d);
    const hit = byDate.get(key);
    trend.push({
      date: key,
      sleepMinutes: hit ? hit.sleep_minutes : 0,
      phoneMinutes: hit ? hit.phone_minutes : 0,
      unlocks: hit ? hit.unlocks : 0,
      steps: hit ? hit.steps : 0,
      activeMinutes: hit ? hit.active_minutes : 0,
      focusMinutes: hit ? hit.focus_minutes : 0,
    });
  }

  const sleepDays = trend.filter((d) => d.sleepMinutes > 0);
  const phoneDays = trend.filter((d) => d.phoneMinutes > 0);
  const stepDays = trend.filter((d) => d.steps > 0);

  return {
    totalDays: allLogs.length,
    latestDate: allLogs[0]?.date || null,
    windowDays: countDays,
    avgSleepMinutes: sleepDays.length ? Math.round(sleepDays.reduce((s, d) => s + d.sleepMinutes, 0) / sleepDays.length) : 0,
    avgPhoneMinutes: phoneDays.length ? Math.round(phoneDays.reduce((s, d) => s + d.phoneMinutes, 0) / phoneDays.length) : 0,
    avgUnlocks: phoneDays.length ? Math.round(phoneDays.reduce((s, d) => s + d.unlocks, 0) / phoneDays.length) : 0,
    avgSteps: stepDays.length ? Math.round(stepDays.reduce((s, d) => s + d.steps, 0) / stepDays.length) : 0,
    trend,
  };
}

function wellbeingToCsv(logs) {
  const escape = (val) => {
    const s = String(val ?? '');
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const header = 'date,sleep_minutes,bedtime,wake_time,sleep_quality,phone_minutes,unlocks,notifications,steps,active_minutes,focus_minutes,mood,notes,source,updated_at';
  const lines = [header];
  for (const log of logs) {
    lines.push(
      [
        log.date,
        log.sleepMinutes,
        log.bedtime,
        log.wakeTime,
        log.sleepQuality,
        log.phoneMinutes,
        log.unlocks,
        log.notifications,
        log.steps,
        log.activeMinutes,
        log.focusMinutes,
        log.mood,
        log.notes,
        log.source,
        log.updatedAt,
      ]
        .map(escape)
        .join(',')
    );
  }
  return lines.join('\n') + '\n';
}

function getDbPath() {
  return DB_PATH;
}

module.exports = {
  VALID_CATEGORIES,
  PRODUCTIVE_CATEGORIES,
  initDb,
  isValidDate,
  normalizeCategory,
  upsertDailyLog,
  getDailyLog,
  listDailyLogs,
  deleteDailyLog,
  getStats,
  toCsv,
  upsertWellbeingLog,
  getWellbeingLog,
  listWellbeingLogs,
  deleteWellbeingLog,
  getWellbeingStats,
  wellbeingToCsv,
  getDbPath,
};
