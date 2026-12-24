(function () {
  'use strict';

  const CAT_COLORS = {
    Work: '#818cf8',
    Study: '#34d399',
    Browser: '#38bdf8',
    Communication: '#f472b6',
    Media: '#fbbf24',
    Gaming: '#fb7185',
    Other: '#94a3b8',
  };

  const STORAGE_KEYS = {
    serverUrl: 'dt_server_url',
    syncToken: 'dt_sync_token',
    theme: 'dt_theme',
    goalHours: 'dt_goal_hours',
    cacheLogs: 'dt_cache_logs',
    cacheStats: 'dt_cache_stats',
    installDismissed: 'dt_install_dismissed',
  };

  const state = {
    tab: 'today',
    selectedDate: todayStr(),
    logs: [],
    stats: null,
    serverInfo: null,
    connected: false,
    sse: null,
    deferredInstall: null,
    historyQuery: '',
    uploadMounted: false,
  };

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function shiftDate(dateStr, deltaDays) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d + deltaDays);
    return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
  }

  function formatDisplayDate(dateStr) {
    if (!dateStr) return '';
    const today = todayStr();
    const yesterday = shiftDate(today, -1);
    if (dateStr === today) return 'Today';
    if (dateStr === yesterday) return 'Yesterday';
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  }

  function formatShortDay(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.toLocaleDateString(undefined, { weekday: 'short' });
  }

  function formatDuration(mins) {
    const total = Math.max(0, Math.round(Number(mins) || 0));
    const h = Math.floor(total / 60);
    const m = total % 60;
    if (h === 0) return `${m}m`;
    if (m === 0) return `${h}h`;
    return `${h}h ${m}m`;
  }

  function formatRelativeTime(iso) {
    if (!iso) return 'never';
    const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (diffSec < 60) return 'just now';
    const m = Math.floor(diffSec / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    return `${Math.floor(h / 24)}d ago`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getApiBase() {
    return (localStorage.getItem(STORAGE_KEYS.serverUrl) || '').trim().replace(/\/+$/, '');
  }

  function getSyncToken() {
    return (localStorage.getItem(STORAGE_KEYS.syncToken) || '').trim();
  }

  function getGoalHours() {
    const n = Number(localStorage.getItem(STORAGE_KEYS.goalHours));
    return Number.isFinite(n) && n > 0 ? n : 8;
  }

  function authHeaders(extra = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, extra);
    const token = getSyncToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return headers;
  }

  function toast(message, type = 'info') {
    const wrap = document.getElementById('toast-container');
    if (!wrap) return;
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    wrap.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  function applyTheme(theme) {
    const resolved =
      theme === 'system'
        ? window.matchMedia('(prefers-color-scheme: light)').matches
          ? 'light'
          : 'dark'
        : theme;
    document.documentElement.setAttribute('data-theme', resolved);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', resolved === 'light' ? '#f1f5f9' : '#0b1020');
  }

  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.theme) || 'dark';
    applyTheme(saved);
  }

  function loadCache() {
    try {
      const logs = JSON.parse(localStorage.getItem(STORAGE_KEYS.cacheLogs) || '[]');
      const stats = JSON.parse(localStorage.getItem(STORAGE_KEYS.cacheStats) || 'null');
      if (Array.isArray(logs)) state.logs = logs;
      if (stats) state.stats = stats;
    } catch {
      // ignore corrupt cache
    }
  }

  function saveCache() {
    try {
      localStorage.setItem(STORAGE_KEYS.cacheLogs, JSON.stringify(state.logs));
      if (state.stats) localStorage.setItem(STORAGE_KEYS.cacheStats, JSON.stringify(state.stats));
    } catch {
      // ignore quota errors
    }
  }

  function setStatusPill() {
    const pills = document.querySelectorAll('[data-status-pill]');
    pills.forEach((pill) => {
      pill.classList.remove('live', 'offline');
      const textEl = pill.querySelector('.status-text');
      if (state.connected) {
        pill.classList.add('live');
        if (textEl) textEl.textContent = 'Live Sync';
      } else {
        pill.classList.add('offline');
        if (textEl) textEl.textContent = 'Offline Cache';
      }
    });
  }

  async function refreshData({ silent = false } = {}) {
    const base = getApiBase();
    try {
      const [healthRes, usageRes, statsRes] = await Promise.all([
        fetch(`${base}/api/health`),
        fetch(`${base}/api/usage?limit=180`),
        fetch(`${base}/api/stats?days=7`),
      ]);
      if (!healthRes.ok || !usageRes.ok || !statsRes.ok) {
        throw new Error('Server returned an error.');
      }
      const health = await healthRes.json();
      const usage = await usageRes.json();
      const stats = await statsRes.json();

      state.serverInfo = health;
      state.logs = usage.logs || [];
      state.stats = stats.stats || null;
      state.connected = true;
      saveCache();
      setStatusPill();

      // If today has no data yet but there are logs, let user stay on selected date (empty state has quick jump!)
      renderActiveView();
      if (!silent) toast('Synced latest laptop usage.', 'success');
    } catch {
      state.connected = false;
      setStatusPill();
      renderActiveView();
      if (!silent) toast('Could not reach server — showing cached data.', 'error');
    }
  }

  function connectSse() {
    if (state.sse) {
      try {
        state.sse.close();
      } catch {
        // ignore
      }
      state.sse = null;
    }

    const base = getApiBase();
    try {
      const es = new EventSource(`${base}/api/events`);
      state.sse = es;

      es.addEventListener('connected', () => {
        state.connected = true;
        setStatusPill();
      });

      es.addEventListener('usage-updated', (e) => {
        let info = {};
        try {
          info = JSON.parse(e.data || '{}');
        } catch {
          // ignore
        }
        refreshData({ silent: true });
        toast(
          info.date ? `New update received for ${info.date}!` : 'Laptop usage updated live!',
          'success'
        );
      });

      es.addEventListener('usage-deleted', (e) => {
        let info = {};
        try {
          info = JSON.parse(e.data || '{}');
        } catch {
          // ignore
        }
        refreshData({ silent: true });
        if (info.date) toast(`Removed log for ${info.date}.`);
      });

      es.onerror = () => {
        state.connected = false;
        setStatusPill();
      };
    } catch {
      state.connected = false;
      setStatusPill();
    }
  }

  function renderDonutSvg(categories, totalMinutes) {
    if (!categories.length || totalMinutes <= 0) {
      return `
        <svg viewBox="0 0 180 180" width="176" height="176">
          <circle cx="90" cy="90" r="66" fill="none" stroke="rgba(148,163,184,0.18)" stroke-width="20"/>
        </svg>`;
    }
    const r = 66;
    const circ = 2 * Math.PI * r;
    let offset = 0;
    const segs = categories.map((c) => {
      const frac = c.minutes / totalMinutes;
      const len = Math.max(frac * circ - 2, 1.5);
      const color = CAT_COLORS[c.category] || CAT_COLORS.Other;
      const svg = `<circle cx="90" cy="90" r="${r}" fill="none" stroke="${color}" stroke-width="20"
        stroke-dasharray="${len.toFixed(2)} ${circ.toFixed(2)}"
        stroke-dashoffset="${(-offset).toFixed(2)}"
        transform="rotate(-90 90 90)" stroke-linecap="butt">
        <title>${escapeHtml(c.category)}: ${formatDuration(c.minutes)}</title>
      </circle>`;
      offset += frac * circ;
      return svg;
    });
    return `<svg viewBox="0 0 180 180" width="176" height="176">${segs.join('')}</svg>`;
  }

  function renderBarChartSvg(trend, selectedDate) {
    if (!trend || !trend.length) {
      return '<div class="hint" style="padding:24px 0; text-align:center;">No weekly trend yet.</div>';
    }
    const maxMins = Math.max(...trend.map((d) => d.totalMinutes), 60);
    const W = 520;
    const H = 196;
    const padX = 14;
    const padTop = 26;
    const padBottom = 34;
    const chartH = H - padTop - padBottom;
    const slotW = (W - padX * 2) / trend.length;
    const barW = Math.min(44, slotW * 0.56);

    const bars = trend
      .map((d, idx) => {
        const cx = padX + slotW * idx + slotW / 2;
        const h = d.totalMinutes > 0 ? Math.max((d.totalMinutes / maxMins) * chartH, 6) : 3;
        const y = padTop + (chartH - h);
        const isSelected = d.date === selectedDate;
        const isToday = d.date === todayStr();
        const fill = isSelected
          ? 'url(#barGradActive)'
          : d.totalMinutes > 0
          ? 'url(#barGrad)'
          : 'rgba(148,163,184,0.22)';
        const valText = d.totalMinutes > 0 ? formatDuration(d.totalMinutes) : '';
        return `
          <g class="chart-bar-g" data-pick-date="${d.date}" style="cursor:pointer;">
            <rect x="${(cx - slotW / 2 + 2).toFixed(1)}" y="0" width="${(slotW - 4).toFixed(1)}" height="${H}" fill="transparent"/>
            ${
              valText
                ? `<text x="${cx.toFixed(1)}" y="${(y - 7).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="600" fill="${isSelected ? '#f8fafc' : '#94a3b8'}">${valText}</text>`
                : ''
            }
            <rect x="${(cx - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="8" fill="${fill}" />
            <text x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle" font-size="11.5" font-weight="${isSelected || isToday ? '700' : '500'}" fill="${isSelected ? '#38bdf8' : isToday ? '#a5b4fc' : '#94a3b8'}">${formatShortDay(d.date)}</text>
          </g>
        `;
      })
      .join('');

    return `
      <svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block; max-height:210px;">
        <defs>
          <linearGradient id="barGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#818cf8"/>
            <stop offset="100%" stop-color="#4f46e5" stop-opacity="0.72"/>
          </linearGradient>
          <linearGradient id="barGradActive" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#38bdf8"/>
            <stop offset="100%" stop-color="#6366f1"/>
          </linearGradient>
        </defs>
        <line x1="${padX}" y1="${padTop + chartH}" x2="${W - padX}" y2="${padTop + chartH}" stroke="rgba(148,163,184,0.18)" stroke-width="1"/>
        ${bars}
      </svg>
    `;
  }

  function renderTodayView() {
    const view = document.getElementById('view-today');
    if (!view) return;

    const log = state.logs.find((l) => l.date === state.selectedDate) || null;
    const latestLog = state.logs[0] || null;
    const goalMins = getGoalHours() * 60;
    const totalMins = log ? log.totalMinutes : 0;
    const goalPct = goalMins > 0 ? Math.min(100, Math.round((totalMins / goalMins) * 100)) : 0;
    const overGoal = totalMins > goalMins;

    // Categories for selected day
    const catMap = new Map();
    if (log) {
      for (const e of log.entries) {
        catMap.set(e.category, (catMap.get(e.category) || 0) + e.minutes);
      }
    }
    const categories = Array.from(catMap.entries())
      .map(([category, minutes]) => ({ category, minutes }))
      .sort((a, b) => b.minutes - a.minutes);

    const trend = state.stats?.trend || [];
    const streak = state.stats?.streak || 0;
    const needsServerUrl = Boolean(window.Capacitor?.isNativePlatform?.()) && !getApiBase();

    view.innerHTML = `
      ${
        needsServerUrl
          ? `<div class="banner">
              <div class="banner-text">
                <strong>Connect your laptop server</strong>
                Open Settings and enter your laptop's Wi-Fi URL (e.g. <span class="code-pill">http://192.168.1.42:3000</span>) or cloud URL.
              </div>
              <button type="button" class="btn btn-sm btn-primary" id="btn-banner-settings">Open Settings</button>
            </div>`
          : ''
      }
      <div class="date-bar">
        <button type="button" class="btn btn-icon btn-ghost" id="btn-prev-day" aria-label="Previous day">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M15 18l-6-6 6-6"/></svg>
        </button>
        <div class="date-display">
          <span class="date-label">${escapeHtml(formatDisplayDate(state.selectedDate))}</span>
          <input type="date" class="date-input tabular" id="pick-date" value="${state.selectedDate}" />
        </div>
        <button type="button" class="btn btn-icon btn-ghost" id="btn-next-day" aria-label="Next day">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M9 18l6-6-6-6"/></svg>
        </button>
      </div>

      ${
        !log
          ? `
        <div class="card">
          <div class="empty-state">
            <div style="font-size:2.4rem;">💻</div>
            <h3>No laptop usage recorded for ${escapeHtml(formatDisplayDate(state.selectedDate))}</h3>
            <p style="max-width:440px; margin:0 auto; font-size:0.9rem;">
              Share today's details from your laptop webpage (<span class="code-pill">/upload</span>) and this screen will update live.
            </p>
            <div class="empty-actions">
              <button type="button" class="btn btn-primary" id="btn-go-upload">Enter Usage Now</button>
              ${
                latestLog
                  ? `<button type="button" class="btn" id="btn-jump-latest">View Latest (${escapeHtml(latestLog.date)})</button>`
                  : `<button type="button" class="btn" id="btn-seed-sample">Load Sample Data</button>`
              }
            </div>
          </div>
        </div>
      `
          : `
        <div class="grid-kpis">
          <div class="kpi-card">
            <div class="kpi-label">Screen Time</div>
            <div class="kpi-value tabular">${formatDuration(log.totalMinutes)}</div>
            <div class="goal-track"><div class="goal-fill ${overGoal ? 'over' : ''}" style="width:${goalPct}%"></div></div>
            <div class="kpi-meta">${goalPct}% of ${getGoalHours()}h daily target</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Productive</div>
            <div class="kpi-value tabular" style="color:var(--success);">${log.productivityPct}%</div>
            <div class="kpi-meta tabular">${formatDuration(log.productiveMinutes)} Work &amp; Study</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Apps Tracked</div>
            <div class="kpi-value tabular">${log.appCount}</div>
            <div class="kpi-meta">Top: ${log.topApp ? escapeHtml(log.topApp.appName) : '—'}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">Streak &amp; Sync</div>
            <div class="kpi-value tabular">${streak}d</div>
            <div class="kpi-meta">Updated ${formatRelativeTime(log.updatedAt)}</div>
          </div>
        </div>

        <div class="grid-2">
          <div class="card">
            <div class="card-header">
              <div>
                <h2 class="card-title">Last 7 Days</h2>
                <div class="card-subtitle">Tap any bar to inspect that day</div>
              </div>
              <span class="badge tabular">Avg ${formatDuration(state.stats?.windowAvgMinutes || 0)}/day</span>
            </div>
            <div class="chart-wrap">${renderBarChartSvg(trend, state.selectedDate)}</div>
          </div>

          <div class="card">
            <div class="card-header">
              <div>
                <h2 class="card-title">By Category</h2>
                <div class="card-subtitle">Distribution for ${escapeHtml(formatDisplayDate(state.selectedDate))}</div>
              </div>
            </div>
            <div class="donut-layout">
              <div class="donut-box">
                ${renderDonutSvg(categories, log.totalMinutes)}
                <div class="donut-center">
                  <div class="donut-center-value tabular">${formatDuration(log.totalMinutes)}</div>
                  <div class="donut-center-label">Total</div>
                </div>
              </div>
              <div class="legend-list">
                ${categories
                  .map((c) => {
                    const pct = Math.round((c.minutes / log.totalMinutes) * 100);
                    const color = CAT_COLORS[c.category] || CAT_COLORS.Other;
                    return `
                      <div class="legend-item">
                        <span class="legend-left"><span class="legend-dot" style="background:${color};"></span>${escapeHtml(c.category)}</span>
                        <span class="legend-right tabular">${formatDuration(c.minutes)} (${pct}%)</span>
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">App Breakdown</h2>
              <div class="card-subtitle">Source: <span class="badge">${escapeHtml(log.source)}</span> &middot; ${escapeHtml(log.date)}</div>
            </div>
            <button type="button" class="btn btn-sm btn-danger" id="btn-delete-day">Delete Day</button>
          </div>
          <div class="usage-list">
            ${log.entries
              .map((e) => {
                const maxM = log.entries[0]?.minutes || 1;
                const widthPct = Math.max(4, Math.round((e.minutes / maxM) * 100));
                const sharePct = Math.round((e.minutes / log.totalMinutes) * 100);
                const color = CAT_COLORS[e.category] || CAT_COLORS.Other;
                const initial = (e.appName || '?').slice(0, 1).toUpperCase();
                return `
                  <div class="usage-row">
                    <div class="usage-row-top">
                      <div class="usage-app-info">
                        <div class="app-avatar" style="background:${color};">${escapeHtml(initial)}</div>
                        <div style="min-width:0;">
                          <div class="usage-name">${escapeHtml(e.appName)}</div>
                          <div class="usage-note">${escapeHtml(e.category)}${e.note ? ' &middot; ' + escapeHtml(e.note) : ''}</div>
                        </div>
                      </div>
                      <div style="text-align:right;">
                        <div class="usage-time tabular">${formatDuration(e.minutes)}</div>
                        <div class="usage-note tabular">${sharePct}%</div>
                      </div>
                    </div>
                    <div class="bar-track">
                      <div class="bar-fill" style="width:${widthPct}%; background:${color};"></div>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
          ${log.notes ? `<div class="notes-box">${escapeHtml(log.notes)}</div>` : ''}
        </div>
      `
      }
    `;

    view.querySelector('#btn-banner-settings')?.addEventListener('click', () => switchTab('settings'));
    view.querySelector('#btn-prev-day')?.addEventListener('click', () => {
      state.selectedDate = shiftDate(state.selectedDate, -1);
      renderTodayView();
    });
    view.querySelector('#btn-next-day')?.addEventListener('click', () => {
      state.selectedDate = shiftDate(state.selectedDate, 1);
      renderTodayView();
    });
    view.querySelector('#pick-date')?.addEventListener('change', (e) => {
      if (e.target.value) {
        state.selectedDate = e.target.value;
        renderTodayView();
      }
    });
    view.querySelector('#btn-go-upload')?.addEventListener('click', () => switchTab('upload'));
    view.querySelector('#btn-jump-latest')?.addEventListener('click', () => {
      if (latestLog) {
        state.selectedDate = latestLog.date;
        renderTodayView();
      }
    });
    view.querySelector('#btn-seed-sample')?.addEventListener('click', seedSampleData);
    view.querySelectorAll('[data-pick-date]').forEach((g) => {
      g.addEventListener('click', () => {
        state.selectedDate = g.dataset.pickDate;
        renderTodayView();
      });
    });
    view.querySelector('#btn-delete-day')?.addEventListener('click', async () => {
      if (!confirm(`Delete all laptop usage recorded for ${state.selectedDate}?`)) return;
      try {
        const res = await fetch(`${getApiBase()}/api/usage/${state.selectedDate}`, {
          method: 'DELETE',
          headers: authHeaders(),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Delete failed.');
        toast(`Deleted ${state.selectedDate}.`, 'success');
        await refreshData({ silent: true });
      } catch (err) {
        toast(err.message || 'Could not delete entry.', 'error');
      }
    });
  }

  function renderHistoryView() {
    const view = document.getElementById('view-history');
    if (!view) return;

    const q = state.historyQuery.trim().toLowerCase();
    const filtered = state.logs.filter((l) => {
      if (!q) return true;
      return (
        l.date.includes(q) ||
        (l.notes || '').toLowerCase().includes(q) ||
        l.entries.some(
          (e) => e.appName.toLowerCase().includes(q) || e.category.toLowerCase().includes(q)
        )
      );
    });

    view.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Usage History (${filtered.length} day${filtered.length === 1 ? '' : 's'})</h2>
            <div class="card-subtitle">Tap any day to view its full breakdown</div>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <a class="btn btn-sm btn-ghost" href="${getApiBase()}/api/export?format=csv" download>Export CSV</a>
            <a class="btn btn-sm btn-ghost" href="${getApiBase()}/api/export?format=json" download>Export JSON</a>
          </div>
        </div>

        <div class="field" style="margin-bottom:14px;">
          <input id="history-search" class="input" placeholder="Search by date, app name, category, or note..." value="${escapeHtml(state.historyQuery)}" />
        </div>

        ${
          filtered.length === 0
            ? `<div class="empty-state"><h3>No matching days</h3><p class="hint">Try clearing your search or upload a day's usage first.</p></div>`
            : `<div class="history-list">
                ${filtered
                  .map(
                    (l) => `
                  <div class="history-item" data-open-date="${l.date}">
                    <div class="history-main">
                      <div class="history-date">${escapeHtml(formatDisplayDate(l.date))} <span class="hint tabular" style="font-weight:500;">${escapeHtml(l.date)}</span></div>
                      <div class="history-meta">${l.appCount} apps &middot; Top: ${l.topApp ? escapeHtml(l.topApp.appName) : '—'}${l.notes ? ' &middot; ' + escapeHtml(l.notes) : ''}</div>
                    </div>
                    <div class="history-right">
                      <span class="badge tabular" style="color:var(--success);">${l.productivityPct}%</span>
                      <strong class="tabular">${formatDuration(l.totalMinutes)}</strong>
                    </div>
                  </div>
                `
                  )
                  .join('')}
              </div>`
        }
      </div>
    `;

    const search = view.querySelector('#history-search');
    search?.addEventListener('input', () => {
      state.historyQuery = search.value;
      const pos = search.selectionStart;
      renderHistoryView();
      const again = document.getElementById('history-search');
      if (again) {
        again.focus();
        again.setSelectionRange(pos, pos);
      }
    });

    view.querySelectorAll('[data-open-date]').forEach((item) => {
      item.addEventListener('click', () => {
        state.selectedDate = item.dataset.openDate;
        switchTab('today');
      });
    });
  }

  function renderUploadView() {
    const view = document.getElementById('view-upload');
    if (!view || state.uploadMounted) return;
    if (window.DayTrackerUpload) {
      window.DayTrackerUpload.mount(view, {
        onSuccess: (log) => {
          if (log && log.date) state.selectedDate = log.date;
          refreshData({ silent: true });
          toast('Synced! Switch to Today to view charts.', 'success');
        },
      });
      state.uploadMounted = true;
    }
  }

  function renderSettingsView() {
    const view = document.getElementById('view-settings');
    if (!view) return;
    const savedUrl = localStorage.getItem(STORAGE_KEYS.serverUrl) || '';
    const savedToken = localStorage.getItem(STORAGE_KEYS.syncToken) || '';
    const savedTheme = localStorage.getItem(STORAGE_KEYS.theme) || 'dark';
    const savedGoal = getGoalHours();
    const downloadHref = savedUrl ? `${savedUrl.replace(/\/+$/, '')}/download` : '/download';

    view.innerHTML = `
      <div class="card" style="margin-bottom:16px;">
        <div class="card-header">
          <div>
            <h2 class="card-title">Server Connection</h2>
            <div class="card-subtitle">Required only when running the standalone Android APK. Leave blank for the browser / PWA version.</div>
          </div>
        </div>
        <div class="form-grid">
          <div class="field">
            <label for="set-server-url">Server URL</label>
            <input id="set-server-url" class="input" placeholder="e.g. http://192.168.1.42:3000" value="${escapeHtml(savedUrl)}" />
            <span class="hint">Check the terminal running <span class="code-pill">npm start</span> for your laptop's Wi-Fi URL.</span>
          </div>
          <div class="field">
            <label for="set-sync-token">Sync Token (optional)</label>
            <input id="set-sync-token" type="password" class="input" placeholder="Only needed if server sets SYNC_TOKEN" value="${escapeHtml(savedToken)}" />
          </div>
        </div>
        <div style="display:flex; gap:10px; margin-top:14px; flex-wrap:wrap;">
          <button type="button" class="btn btn-primary" id="btn-save-server">Save &amp; Reconnect</button>
          <button type="button" class="btn" id="btn-test-server">Test Connection</button>
        </div>
        <div id="settings-conn-status"></div>
      </div>

      <div class="card" style="margin-bottom:16px;">
        <div class="card-header">
          <h2 class="card-title">Preferences</h2>
        </div>
        <div class="form-grid cols-2">
          <div class="field">
            <label for="set-theme">Theme</label>
            <select id="set-theme" class="select">
              <option value="dark" ${savedTheme === 'dark' ? 'selected' : ''}>Dark</option>
              <option value="light" ${savedTheme === 'light' ? 'selected' : ''}>Light</option>
              <option value="system" ${savedTheme === 'system' ? 'selected' : ''}>Match Phone System</option>
            </select>
          </div>
          <div class="field">
            <label for="set-goal">Daily Screen Time Target (hours)</label>
            <input id="set-goal" class="input tabular" type="number" min="1" max="24" step="0.5" value="${savedGoal}" />
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">App &amp; Data Tools</h2>
        </div>
        <div style="display:flex; gap:10px; flex-wrap:wrap;">
          <a class="btn btn-primary" href="${escapeHtml(downloadHref)}">Download APK / Install Guide</a>
          <button type="button" class="btn" id="btn-settings-sample">Load 5-Day Sample Data</button>
          <button type="button" class="btn btn-ghost" id="btn-clear-cache">Clear Local Cache</button>
        </div>
        <div class="hint" style="margin-top:12px;">
          ${
            state.serverInfo
              ? `Connected to ${escapeHtml(state.serverInfo.name)} v${escapeHtml(state.serverInfo.version)} &middot; ${state.serverInfo.totalDays} day(s) stored &middot; ${state.serverInfo.connectedClients} live device(s).`
              : 'Not currently connected to a server.'
          }
        </div>
      </div>
    `;

    view.querySelector('#btn-save-server').addEventListener('click', () => {
      const urlVal = view.querySelector('#set-server-url').value.trim().replace(/\/+$/, '');
      const tokVal = view.querySelector('#set-sync-token').value.trim();
      localStorage.setItem(STORAGE_KEYS.serverUrl, urlVal);
      localStorage.setItem(STORAGE_KEYS.syncToken, tokVal);
      toast('Saved connection settings.', 'success');
      connectSse();
      refreshData({ silent: true });
    });

    view.querySelector('#btn-test-server').addEventListener('click', async () => {
      const out = view.querySelector('#settings-conn-status');
      const testBase = view.querySelector('#set-server-url').value.trim().replace(/\/+$/, '');
      out.innerHTML = '<div class="alert alert-info">Testing connection...</div>';
      try {
        const res = await fetch(`${testBase}/api/health`);
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error('Unexpected response.');
        out.innerHTML = `<div class="alert alert-success">Connected! Server has <strong>${data.totalDays}</strong> day(s) stored.${data.authRequired ? ' Sync token is enabled.' : ''}</div>`;
      } catch (err) {
        out.innerHTML = `<div class="alert alert-error">Could not connect: ${escapeHtml(err.message)}. Check Wi-Fi and server URL.</div>`;
      }
    });

    view.querySelector('#set-theme').addEventListener('change', (e) => {
      localStorage.setItem(STORAGE_KEYS.theme, e.target.value);
      applyTheme(e.target.value);
    });

    view.querySelector('#set-goal').addEventListener('change', (e) => {
      const val = Number(e.target.value);
      if (Number.isFinite(val) && val > 0 && val <= 24) {
        localStorage.setItem(STORAGE_KEYS.goalHours, String(val));
        toast(`Daily goal set to ${val}h.`);
      }
    });

    view.querySelector('#btn-settings-sample').addEventListener('click', seedSampleData);
    view.querySelector('#btn-clear-cache').addEventListener('click', () => {
      localStorage.removeItem(STORAGE_KEYS.cacheLogs);
      localStorage.removeItem(STORAGE_KEYS.cacheStats);
      toast('Local cache cleared.', 'success');
      refreshData({ silent: true });
    });
  }

  async function seedSampleData() {
    try {
      const res = await fetch(`${getApiBase()}/api/sample-seed`, {
        method: 'POST',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not seed sample data.');
      toast(`Loaded ${data.count} sample days!`, 'success');
      state.selectedDate = todayStr();
      await refreshData({ silent: true });
    } catch (err) {
      toast(err.message || 'Failed to load sample data.', 'error');
    }
  }

  function renderActiveView() {
    if (state.tab === 'today') renderTodayView();
    else if (state.tab === 'history') renderHistoryView();
    else if (state.tab === 'upload') renderUploadView();
    else if (state.tab === 'settings') renderSettingsView();
  }

  function switchTab(tabName) {
    state.tab = tabName;
    document.querySelectorAll('[data-tab-target]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tabTarget === tabName);
    });
    ['today', 'history', 'upload', 'settings'].forEach((t) => {
      const panel = document.getElementById(`view-${t}`);
      if (panel) panel.classList.toggle('hidden', t !== tabName);
    });
    const titles = {
      today: ['Dashboard', 'Your synced daily laptop usage'],
      history: ['History', 'All recorded days & exports'],
      upload: ['Upload Usage', 'Manual entry or CSV / JSON import'],
      settings: ['Settings', 'Server URL, theme & app tools'],
    };
    const [title, sub] = titles[tabName] || titles.today;
    const h = document.getElementById('header-title');
    const s = document.getElementById('header-subtitle');
    if (h) h.textContent = title;
    if (s) s.textContent = sub;

    renderActiveView();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function initInstallPrompt() {
    const banner = document.getElementById('install-banner');
    const installBtn = document.getElementById('btn-install-pwa');
    const dismissBtn = document.getElementById('btn-dismiss-install');

    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstall = e;
      if (!isStandalone && !localStorage.getItem(STORAGE_KEYS.installDismissed) && banner) {
        banner.classList.remove('hidden');
      }
    });

    installBtn?.addEventListener('click', async () => {
      if (!state.deferredInstall) {
        window.location.href = '/download';
        return;
      }
      state.deferredInstall.prompt();
      const { outcome } = await state.deferredInstall.userChoice;
      state.deferredInstall = null;
      if (outcome === 'accepted' && banner) banner.classList.add('hidden');
    });

    dismissBtn?.addEventListener('click', () => {
      localStorage.setItem(STORAGE_KEYS.installDismissed, '1');
      banner?.classList.add('hidden');
    });
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }

  function boot() {
    initTheme();
    loadCache();

    // Wire nav buttons
    document.querySelectorAll('[data-tab-target]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tabTarget));
    });

    document.getElementById('btn-refresh')?.addEventListener('click', () => refreshData({ silent: false }));
    document.getElementById('btn-theme-quick')?.addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme') || 'dark';
      const next = cur === 'dark' ? 'light' : 'dark';
      localStorage.setItem(STORAGE_KEYS.theme, next);
      applyTheme(next);
    });

    initInstallPrompt();
    registerServiceWorker();

    // Check URL hash or path for initial tab
    const initialPath = location.pathname;
    if (initialPath === '/history') state.tab = 'history';
    else if (initialPath === '/settings') state.tab = 'settings';
    else if (location.hash === '#upload') state.tab = 'upload';

    switchTab(state.tab);
    connectSse();
    refreshData({ silent: true });

    // Refresh when phone wakes/returns to app
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        refreshData({ silent: true });
      }
    });
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
