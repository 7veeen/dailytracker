(function () {
  'use strict';

  const CATEGORIES = ['Work', 'Study', 'Browser', 'Communication', 'Media', 'Gaming', 'Other'];
  const PRODUCTIVE = new Set(['Work', 'Study']);
  const MOODS = ['', 'Energized', 'Focused', 'Calm', 'Productive', 'Okay', 'Tired', 'Stressed'];

  function getApiBase() {
    return (localStorage.getItem('dt_server_url') || '').trim().replace(/\/+$/, '');
  }

  function getSyncToken() {
    return (localStorage.getItem('dt_sync_token') || '').trim();
  }

  function authHeaders(extra = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, extra);
    const token = getSyncToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return headers;
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function formatDuration(mins) {
    const total = Math.max(0, Math.round(Number(mins) || 0));
    const h = Math.floor(total / 60);
    const m = total % 60;
    if (h === 0) return `${m}m`;
    if (m === 0) return `${h}h`;
    return `${h}h ${m}m`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function normalizeCategory(raw) {
    if (!raw) return 'Other';
    const c = String(raw).trim().toLowerCase();
    const exact = CATEGORIES.find((x) => x.toLowerCase() === c);
    if (exact) return exact;
    if (/(code|dev|work|office|design|docs|excel|ide|prod)/.test(c)) return 'Work';
    if (/(study|learn|course|read|notes|research|edu|kindle)/.test(c)) return 'Study';
    if (/(browser|web|chrome|edge|firefox|brave|safari)/.test(c)) return 'Browser';
    if (/(chat|slack|teams|discord|mail|email|zoom|meet|whatsapp|telegram|phone|call|comm)/.test(c)) return 'Communication';
    if (/(video|music|youtube|netflix|spotify|stream|social|instagram|reddit|tiktok|twitter|media)/.test(c)) return 'Media';
    if (/(game|gaming|steam|epic|valorant|minecraft)/.test(c)) return 'Gaming';
    return 'Other';
  }

  function parseCsvRows(text) {
    const rows = [];
    let row = [];
    let cur = '';
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const next = text[i + 1];
      if (inQuotes) {
        if (ch === '"' && next === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          cur += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(cur.trim());
        cur = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && next === '\n') i++;
        row.push(cur.trim());
        if (row.some((c) => c !== '')) rows.push(row);
        row = [];
        cur = '';
      } else {
        cur += ch;
      }
    }
    row.push(cur.trim());
    if (row.some((c) => c !== '')) rows.push(row);
    return rows;
  }

  function parseMinutesValue(raw) {
    if (raw === null || raw === undefined || raw === '') return 0;
    const s = String(raw).trim().toLowerCase();
    const hm = s.match(/^(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+)\s*m)?$/);
    if (hm && (hm[1] || hm[2])) {
      return Math.round(parseFloat(hm[1] || '0') * 60 + parseInt(hm[2] || '0', 10));
    }
    const colon = s.match(/^(\d+):(\d{1,2})$/);
    if (colon) {
      return parseInt(colon[1], 10) * 60 + parseInt(colon[2], 10);
    }
    const num = Number(s);
    return Number.isFinite(num) ? Math.round(num) : 0;
  }

  function parseUploadedFile(filename, content, fallbackDate) {
    const ext = (filename || '').split('.').pop().toLowerCase();
    const isJson = ext === 'json' || content.trim().startsWith('{') || content.trim().startsWith('[');

    if (isJson) {
      const parsed = JSON.parse(content);
      if (parsed && Array.isArray(parsed.days)) {
        return {
          source: 'json',
          days: parsed.days
            .filter((d) => d && /^\d{4}-\d{2}-\d{2}$/.test(d.date) && Array.isArray(d.entries))
            .map((d) => ({
              date: d.date,
              notes: d.notes || '',
              source: 'json',
              entries: d.entries
                .map((e) => ({
                  appName: String(e.appName ?? e.app_name ?? e.app ?? e.name ?? '').trim(),
                  category: normalizeCategory(e.category),
                  minutes:
                    e.minutes !== undefined
                      ? parseMinutesValue(e.minutes)
                      : Math.round((Number(e.hours) || 0) * 60 + (Number(e.mins) || 0)),
                  note: e.note ? String(e.note).trim() : '',
                }))
                .filter((e) => e.appName && e.minutes > 0),
            }))
            .filter((d) => d.entries.length > 0),
        };
      }
      if (parsed && Array.isArray(parsed.entries)) {
        const date = /^\d{4}-\d{2}-\d{2}$/.test(parsed.date) ? parsed.date : fallbackDate;
        const entries = parsed.entries
          .map((e) => ({
            appName: String(e.appName ?? e.app_name ?? e.app ?? e.name ?? '').trim(),
            category: normalizeCategory(e.category),
            minutes:
              e.minutes !== undefined
                ? parseMinutesValue(e.minutes)
                : Math.round((Number(e.hours) || 0) * 60 + (Number(e.mins) || 0)),
            note: e.note ? String(e.note).trim() : '',
          }))
          .filter((e) => e.appName && e.minutes > 0);
        return {
          source: 'json',
          days: entries.length ? [{ date, notes: parsed.notes || '', source: 'json', entries }] : [],
        };
      }
      if (Array.isArray(parsed)) {
        const byDate = new Map();
        for (const item of parsed) {
          if (item && Array.isArray(item.entries)) {
            const date = /^\d{4}-\d{2}-\d{2}$/.test(item.date) ? item.date : fallbackDate;
            byDate.set(date, {
              date,
              notes: item.notes || '',
              source: 'json',
              entries: item.entries
                .map((e) => ({
                  appName: String(e.appName ?? e.app_name ?? e.app ?? e.name ?? '').trim(),
                  category: normalizeCategory(e.category),
                  minutes: parseMinutesValue(e.minutes ?? e.duration),
                  note: e.note ? String(e.note).trim() : '',
                }))
                .filter((e) => e.appName && e.minutes > 0),
            });
            continue;
          }
          const date = /^\d{4}-\d{2}-\d{2}$/.test(item.date) ? item.date : fallbackDate;
          const appName = String(item.appName ?? item.app_name ?? item.app ?? item.name ?? '').trim();
          const minutes =
            item.minutes !== undefined
              ? parseMinutesValue(item.minutes)
              : Math.round((Number(item.hours) || 0) * 60 + (Number(item.mins) || 0));
          if (!appName || minutes <= 0) continue;
          if (!byDate.has(date)) byDate.set(date, { date, notes: '', source: 'json', entries: [] });
          byDate.get(date).entries.push({
            appName,
            category: normalizeCategory(item.category),
            minutes,
            note: item.note ? String(item.note).trim() : '',
          });
        }
        return { source: 'json', days: Array.from(byDate.values()) };
      }
      throw new Error('Unrecognized JSON format. Download the sample JSON template for reference.');
    }

    const rows = parseCsvRows(content);
    if (rows.length < 2) {
      throw new Error('CSV must include a header row and at least one data row.');
    }
    const headers = rows[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
    const col = (...names) => headers.findIndex((h) => names.includes(h));

    const idxDate = col('date', 'day');
    const idxApp = col('appname', 'app', 'application', 'name', 'program', 'website');
    const idxCat = col('category', 'type', 'group');
    const idxMin = col('minutes', 'mins', 'minute', 'duration', 'durationminutes', 'time');
    const idxHours = col('hours', 'hrs', 'hour');
    const idxNote = col('note', 'notes', 'comment', 'details');
    const idxDayNote = col('dailynotes', 'dailynote', 'summary');

    if (idxApp === -1) {
      throw new Error('CSV is missing an app column (expected "app_name", "app", or "name").');
    }
    if (idxMin === -1 && idxHours === -1) {
      throw new Error('CSV is missing a duration column (expected "minutes" or "hours").');
    }

    const byDate = new Map();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const appName = (r[idxApp] || '').trim();
      if (!appName) continue;

      let minutes = idxMin !== -1 ? parseMinutesValue(r[idxMin]) : 0;
      if (minutes <= 0 && idxHours !== -1) {
        minutes = Math.round((parseFloat(r[idxHours]) || 0) * 60);
      }
      if (minutes <= 0) continue;

      const rawDate = idxDate !== -1 ? (r[idxDate] || '').trim() : '';
      const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : fallbackDate;
      const category = normalizeCategory(idxCat !== -1 ? r[idxCat] : '');
      const note = idxNote !== -1 ? (r[idxNote] || '').trim() : '';
      const dayNote = idxDayNote !== -1 ? (r[idxDayNote] || '').trim() : '';

      if (!byDate.has(date)) {
        byDate.set(date, { date, notes: dayNote, source: 'csv', entries: [] });
      } else if (dayNote && !byDate.get(date).notes) {
        byDate.get(date).notes = dayNote;
      }

      byDate.get(date).entries.push({ appName, category, minutes, note });
    }

    const days = Array.from(byDate.values()).sort((a, b) => b.date.localeCompare(a.date));
    if (days.length === 0) throw new Error('No valid usage rows found in CSV.');
    return { source: 'csv', days };
  }

  function parseWellbeingFile(filename, content, fallbackDate) {
    const ext = (filename || '').split('.').pop().toLowerCase();
    const isJson = ext === 'json' || content.trim().startsWith('{') || content.trim().startsWith('[');

    const mapDay = (raw) => {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(raw.date) ? raw.date : fallbackDate;
      const phoneApps = Array.isArray(raw.phoneApps || raw.apps)
        ? (raw.phoneApps || raw.apps)
            .map((a) => ({
              appName: String(a.appName ?? a.app_name ?? a.app ?? a.name ?? '').trim(),
              category: normalizeCategory(a.category),
              minutes:
                a.minutes !== undefined
                  ? parseMinutesValue(a.minutes)
                  : Math.round((Number(a.hours) || 0) * 60 + (Number(a.mins) || 0)),
              opens: Math.max(0, Math.round(Number(a.opens ?? a.unlocks) || 0)),
            }))
            .filter((a) => a.appName && a.minutes > 0)
        : [];
      return {
        date,
        sleepMinutes:
          raw.sleepMinutes !== undefined
            ? parseMinutesValue(raw.sleepMinutes)
            : raw.sleep_minutes !== undefined
            ? parseMinutesValue(raw.sleep_minutes)
            : raw.sleepHours !== undefined
            ? Math.round(Number(raw.sleepHours) * 60)
            : 0,
        bedtime: String(raw.bedtime || '').trim(),
        wakeTime: String(raw.wakeTime ?? raw.wake_time ?? '').trim(),
        sleepQuality: Number(raw.sleepQuality ?? raw.sleep_quality) || 0,
        phoneMinutes:
          raw.phoneMinutes !== undefined
            ? parseMinutesValue(raw.phoneMinutes)
            : raw.phone_minutes !== undefined
            ? parseMinutesValue(raw.phone_minutes)
            : phoneApps.reduce((s, a) => s + a.minutes, 0),
        unlocks: Math.round(Number(raw.unlocks) || 0),
        notifications: Math.round(Number(raw.notifications) || 0),
        steps: Math.round(Number(raw.steps) || 0),
        activeMinutes: parseMinutesValue(raw.activeMinutes ?? raw.active_minutes ?? 0),
        focusMinutes: parseMinutesValue(raw.focusMinutes ?? raw.focus_minutes ?? 0),
        mood: String(raw.mood || '').trim(),
        notes: String(raw.notes || '').trim(),
        source: 'wellbeing',
        phoneApps,
      };
    };

    if (isJson) {
      const parsed = JSON.parse(content);
      if (parsed && Array.isArray(parsed.wellbeing)) {
        return { source: 'wellbeing', days: parsed.wellbeing.map(mapDay) };
      }
      if (parsed && Array.isArray(parsed.days)) {
        return { source: 'wellbeing', days: parsed.days.map(mapDay) };
      }
      if (Array.isArray(parsed)) {
        return { source: 'wellbeing', days: parsed.map(mapDay) };
      }
      if (parsed && typeof parsed === 'object') {
        return { source: 'wellbeing', days: [mapDay(parsed)] };
      }
      throw new Error('Unrecognized wellbeing JSON format.');
    }

    const rows = parseCsvRows(content);
    if (rows.length < 2) {
      throw new Error('CSV must include a header row and at least one data row.');
    }
    const headers = rows[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
    const col = (...names) => headers.findIndex((h) => names.includes(h));

    const idxDate = col('date', 'day');
    const idxSleep = col('sleepminutes', 'sleep', 'sleepduration');
    const idxSleepHrs = col('sleephours', 'sleephrs');
    const idxBed = col('bedtime', 'sleepstart');
    const idxWake = col('waketime', 'sleepend');
    const idxQual = col('sleepquality', 'quality');
    const idxPhone = col('phoneminutes', 'screentime', 'screenminutes', 'phoneduration');
    const idxUnlocks = col('unlocks', 'pickups');
    const idxNotif = col('notifications', 'alerts');
    const idxSteps = col('steps', 'stepcount');
    const idxActive = col('activeminutes', 'exercise', 'workoutminutes', 'activity');
    const idxFocus = col('focusminutes', 'mindfulminutes', 'meditation');
    const idxMood = col('mood');
    const idxNotes = col('notes', 'note', 'summary');
    const idxApp = col('appname', 'app', 'application');
    const idxAppCat = col('category', 'type');
    const idxAppMin = col('minutes', 'appminutes', 'duration');
    const idxAppOpens = col('opens', 'appunlocks');

    const byDate = new Map();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const rawDate = idxDate !== -1 ? (r[idxDate] || '').trim() : '';
      const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : fallbackDate;

      if (!byDate.has(date)) {
        byDate.set(date, {
          date,
          sleepMinutes: 0,
          bedtime: '',
          wakeTime: '',
          sleepQuality: 0,
          phoneMinutes: 0,
          unlocks: 0,
          notifications: 0,
          steps: 0,
          activeMinutes: 0,
          focusMinutes: 0,
          mood: '',
          notes: '',
          source: 'wellbeing',
          phoneApps: [],
        });
      }
      const d = byDate.get(date);
      if (idxSleep !== -1 && r[idxSleep]) d.sleepMinutes = parseMinutesValue(r[idxSleep]);
      if (idxSleepHrs !== -1 && r[idxSleepHrs] && !d.sleepMinutes) {
        d.sleepMinutes = Math.round((parseFloat(r[idxSleepHrs]) || 0) * 60);
      }
      if (idxBed !== -1 && r[idxBed]) d.bedtime = r[idxBed];
      if (idxWake !== -1 && r[idxWake]) d.wakeTime = r[idxWake];
      if (idxQual !== -1 && r[idxQual]) d.sleepQuality = Number(r[idxQual]) || 0;
      if (idxPhone !== -1 && r[idxPhone]) d.phoneMinutes = parseMinutesValue(r[idxPhone]);
      if (idxUnlocks !== -1 && r[idxUnlocks]) d.unlocks = Math.round(Number(r[idxUnlocks]) || 0);
      if (idxNotif !== -1 && r[idxNotif]) d.notifications = Math.round(Number(r[idxNotif]) || 0);
      if (idxSteps !== -1 && r[idxSteps]) d.steps = Math.round(Number(r[idxSteps]) || 0);
      if (idxActive !== -1 && r[idxActive]) d.activeMinutes = parseMinutesValue(r[idxActive]);
      if (idxFocus !== -1 && r[idxFocus]) d.focusMinutes = parseMinutesValue(r[idxFocus]);
      if (idxMood !== -1 && r[idxMood]) d.mood = r[idxMood];
      if (idxNotes !== -1 && r[idxNotes]) d.notes = r[idxNotes];
      if (idxApp !== -1 && r[idxApp]) {
        const mins = idxAppMin !== -1 ? parseMinutesValue(r[idxAppMin]) : 0;
        if (mins > 0) {
          d.phoneApps.push({
            appName: r[idxApp].trim(),
            category: normalizeCategory(idxAppCat !== -1 ? r[idxAppCat] : ''),
            minutes: mins,
            opens: idxAppOpens !== -1 ? Math.round(Number(r[idxAppOpens]) || 0) : 0,
          });
        }
      }
    }

    const days = Array.from(byDate.values()).sort((a, b) => b.date.localeCompare(a.date));
    if (days.length === 0) throw new Error('No valid wellbeing rows found in CSV.');
    return { source: 'wellbeing', days };
  }

  function mount(container, options = {}) {
    const onSuccess = typeof options.onSuccess === 'function' ? options.onSuccess : () => {};
    let domain = options.initialDomain === 'laptop' ? 'laptop' : 'wellbeing';
    let laptopTab = 'manual';
    let wbTab = 'manual';
    let parsedLaptop = null;
    let parsedWb = null;

    let laptopRows = [
      { appName: 'VS Code', category: 'Work', hours: 2, mins: 30, note: '' },
      { appName: 'Chrome', category: 'Browser', hours: 1, mins: 15, note: '' },
    ];

    let wbAppRows = [
      { appName: 'WhatsApp', category: 'Communication', hours: 0, mins: 40, opens: 15 },
      { appName: 'Instagram', category: 'Media', hours: 0, mins: 35, opens: 10 },
      { appName: 'YouTube', category: 'Media', hours: 0, mins: 45, opens: 6 },
    ];

    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Upload &amp; Auto-Sync Data</h2>
            <div class="card-subtitle">Saved locally if offline &amp; synced automatically when app and webpage are online.</div>
          </div>
          <div class="seg-tabs" role="tablist">
            <button type="button" class="seg-tab ${domain === 'wellbeing' ? 'active' : ''}" data-domain="wellbeing">Phone &amp; Wellbeing</button>
            <button type="button" class="seg-tab ${domain === 'laptop' ? 'active' : ''}" data-domain="laptop">Laptop Usage</button>
          </div>
        </div>

        <div class="form-grid cols-2" style="margin-bottom: 14px;">
          <div class="field">
            <label for="dt-up-date">Date</label>
            <input id="dt-up-date" type="date" class="input" value="${todayStr()}" />
          </div>
          <div class="field">
            <label for="dt-up-mode">If this date already has data</label>
            <select id="dt-up-mode" class="select">
              <option value="merge">Merge / update fields</option>
              <option value="replace">Replace existing day</option>
            </select>
          </div>
        </div>

        <!-- ============ PHONE & WELLBEING SECTION ============ -->
        <div id="dt-domain-wellbeing" class="${domain === 'wellbeing' ? '' : 'hidden'}">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:14px; flex-wrap:wrap;">
            <div class="seg-tabs">
              <button type="button" class="seg-tab active" data-wb-tab="manual">Sleep &amp; Activity Entry</button>
              <button type="button" class="seg-tab" data-wb-tab="file">Import Wellbeing File</button>
            </div>
            <button type="button" class="btn btn-sm hidden" id="dt-wb-native-capture">Auto-Read Phone Usage</button>
          </div>

          <div id="dt-wb-panel-manual">
            <div class="subcard">
              <div class="subcard-title">😴 Sleep</div>
              <div class="form-grid cols-4">
                <div class="field">
                  <label for="wb-sleep-h">Sleep Hours</label>
                  <input id="wb-sleep-h" type="number" min="0" max="24" class="input tabular" value="7" />
                </div>
                <div class="field">
                  <label for="wb-sleep-m">Minutes</label>
                  <input id="wb-sleep-m" type="number" min="0" max="59" class="input tabular" value="30" />
                </div>
                <div class="field">
                  <label for="wb-bedtime">Bedtime</label>
                  <input id="wb-bedtime" type="time" class="input tabular" value="23:15" />
                </div>
                <div class="field">
                  <label for="wb-waketime">Wake Time</label>
                  <input id="wb-waketime" type="time" class="input tabular" value="06:45" />
                </div>
              </div>
              <div class="form-grid cols-2" style="margin-top:10px;">
                <div class="field">
                  <label for="wb-quality">Sleep Quality (1–5)</label>
                  <select id="wb-quality" class="select">
                    <option value="0">Not rated</option>
                    <option value="5">5 — Restful</option>
                    <option value="4" selected>4 — Good</option>
                    <option value="3">3 — Okay</option>
                    <option value="2">2 — Light / restless</option>
                    <option value="1">1 — Poor</option>
                  </select>
                </div>
                <div class="field">
                  <label for="wb-mood">Mood</label>
                  <select id="wb-mood" class="select">
                    ${MOODS.map((m) => `<option value="${m}">${m || 'Optional'}</option>`).join('')}
                  </select>
                </div>
              </div>
            </div>

            <div class="subcard" style="margin-top:12px;">
              <div class="subcard-title">📱 Digital Wellbeing &amp; Activity</div>
              <div class="form-grid cols-3">
                <div class="field">
                  <label>Phone Screen Time (h / m)</label>
                  <div class="hm-group">
                    <input id="wb-phone-h" type="number" min="0" max="24" class="input tabular" placeholder="h" value="0" />
                    <input id="wb-phone-m" type="number" min="0" max="59" class="input tabular" placeholder="m" value="0" />
                  </div>
                  <span class="hint">Leave 0 to auto-sum apps below.</span>
                </div>
                <div class="field">
                  <label for="wb-unlocks">Unlocks</label>
                  <input id="wb-unlocks" type="number" min="0" class="input tabular" placeholder="e.g. 48" value="0" />
                </div>
                <div class="field">
                  <label for="wb-notifs">Notifications</label>
                  <input id="wb-notifs" type="number" min="0" class="input tabular" placeholder="e.g. 80" value="0" />
                </div>
                <div class="field">
                  <label for="wb-steps">Steps</label>
                  <input id="wb-steps" type="number" min="0" class="input tabular" placeholder="e.g. 7500" value="0" />
                </div>
                <div class="field">
                  <label for="wb-active">Active / Exercise (mins)</label>
                  <input id="wb-active" type="number" min="0" class="input tabular" placeholder="e.g. 45" value="0" />
                </div>
                <div class="field">
                  <label for="wb-focus">Focus / Mindful (mins)</label>
                  <input id="wb-focus" type="number" min="0" class="input tabular" placeholder="e.g. 60" value="0" />
                </div>
              </div>
            </div>

            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin:14px 0 8px; flex-wrap:wrap;">
              <strong>Phone Apps Used (from Digital Wellbeing)</strong>
              <div style="display:flex; gap:8px;">
                <button type="button" class="btn btn-sm btn-ghost" id="wb-copy-prev">Copy Latest Day</button>
                <button type="button" class="btn btn-sm" id="wb-add-app">+ Add Phone App</button>
              </div>
            </div>
            <div class="entry-rows" id="wb-app-rows"></div>

            <div class="field" style="margin-top:14px;">
              <label for="wb-notes">Daily Wellbeing Note (optional)</label>
              <textarea id="wb-notes" class="textarea" placeholder="Sleep thoughts, exercise, or screen-time reflections..."></textarea>
            </div>

            <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; margin-top:16px; padding-top:14px; border-top:1px solid var(--border); flex-wrap:wrap;">
              <div class="tabular" id="wb-summary" style="font-size:0.9rem; color:var(--text-muted);"></div>
              <button type="button" class="btn btn-primary" id="wb-submit-manual">
                Save &amp; Auto-Sync Wellbeing
              </button>
            </div>
          </div>

          <div id="dt-wb-panel-file" class="hidden">
            <div class="dropzone" id="wb-dropzone">
              <div class="dropzone-icon">🌙</div>
              <strong>Drop a Wellbeing / Sleep CSV or JSON file here</strong>
              <div class="hint" style="margin-top:4px;">Supports Digital Wellbeing, Health Connect exports, or DayTracker templates</div>
              <input type="file" id="wb-file" accept=".csv,.json,text/csv,application/json" class="hidden" />
            </div>

            <div style="display:flex; gap:8px; margin-top:12px; flex-wrap:wrap; align-items:center;">
              <span class="hint">Download templates:</span>
              <a class="btn btn-sm btn-ghost" href="/sample-data/sample-wellbeing.csv" download>Sample Wellbeing CSV</a>
              <a class="btn btn-sm btn-ghost" href="/sample-data/sample-wellbeing.json" download>Sample Wellbeing JSON</a>
            </div>

            <div id="wb-preview" class="hidden" style="margin-top:16px;"></div>

            <div style="display:flex; justify-content:flex-end; margin-top:16px;">
              <button type="button" class="btn btn-primary" id="wb-submit-file" disabled>
                Upload &amp; Auto-Sync Wellbeing
              </button>
            </div>
          </div>
        </div>

        <!-- ============ LAPTOP USAGE SECTION ============ -->
        <div id="dt-domain-laptop" class="${domain === 'laptop' ? '' : 'hidden'}">
          <div style="margin-bottom:14px;">
            <div class="seg-tabs">
              <button type="button" class="seg-tab active" data-up-tab="manual">Manual Entry</button>
              <button type="button" class="seg-tab" data-up-tab="file">Upload CSV / JSON</button>
            </div>
          </div>

          <div id="dt-up-panel-manual">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:10px; flex-wrap:wrap;">
              <span class="hint">Add every app or website you used on your laptop today.</span>
              <div style="display:flex; gap:8px; flex-wrap:wrap;">
                <button type="button" class="btn btn-sm btn-ghost" id="dt-up-copy-prev">Copy Latest Day</button>
                <button type="button" class="btn btn-sm" id="dt-up-add-row">+ Add App</button>
              </div>
            </div>

            <div class="entry-rows" id="dt-up-rows"></div>

            <div class="field" style="margin-top: 14px;">
              <label for="dt-up-notes">Daily Summary Note (optional)</label>
              <textarea id="dt-up-notes" class="textarea" placeholder="What did you focus on today?"></textarea>
            </div>

            <div style="display:flex; justify-content:space-between; align-items:center; gap:12px; margin-top:16px; padding-top:14px; border-top:1px solid var(--border); flex-wrap:wrap;">
              <div class="tabular" id="dt-up-summary" style="font-size:0.9rem; color:var(--text-muted);"></div>
              <button type="button" class="btn btn-primary" id="dt-up-submit-manual">
                Save &amp; Auto-Sync Laptop
              </button>
            </div>
          </div>

          <div id="dt-up-panel-file" class="hidden">
            <div class="dropzone" id="dt-up-dropzone">
              <div class="dropzone-icon">📄</div>
              <strong>Drop a CSV or JSON file here</strong>
              <div class="hint" style="margin-top:4px;">or click to browse from your laptop</div>
              <input type="file" id="dt-up-file" accept=".csv,.json,text/csv,application/json" class="hidden" />
            </div>

            <div style="display:flex; gap:8px; margin-top:12px; flex-wrap:wrap; align-items:center;">
              <span class="hint">Need a template?</span>
              <a class="btn btn-sm btn-ghost" href="/sample-data/sample-usage.csv" download>Sample CSV</a>
              <a class="btn btn-sm btn-ghost" href="/sample-data/sample-usage.json" download>Sample JSON</a>
            </div>

            <div id="dt-up-preview" class="hidden" style="margin-top:16px;"></div>

            <div style="display:flex; justify-content:flex-end; margin-top:16px;">
              <button type="button" class="btn btn-primary" id="dt-up-submit-file" disabled>
                Upload &amp; Auto-Sync Laptop
              </button>
            </div>
          </div>
        </div>

        <div id="dt-up-feedback"></div>
      </div>
    `;

    const elDate = container.querySelector('#dt-up-date');
    const elMode = container.querySelector('#dt-up-mode');
    const elFeedback = container.querySelector('#dt-up-feedback');
    const elDomainWb = container.querySelector('#dt-domain-wellbeing');
    const elDomainLaptop = container.querySelector('#dt-domain-laptop');

    function showFeedback(type, html) {
      elFeedback.innerHTML = `<div class="alert alert-${type}">${html}</div>`;
    }

    container.querySelectorAll('[data-domain]').forEach((btn) => {
      btn.addEventListener('click', () => {
        domain = btn.dataset.domain;
        container.querySelectorAll('[data-domain]').forEach((b) => b.classList.toggle('active', b === btn));
        elDomainWb.classList.toggle('hidden', domain !== 'wellbeing');
        elDomainLaptop.classList.toggle('hidden', domain !== 'laptop');
        elFeedback.innerHTML = '';
      });
    });

    // ---- WELLBEING LOGIC ----
    const wbAppRowsEl = container.querySelector('#wb-app-rows');
    const wbSummaryEl = container.querySelector('#wb-summary');
    const wbPanelManual = container.querySelector('#dt-wb-panel-manual');
    const wbPanelFile = container.querySelector('#dt-wb-panel-file');
    const wbDropzone = container.querySelector('#wb-dropzone');
    const wbFile = container.querySelector('#wb-file');
    const wbPreview = container.querySelector('#wb-preview');
    const wbBtnSubmitFile = container.querySelector('#wb-submit-file');
    const wbBtnNative = container.querySelector('#dt-wb-native-capture');

    if (window.DayTrackerSync) {
      window.DayTrackerSync.getNativeStatus().then((st) => {
        if (st.available) {
          wbBtnNative.classList.remove('hidden');
          wbBtnNative.addEventListener('click', async () => {
            const status = await window.DayTrackerSync.getNativeStatus();
            if (!status.usagePermission) {
              await window.DayTrackerSync.requestNativePermission();
              showFeedback('info', 'Grant <strong>Usage Access</strong> permission in Android Settings, then tap Auto-Read again.');
              return;
            }
            const res = await window.DayTrackerSync.captureNativeWellbeing();
            if (res.captured) {
              showFeedback('success', `Captured today's Android Digital Wellbeing data (${formatDuration(res.payload.phoneMinutes)}) and queued for auto-sync!`);
              onSuccess({ type: 'wellbeing', date: res.payload.date });
            } else {
              showFeedback('error', `Could not read phone usage: ${escapeHtml(res.reason || 'unknown')}`);
            }
          });
        }
      });
    }

    container.querySelectorAll('[data-wb-tab]').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        wbTab = tabBtn.dataset.wbTab;
        container.querySelectorAll('[data-wb-tab]').forEach((b) => b.classList.toggle('active', b === tabBtn));
        wbPanelManual.classList.toggle('hidden', wbTab !== 'manual');
        wbPanelFile.classList.toggle('hidden', wbTab !== 'file');
        elFeedback.innerHTML = '';
      });
    });

    function updateWbSummary() {
      const sleepM = (Number(container.querySelector('#wb-sleep-h').value) || 0) * 60 + (Number(container.querySelector('#wb-sleep-m').value) || 0);
      const manualPhoneM = (Number(container.querySelector('#wb-phone-h').value) || 0) * 60 + (Number(container.querySelector('#wb-phone-m').value) || 0);
      const appsSum = wbAppRows.reduce((s, r) => s + (r.appName.trim() ? (Number(r.hours) || 0) * 60 + (Number(r.mins) || 0) : 0), 0);
      const phoneM = manualPhoneM > 0 ? manualPhoneM : appsSum;
      wbSummaryEl.innerHTML = `Sleep: <strong style="color:var(--accent-2);">${formatDuration(sleepM)}</strong> &middot; Phone: <strong style="color:var(--text);">${formatDuration(phoneM)}</strong>`;
    }

    function renderWbAppRows() {
      wbAppRowsEl.innerHTML = wbAppRows
        .map(
          (r, idx) => `
          <div class="entry-row wb-row" data-wb-idx="${idx}">
            <div class="field col-span-2">
              <label>Phone App</label>
              <input class="input" data-wb-field="appName" placeholder="e.g. WhatsApp, Instagram" value="${escapeHtml(r.appName)}" />
            </div>
            <div class="field">
              <label>Category</label>
              <select class="select" data-wb-field="category">
                ${CATEGORIES.map((c) => `<option value="${c}" ${r.category === c ? 'selected' : ''}>${c}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label>Duration (h / m)</label>
              <div class="hm-group">
                <input class="input tabular" type="number" min="0" max="24" data-wb-field="hours" value="${r.hours}" />
                <input class="input tabular" type="number" min="0" max="59" data-wb-field="mins" value="${r.mins}" />
              </div>
            </div>
            <div class="field">
              <label>Opens</label>
              <input class="input tabular" type="number" min="0" data-wb-field="opens" placeholder="0" value="${r.opens}" />
            </div>
            <button type="button" class="btn btn-icon btn-danger" data-wb-remove="${idx}" aria-label="Remove phone app">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>
            </button>
          </div>
        `
        )
        .join('');

      wbAppRowsEl.querySelectorAll('[data-wb-field]').forEach((input) => {
        const handler = () => {
          const idx = Number(input.closest('[data-wb-idx]').dataset.wbIdx);
          const f = input.dataset.wbField;
          wbAppRows[idx][f] = ['hours', 'mins', 'opens'].includes(f)
            ? (input.value === '' ? '' : Number(input.value))
            : input.value;
          updateWbSummary();
        };
        input.addEventListener('input', handler);
        input.addEventListener('change', handler);
      });

      wbAppRowsEl.querySelectorAll('[data-wb-remove]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.wbRemove);
          if (wbAppRows.length === 1) {
            wbAppRows[0] = { appName: '', category: 'Other', hours: 0, mins: 0, opens: 0 };
          } else {
            wbAppRows.splice(idx, 1);
          }
          renderWbAppRows();
        });
      });

      updateWbSummary();
    }

    ['#wb-sleep-h', '#wb-sleep-m', '#wb-phone-h', '#wb-phone-m'].forEach((sel) => {
      container.querySelector(sel).addEventListener('input', updateWbSummary);
    });

    container.querySelector('#wb-add-app').addEventListener('click', () => {
      wbAppRows.push({ appName: '', category: 'Media', hours: 0, mins: 20, opens: 5 });
      renderWbAppRows();
    });

    container.querySelector('#wb-copy-prev').addEventListener('click', async () => {
      try {
        const res = await fetch(`${getApiBase()}/api/wellbeing?limit=1`);
        const data = await res.json();
        if (!res.ok || !data.logs || !data.logs.length) {
          showFeedback('info', 'No previous wellbeing day found on the server yet.');
          return;
        }
        const latest = data.logs[0];
        container.querySelector('#wb-sleep-h').value = Math.floor(latest.sleepMinutes / 60);
        container.querySelector('#wb-sleep-m').value = latest.sleepMinutes % 60;
        if (latest.bedtime) container.querySelector('#wb-bedtime').value = latest.bedtime;
        if (latest.wakeTime) container.querySelector('#wb-waketime').value = latest.wakeTime;
        container.querySelector('#wb-quality').value = String(latest.sleepQuality || 0);
        container.querySelector('#wb-unlocks').value = latest.unlocks || 0;
        container.querySelector('#wb-notifs').value = latest.notifications || 0;
        container.querySelector('#wb-steps').value = latest.steps || 0;
        container.querySelector('#wb-active').value = latest.activeMinutes || 0;
        container.querySelector('#wb-focus').value = latest.focusMinutes || 0;
        container.querySelector('#wb-mood').value = latest.mood || '';
        container.querySelector('#wb-notes').value = latest.notes || '';
        if (latest.phoneApps && latest.phoneApps.length) {
          wbAppRows = latest.phoneApps.map((a) => ({
            appName: a.appName,
            category: a.category,
            hours: Math.floor(a.minutes / 60),
            mins: a.minutes % 60,
            opens: a.opens || 0,
          }));
        }
        renderWbAppRows();
        showFeedback('info', `Loaded wellbeing template from <strong>${latest.date}</strong>.`);
      } catch {
        showFeedback('error', 'Could not reach server to load latest wellbeing day.');
      }
    });

    container.querySelector('#wb-submit-manual').addEventListener('click', async () => {
      elFeedback.innerHTML = '';
      const date = elDate.value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        showFeedback('error', 'Please pick a valid date.');
        return;
      }

      const phoneApps = wbAppRows
        .map((r) => ({
          appName: r.appName.trim(),
          category: r.category,
          minutes: Math.round((Number(r.hours) || 0) * 60 + (Number(r.mins) || 0)),
          opens: Math.max(0, Math.round(Number(r.opens) || 0)),
        }))
        .filter((a) => a.appName && a.minutes > 0);

      const sleepMinutes =
        (Number(container.querySelector('#wb-sleep-h').value) || 0) * 60 +
        (Number(container.querySelector('#wb-sleep-m').value) || 0);
      const manualPhone =
        (Number(container.querySelector('#wb-phone-h').value) || 0) * 60 +
        (Number(container.querySelector('#wb-phone-m').value) || 0);
      const phoneMinutes = manualPhone > 0 ? manualPhone : phoneApps.reduce((s, a) => s + a.minutes, 0);

      const payload = {
        date,
        mode: elMode.value,
        source: 'wellbeing',
        sleepMinutes,
        bedtime: container.querySelector('#wb-bedtime').value || '',
        wakeTime: container.querySelector('#wb-waketime').value || '',
        sleepQuality: Number(container.querySelector('#wb-quality').value) || 0,
        phoneMinutes,
        unlocks: Number(container.querySelector('#wb-unlocks').value) || 0,
        notifications: Number(container.querySelector('#wb-notifs').value) || 0,
        steps: Number(container.querySelector('#wb-steps').value) || 0,
        activeMinutes: Number(container.querySelector('#wb-active').value) || 0,
        focusMinutes: Number(container.querySelector('#wb-focus').value) || 0,
        mood: container.querySelector('#wb-mood').value || '',
        notes: container.querySelector('#wb-notes').value.trim(),
        phoneApps,
      };

      const btn = container.querySelector('#wb-submit-manual');
      btn.disabled = true;
      btn.textContent = 'Saving...';
      try {
        if (window.DayTrackerSync) {
          const result = await window.DayTrackerSync.enqueueWellbeing(payload);
          if (result.ok && result.synced) {
            const liveCount = result.data?.connectedClients || 0;
            showFeedback(
              'success',
              `Synced wellbeing for <strong>${date}</strong> (Sleep ${formatDuration(sleepMinutes)}, Phone ${formatDuration(phoneMinutes)}).${liveCount > 1 ? ` ${liveCount} live devices updated!` : ''}`
            );
            onSuccess({ type: 'wellbeing', date });
          } else {
            showFeedback(
              'info',
              `Saved <strong>${date}</strong> to your offline Auto-Sync queue! It will upload automatically once the server and webpage are online.`
            );
          }
        } else {
          const res = await fetch(`${getApiBase()}/api/wellbeing`, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify(payload),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Upload failed.');
          showFeedback('success', `Synced wellbeing for <strong>${date}</strong>!`);
          onSuccess({ type: 'wellbeing', date });
        }
      } catch (err) {
        showFeedback('error', escapeHtml(err.message || 'Failed to save wellbeing data.'));
      } finally {
        btn.disabled = false;
        btn.textContent = 'Save & Auto-Sync Wellbeing';
      }
    });

    function handleWbFile(file) {
      if (!file) return;
      elFeedback.innerHTML = '';
      const reader = new FileReader();
      reader.onload = () => {
        try {
          parsedWb = parseWellbeingFile(file.name, String(reader.result || ''), elDate.value || todayStr());
          wbPreview.classList.remove('hidden');
          wbPreview.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; flex-wrap:wrap; gap:8px;">
              <strong>Preview: ${escapeHtml(file.name)}</strong>
              <span class="badge">${parsedWb.days.length} day(s)</span>
            </div>
            <div class="table-wrap">
              <table>
                <thead><tr><th>Date</th><th>Sleep</th><th>Phone</th><th>Unlocks</th><th>Steps</th><th>Apps</th></tr></thead>
                <tbody>
                  ${parsedWb.days
                    .slice(0, 20)
                    .map(
                      (d) => `
                    <tr>
                      <td class="tabular">${escapeHtml(d.date)}</td>
                      <td class="tabular">${formatDuration(d.sleepMinutes)}</td>
                      <td class="tabular">${formatDuration(d.phoneMinutes)}</td>
                      <td class="tabular">${d.unlocks || 0}</td>
                      <td class="tabular">${d.steps || 0}</td>
                      <td class="tabular">${d.phoneApps.length}</td>
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          `;
          wbBtnSubmitFile.disabled = false;
        } catch (err) {
          parsedWb = null;
          wbPreview.classList.add('hidden');
          wbBtnSubmitFile.disabled = true;
          showFeedback('error', escapeHtml(err.message || 'Could not parse wellbeing file.'));
        }
      };
      reader.readAsText(file);
    }

    wbDropzone.addEventListener('click', () => wbFile.click());
    wbFile.addEventListener('change', () => handleWbFile(wbFile.files[0]));
    wbDropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      wbDropzone.classList.add('dragover');
    });
    wbDropzone.addEventListener('dragleave', () => wbDropzone.classList.remove('dragover'));
    wbDropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      wbDropzone.classList.remove('dragover');
      handleWbFile(e.dataTransfer.files[0]);
    });

    wbBtnSubmitFile.addEventListener('click', async () => {
      if (!parsedWb || !parsedWb.days.length) return;
      wbBtnSubmitFile.disabled = true;
      wbBtnSubmitFile.textContent = 'Syncing...';
      try {
        const res = await fetch(`${getApiBase()}/api/wellbeing/bulk`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({
            mode: elMode.value,
            source: parsedWb.source,
            days: parsedWb.days,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Upload failed.');
        showFeedback('success', `Uploaded <strong>${data.count} wellbeing day(s)</strong>! All online devices updated live.`);
        onSuccess({ type: 'wellbeing', date: data.logs[0]?.date });
      } catch (err) {
        showFeedback('error', escapeHtml(err.message || 'Upload failed.'));
      } finally {
        wbBtnSubmitFile.disabled = false;
        wbBtnSubmitFile.textContent = 'Upload & Auto-Sync Wellbeing';
      }
    });

    // ---- LAPTOP LOGIC ----
    const elRows = container.querySelector('#dt-up-rows');
    const elNotes = container.querySelector('#dt-up-notes');
    const elSummary = container.querySelector('#dt-up-summary');
    const elPanelManual = container.querySelector('#dt-up-panel-manual');
    const elPanelFile = container.querySelector('#dt-up-panel-file');
    const elDropzone = container.querySelector('#dt-up-dropzone');
    const elFile = container.querySelector('#dt-up-file');
    const elPreview = container.querySelector('#dt-up-preview');
    const btnSubmitManual = container.querySelector('#dt-up-submit-manual');
    const btnSubmitFile = container.querySelector('#dt-up-submit-file');

    function updateSummary() {
      let total = 0;
      let prod = 0;
      for (const r of laptopRows) {
        if (!r.appName.trim()) continue;
        const m = Math.max(0, (Number(r.hours) || 0) * 60 + (Number(r.mins) || 0));
        total += m;
        if (PRODUCTIVE.has(r.category)) prod += m;
      }
      const pct = total > 0 ? Math.round((prod / total) * 100) : 0;
      elSummary.innerHTML = `Total: <strong style="color:var(--text);">${formatDuration(total)}</strong> &middot; Productive: <strong style="color:var(--success);">${pct}%</strong>`;
    }

    function renderLaptopRows() {
      elRows.innerHTML = laptopRows
        .map(
          (r, idx) => `
          <div class="entry-row" data-row-idx="${idx}">
            <div class="field col-span-2">
              <label>App / Website</label>
              <input class="input" data-field="appName" placeholder="e.g. VS Code, Chrome" value="${escapeHtml(r.appName)}" />
            </div>
            <div class="field">
              <label>Category</label>
              <select class="select" data-field="category">
                ${CATEGORIES.map((c) => `<option value="${c}" ${r.category === c ? 'selected' : ''}>${c}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label>Duration (h / m)</label>
              <div class="hm-group">
                <input class="input tabular" type="number" min="0" max="24" data-field="hours" value="${r.hours}" />
                <input class="input tabular" type="number" min="0" max="59" data-field="mins" value="${r.mins}" />
              </div>
            </div>
            <div class="field col-span-2">
              <label>Note (optional)</label>
              <input class="input" data-field="note" placeholder="Task or site" value="${escapeHtml(r.note)}" />
            </div>
            <button type="button" class="btn btn-icon btn-danger" data-remove="${idx}" aria-label="Remove row">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>
            </button>
          </div>
        `
        )
        .join('');

      elRows.querySelectorAll('[data-field]').forEach((input) => {
        const handler = () => {
          const idx = Number(input.closest('[data-row-idx]').dataset.rowIdx);
          const f = input.dataset.field;
          laptopRows[idx][f] = f === 'hours' || f === 'mins' ? (input.value === '' ? '' : Number(input.value)) : input.value;
          updateSummary();
        };
        input.addEventListener('input', handler);
        input.addEventListener('change', handler);
      });

      elRows.querySelectorAll('[data-remove]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.remove);
          if (laptopRows.length === 1) {
            laptopRows[0] = { appName: '', category: 'Other', hours: 0, mins: 0, note: '' };
          } else {
            laptopRows.splice(idx, 1);
          }
          renderLaptopRows();
        });
      });

      updateSummary();
    }

    container.querySelectorAll('[data-up-tab]').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        laptopTab = tabBtn.dataset.upTab;
        container.querySelectorAll('[data-up-tab]').forEach((b) => b.classList.toggle('active', b === tabBtn));
        elPanelManual.classList.toggle('hidden', laptopTab !== 'manual');
        elPanelFile.classList.toggle('hidden', laptopTab !== 'file');
        elFeedback.innerHTML = '';
      });
    });

    container.querySelector('#dt-up-add-row').addEventListener('click', () => {
      laptopRows.push({ appName: '', category: 'Work', hours: 0, mins: 30, note: '' });
      renderLaptopRows();
    });

    container.querySelector('#dt-up-copy-prev').addEventListener('click', async () => {
      try {
        const res = await fetch(`${getApiBase()}/api/usage?limit=1`);
        const data = await res.json();
        if (!res.ok || !data.logs || !data.logs.length) {
          showFeedback('info', 'No previous laptop day found yet.');
          return;
        }
        const latest = data.logs[0];
        laptopRows = latest.entries.map((e) => ({
          appName: e.appName,
          category: e.category,
          hours: Math.floor(e.minutes / 60),
          mins: e.minutes % 60,
          note: e.note || '',
        }));
        elNotes.value = latest.notes || '';
        renderLaptopRows();
        showFeedback('info', `Loaded laptop apps from <strong>${latest.date}</strong>.`);
      } catch {
        showFeedback('error', 'Could not reach server.');
      }
    });

    btnSubmitManual.addEventListener('click', async () => {
      elFeedback.innerHTML = '';
      const date = elDate.value;
      const entries = laptopRows
        .map((r) => ({
          appName: r.appName.trim(),
          category: r.category,
          minutes: Math.round((Number(r.hours) || 0) * 60 + (Number(r.mins) || 0)),
          note: (r.note || '').trim(),
        }))
        .filter((e) => e.appName && e.minutes > 0);
      if (!entries.length) {
        showFeedback('error', 'Add at least one laptop app with positive minutes.');
        return;
      }
      const payload = { date, mode: elMode.value, notes: elNotes.value.trim(), source: 'manual', entries };
      btnSubmitManual.disabled = true;
      btnSubmitManual.textContent = 'Saving...';
      try {
        if (window.DayTrackerSync) {
          const result = await window.DayTrackerSync.enqueueLaptop(payload);
          if (result.ok && result.synced) {
            showFeedback('success', `Synced laptop usage for <strong>${date}</strong>! Online phone app updated live.`);
            onSuccess({ type: 'laptop', date });
          } else {
            showFeedback('info', `Saved <strong>${date}</strong> offline. Auto-Sync will upload it once online!`);
          }
        } else {
          const res = await fetch(`${getApiBase()}/api/usage`, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify(payload),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Sync failed.');
          showFeedback('success', `Synced laptop usage for <strong>${date}</strong>!`);
          onSuccess({ type: 'laptop', date });
        }
      } catch (err) {
        showFeedback('error', escapeHtml(err.message || 'Failed to sync.'));
      } finally {
        btnSubmitManual.disabled = false;
        btnSubmitManual.textContent = 'Save & Auto-Sync Laptop';
      }
    });

    function handleLaptopFile(file) {
      if (!file) return;
      elFeedback.innerHTML = '';
      const reader = new FileReader();
      reader.onload = () => {
        try {
          parsedLaptop = parseUploadedFile(file.name, String(reader.result || ''), elDate.value || todayStr());
          const flat = [];
          for (const d of parsedLaptop.days) for (const e of d.entries) flat.push({ date: d.date, ...e });
          elPreview.classList.remove('hidden');
          elPreview.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
              <strong>Preview: ${escapeHtml(file.name)}</strong>
              <span class="badge">${parsedLaptop.days.length} day(s) &middot; ${flat.length} rows</span>
            </div>
            <div class="table-wrap">
              <table>
                <thead><tr><th>Date</th><th>App</th><th>Category</th><th>Duration</th></tr></thead>
                <tbody>
                  ${flat
                    .slice(0, 25)
                    .map(
                      (r) => `<tr><td class="tabular">${escapeHtml(r.date)}</td><td><strong>${escapeHtml(r.appName)}</strong></td><td><span class="badge">${escapeHtml(r.category)}</span></td><td class="tabular">${formatDuration(r.minutes)}</td></tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          `;
          btnSubmitFile.disabled = false;
        } catch (err) {
          parsedLaptop = null;
          elPreview.classList.add('hidden');
          btnSubmitFile.disabled = true;
          showFeedback('error', escapeHtml(err.message || 'Could not parse file.'));
        }
      };
      reader.readAsText(file);
    }

    elDropzone.addEventListener('click', () => elFile.click());
    elFile.addEventListener('change', () => handleLaptopFile(elFile.files[0]));
    elDropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      elDropzone.classList.add('dragover');
    });
    elDropzone.addEventListener('dragleave', () => elDropzone.classList.remove('dragover'));
    elDropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      elDropzone.classList.remove('dragover');
      handleLaptopFile(e.dataTransfer.files[0]);
    });

    btnSubmitFile.addEventListener('click', async () => {
      if (!parsedLaptop || !parsedLaptop.days.length) return;
      btnSubmitFile.disabled = true;
      btnSubmitFile.textContent = 'Uploading...';
      try {
        const res = await fetch(`${getApiBase()}/api/usage/bulk`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ mode: elMode.value, source: parsedLaptop.source, days: parsedLaptop.days }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Upload failed.');
        showFeedback('success', `Uploaded <strong>${data.count} day(s)</strong>!`);
        onSuccess({ type: 'laptop', date: data.logs[0]?.date });
      } catch (err) {
        showFeedback('error', escapeHtml(err.message || 'Upload failed.'));
      } finally {
        btnSubmitFile.disabled = false;
        btnSubmitFile.textContent = 'Upload & Auto-Sync Laptop';
      }
    });

    renderWbAppRows();
    renderLaptopRows();
  }

  window.DayTrackerUpload = { mount, parseUploadedFile, parseWellbeingFile, formatDuration };
})();
