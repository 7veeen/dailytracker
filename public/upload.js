(function () {
  'use strict';

  const CATEGORIES = ['Work', 'Study', 'Browser', 'Communication', 'Media', 'Gaming', 'Other'];
  const PRODUCTIVE = new Set(['Work', 'Study']);

  function getApiBase() {
    const custom = (localStorage.getItem('dt_server_url') || '').trim().replace(/\/+$/, '');
    if (custom) return custom;
    if (window.location.protocol === 'capacitor:' || window.location.hostname === 'localhost' && window.Capacitor?.isNativePlatform?.()) {
      return '';
    }
    return '';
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
    if (/(study|learn|course|read|notes|research|edu)/.test(c)) return 'Study';
    if (/(browser|web|chrome|edge|firefox|brave|safari)/.test(c)) return 'Browser';
    if (/(chat|slack|teams|discord|mail|email|zoom|meet|whatsapp|comm)/.test(c)) return 'Communication';
    if (/(video|music|youtube|netflix|spotify|stream|social|media|reddit|twitter)/.test(c)) return 'Media';
    if (/(game|gaming|steam|epic|valorant|minecraft)/.test(c)) return 'Gaming';
    return 'Other';
  }

  // RFC-4180 aware CSV parser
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
    // Handle "2h 30m" style
    const hm = s.match(/^(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+)\s*m)?$/);
    if (hm && (hm[1] || hm[2])) {
      return Math.round((parseFloat(hm[1] || '0') * 60) + parseInt(hm[2] || '0', 10));
    }
    // Handle "HH:MM"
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
      // Format A: { days: [{ date, notes, entries: [...] }] }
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
      // Format B: { date, notes, entries: [...] }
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
      // Format C: Array of entry rows [{ date?, appName, category, minutes, note }]
      if (Array.isArray(parsed)) {
        if (parsed.length > 0 && Array.isArray(parsed[0].entries)) {
          return {
            source: 'json',
            days: parsed
              .map((d) => ({
                date: /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : fallbackDate,
                notes: d.notes || '',
                source: 'json',
                entries: d.entries
                  .map((e) => ({
                    appName: String(e.appName ?? e.app_name ?? e.app ?? e.name ?? '').trim(),
                    category: normalizeCategory(e.category),
                    minutes: parseMinutesValue(e.minutes ?? e.duration),
                    note: e.note ? String(e.note).trim() : '',
                  }))
                  .filter((e) => e.appName && e.minutes > 0),
              }))
              .filter((d) => d.entries.length > 0),
          };
        }
        const byDate = new Map();
        for (const item of parsed) {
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

    // CSV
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
    if (days.length === 0) {
      throw new Error('No valid usage rows found in CSV.');
    }
    return { source: 'csv', days };
  }

  function mount(container, options = {}) {
    const onSuccess = typeof options.onSuccess === 'function' ? options.onSuccess : () => {};
    let modeTab = 'manual'; // 'manual' | 'file'
    let parsedUpload = null;
    let rows = [
      { appName: 'VS Code', category: 'Work', hours: 2, mins: 30, note: '' },
      { appName: 'Chrome', category: 'Browser', hours: 1, mins: 15, note: '' },
    ];

    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Share Daily Laptop Usage</h2>
            <div class="card-subtitle">Submit once a day — your phone app updates immediately.</div>
          </div>
          <div class="seg-tabs" role="tablist">
            <button type="button" class="seg-tab active" data-up-tab="manual">Manual Entry</button>
            <button type="button" class="seg-tab" data-up-tab="file">Upload CSV / JSON</button>
          </div>
        </div>

        <div class="form-grid cols-2" style="margin-bottom: 14px;">
          <div class="field">
            <label for="dt-up-date">Usage Date</label>
            <input id="dt-up-date" type="date" class="input" value="${todayStr()}" />
          </div>
          <div class="field">
            <label for="dt-up-mode">If this date already has data</label>
            <select id="dt-up-mode" class="select">
              <option value="replace">Replace existing day</option>
              <option value="merge">Merge / add to existing day</option>
            </select>
          </div>
        </div>

        <!-- MANUAL PANEL -->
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
            <div class="tabular" id="dt-up-summary" style="font-size:0.9rem; color:var(--text-muted);">
              Total: <strong style="color:var(--text);">0m</strong>
            </div>
            <button type="button" class="btn btn-primary" id="dt-up-submit-manual">
              Sync to Server &amp; Phone
            </button>
          </div>
        </div>

        <!-- FILE PANEL -->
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
              Upload &amp; Sync to Phone
            </button>
          </div>
        </div>

        <div id="dt-up-feedback"></div>
      </div>
    `;

    const elDate = container.querySelector('#dt-up-date');
    const elMode = container.querySelector('#dt-up-mode');
    const elRows = container.querySelector('#dt-up-rows');
    const elNotes = container.querySelector('#dt-up-notes');
    const elSummary = container.querySelector('#dt-up-summary');
    const elFeedback = container.querySelector('#dt-up-feedback');
    const elPanelManual = container.querySelector('#dt-up-panel-manual');
    const elPanelFile = container.querySelector('#dt-up-panel-file');
    const elDropzone = container.querySelector('#dt-up-dropzone');
    const elFile = container.querySelector('#dt-up-file');
    const elPreview = container.querySelector('#dt-up-preview');
    const btnSubmitManual = container.querySelector('#dt-up-submit-manual');
    const btnSubmitFile = container.querySelector('#dt-up-submit-file');
    const btnAddRow = container.querySelector('#dt-up-add-row');
    const btnCopyPrev = container.querySelector('#dt-up-copy-prev');

    function showFeedback(type, html) {
      elFeedback.innerHTML = `<div class="alert alert-${type}">${html}</div>`;
    }

    function updateSummary() {
      let total = 0;
      let prod = 0;
      for (const r of rows) {
        if (!r.appName.trim()) continue;
        const m = Math.max(0, (Number(r.hours) || 0) * 60 + (Number(r.mins) || 0));
        total += m;
        if (PRODUCTIVE.has(r.category)) prod += m;
      }
      const pct = total > 0 ? Math.round((prod / total) * 100) : 0;
      elSummary.innerHTML = `Total: <strong style="color:var(--text);">${formatDuration(total)}</strong> &middot; Productive: <strong style="color:var(--success);">${pct}%</strong>`;
    }

    function renderRows() {
      elRows.innerHTML = rows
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
                ${CATEGORIES.map(
                  (c) => `<option value="${c}" ${r.category === c ? 'selected' : ''}>${c}</option>`
                ).join('')}
              </select>
            </div>
            <div class="field">
              <label>Duration (h / m)</label>
              <div class="hm-group">
                <input class="input tabular" type="number" min="0" max="24" data-field="hours" placeholder="h" value="${r.hours}" />
                <input class="input tabular" type="number" min="0" max="59" data-field="mins" placeholder="m" value="${r.mins}" />
              </div>
            </div>
            <div class="field col-span-2">
              <label>Note (optional)</label>
              <input class="input" data-field="note" placeholder="Task or site" value="${escapeHtml(r.note)}" />
            </div>
            <button type="button" class="btn btn-icon btn-danger" data-remove="${idx}" title="Remove row" aria-label="Remove row">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>
            </button>
          </div>
        `
        )
        .join('');

      elRows.querySelectorAll('[data-field]').forEach((input) => {
        const handler = () => {
          const idx = Number(input.closest('[data-row-idx]').dataset.rowIdx);
          const field = input.dataset.field;
          if (field === 'hours' || field === 'mins') {
            rows[idx][field] = input.value === '' ? '' : Number(input.value);
          } else {
            rows[idx][field] = input.value;
          }
          updateSummary();
        };
        input.addEventListener('input', handler);
        input.addEventListener('change', handler);
      });

      elRows.querySelectorAll('[data-remove]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.remove);
          if (rows.length === 1) {
            rows[0] = { appName: '', category: 'Other', hours: 0, mins: 0, note: '' };
          } else {
            rows.splice(idx, 1);
          }
          renderRows();
        });
      });

      updateSummary();
    }

    container.querySelectorAll('[data-up-tab]').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        modeTab = tabBtn.dataset.upTab;
        container.querySelectorAll('[data-up-tab]').forEach((b) => b.classList.toggle('active', b === tabBtn));
        elPanelManual.classList.toggle('hidden', modeTab !== 'manual');
        elPanelFile.classList.toggle('hidden', modeTab !== 'file');
        elFeedback.innerHTML = '';
      });
    });

    btnAddRow.addEventListener('click', () => {
      rows.push({ appName: '', category: 'Work', hours: 0, mins: 30, note: '' });
      renderRows();
      const inputs = elRows.querySelectorAll('[data-field="appName"]');
      if (inputs.length) inputs[inputs.length - 1].focus();
    });

    btnCopyPrev.addEventListener('click', async () => {
      try {
        const res = await fetch(`${getApiBase()}/api/usage?limit=1`);
        const data = await res.json();
        if (!res.ok || !data.logs || data.logs.length === 0) {
          showFeedback('info', 'No previous day found on the server yet.');
          return;
        }
        const latest = data.logs[0];
        rows = latest.entries.map((e) => ({
          appName: e.appName,
          category: e.category,
          hours: Math.floor(e.minutes / 60),
          mins: e.minutes % 60,
          note: e.note || '',
        }));
        elNotes.value = latest.notes || '';
        renderRows();
        showFeedback('info', `Loaded apps from <strong>${latest.date}</strong>. Adjust durations and hit Sync.`);
      } catch {
        showFeedback('error', 'Could not reach the server to load the latest day.');
      }
    });

    btnSubmitManual.addEventListener('click', async () => {
      elFeedback.innerHTML = '';
      const date = elDate.value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        showFeedback('error', 'Please pick a valid date.');
        return;
      }

      const entries = rows
        .map((r) => ({
          appName: r.appName.trim(),
          category: r.category,
          minutes: Math.round((Number(r.hours) || 0) * 60 + (Number(r.mins) || 0)),
          note: (r.note || '').trim(),
        }))
        .filter((e) => e.appName && e.minutes > 0);

      if (entries.length === 0) {
        showFeedback('error', 'Add at least one app with a duration greater than 0 minutes.');
        return;
      }

      btnSubmitManual.disabled = true;
      btnSubmitManual.textContent = 'Syncing...';
      try {
        const res = await fetch(`${getApiBase()}/api/usage`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({
            date,
            mode: elMode.value,
            notes: elNotes.value.trim(),
            source: 'manual',
            entries,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || `Server error (${res.status})`);
        }
        const liveMsg =
          data.notifiedClients > 0
            ? ` ${data.notifiedClients} live phone view${data.notifiedClients > 1 ? 's' : ''} updated instantly!`
            : ' Ready for your phone app to view.';
        showFeedback(
          'success',
          `Synced <strong>${data.log.date}</strong> (${formatDuration(data.log.totalMinutes)}, ${data.log.productivityPct}% productive).${liveMsg}`
        );
        onSuccess(data.log);
      } catch (err) {
        showFeedback('error', escapeHtml(err.message || 'Failed to sync usage.'));
      } finally {
        btnSubmitManual.disabled = false;
        btnSubmitManual.textContent = 'Sync to Server & Phone';
      }
    });

    function handleFile(file) {
      if (!file) return;
      elFeedback.innerHTML = '';
      const reader = new FileReader();
      reader.onload = () => {
        try {
          parsedUpload = parseUploadedFile(file.name, String(reader.result || ''), elDate.value || todayStr());
          const totalDays = parsedUpload.days.length;
          const totalEntries = parsedUpload.days.reduce((s, d) => s + d.entries.length, 0);
          const totalMins = parsedUpload.days.reduce(
            (s, d) => s + d.entries.reduce((ss, e) => ss + e.minutes, 0),
            0
          );
          const flatRows = [];
          for (const d of parsedUpload.days) {
            for (const e of d.entries) {
              flatRows.push({ date: d.date, ...e });
            }
          }
          elPreview.classList.remove('hidden');
          elPreview.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; flex-wrap:wrap; gap:8px;">
              <strong>Preview: ${escapeHtml(file.name)}</strong>
              <span class="badge">${totalDays} day(s) &middot; ${totalEntries} entries &middot; ${formatDuration(totalMins)}</span>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr><th>Date</th><th>App</th><th>Category</th><th>Duration</th></tr>
                </thead>
                <tbody>
                  ${flatRows
                    .slice(0, 30)
                    .map(
                      (r) => `
                    <tr>
                      <td class="tabular">${escapeHtml(r.date)}</td>
                      <td><strong>${escapeHtml(r.appName)}</strong></td>
                      <td><span class="badge">${escapeHtml(r.category)}</span></td>
                      <td class="tabular">${formatDuration(r.minutes)}</td>
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
            ${flatRows.length > 30 ? `<div class="hint" style="margin-top:6px;">Showing first 30 of ${flatRows.length} rows.</div>` : ''}
          `;
          btnSubmitFile.disabled = false;
        } catch (err) {
          parsedUpload = null;
          elPreview.classList.add('hidden');
          btnSubmitFile.disabled = true;
          showFeedback('error', escapeHtml(err.message || 'Could not parse file.'));
        }
      };
      reader.readAsText(file);
    }

    elDropzone.addEventListener('click', () => elFile.click());
    elFile.addEventListener('change', () => handleFile(elFile.files[0]));
    elDropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      elDropzone.classList.add('dragover');
    });
    elDropzone.addEventListener('dragleave', () => elDropzone.classList.remove('dragover'));
    elDropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      elDropzone.classList.remove('dragover');
      handleFile(e.dataTransfer.files[0]);
    });

    btnSubmitFile.addEventListener('click', async () => {
      if (!parsedUpload || !parsedUpload.days.length) return;
      elFeedback.innerHTML = '';
      btnSubmitFile.disabled = true;
      btnSubmitFile.textContent = 'Uploading...';
      try {
        const res = await fetch(`${getApiBase()}/api/usage/bulk`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({
            mode: elMode.value,
            source: parsedUpload.source,
            days: parsedUpload.days,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `Server error (${res.status})`);
        showFeedback(
          'success',
          `Uploaded <strong>${data.count} day(s)</strong> successfully!${
            data.notifiedClients > 0 ? ` ${data.notifiedClients} live phone view(s) updated!` : ''
          }`
        );
        onSuccess(data.logs[0]);
      } catch (err) {
        showFeedback('error', escapeHtml(err.message || 'Upload failed.'));
      } finally {
        btnSubmitFile.disabled = false;
        btnSubmitFile.textContent = 'Upload & Sync to Phone';
      }
    });

    renderRows();
  }

  window.DayTrackerUpload = { mount, parseUploadedFile, formatDuration };
})();
