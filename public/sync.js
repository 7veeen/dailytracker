(function () {
  'use strict';

  const QUEUE_KEY = 'dt_sync_queue';
  const AUTO_SYNC_KEY = 'dt_auto_sync';
  const LAST_SYNC_KEY = 'dt_last_sync_at';

  const listeners = new Set();
  let syncing = false;
  let timerId = null;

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

  function isAutoSyncEnabled() {
    return localStorage.getItem(AUTO_SYNC_KEY) !== '0';
  }

  function setAutoSyncEnabled(enabled) {
    localStorage.setItem(AUTO_SYNC_KEY, enabled ? '1' : '0');
    emit({ autoSync: enabled });
    if (enabled) flushQueue({ reason: 'toggle' });
  }

  function readQueue() {
    try {
      const q = JSON.parse(localStorage.getItem(QUEUE_KEY) || '{}');
      return {
        laptop: Array.isArray(q.laptop) ? q.laptop : [],
        wellbeing: Array.isArray(q.wellbeing) ? q.wellbeing : [],
      };
    } catch {
      return { laptop: [], wellbeing: [] };
    }
  }

  function writeQueue(queue) {
    try {
      localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
    } catch {
      // ignore storage quota errors
    }
    emit({ pendingCount: getPendingCount() });
  }

  function getPendingCount() {
    const q = readQueue();
    return q.laptop.length + q.wellbeing.length;
  }

  function getLastSyncAt() {
    return localStorage.getItem(LAST_SYNC_KEY) || null;
  }

  function onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function emit(detail = {}) {
    for (const fn of listeners) {
      try {
        fn(detail);
      } catch {
        // ignore listener errors
      }
    }
  }

  function upsertInQueue(list, item) {
    const next = list.filter((x) => x.date !== item.date);
    next.push(Object.assign({}, item, { queuedAt: new Date().toISOString() }));
    return next;
  }

  function enqueueLaptop(item) {
    const q = readQueue();
    q.laptop = upsertInQueue(q.laptop, item);
    writeQueue(q);
    return flushQueue({ reason: 'enqueue-laptop' });
  }

  function enqueueWellbeing(item) {
    const q = readQueue();
    q.wellbeing = upsertInQueue(q.wellbeing, item);
    writeQueue(q);
    return flushQueue({ reason: 'enqueue-wellbeing' });
  }

  function getNativePlugin() {
    return window.Capacitor?.Plugins?.WellbeingSync || null;
  }

  async function getNativeStatus() {
    const plugin = getNativePlugin();
    if (!plugin) return { available: false, usagePermission: false };
    try {
      const res = await plugin.hasUsagePermission();
      return { available: true, usagePermission: Boolean(res?.granted) };
    } catch {
      return { available: true, usagePermission: false };
    }
  }

  async function requestNativePermission() {
    const plugin = getNativePlugin();
    if (!plugin) return false;
    try {
      await plugin.requestUsagePermission();
      return true;
    } catch {
      return false;
    }
  }

  async function captureNativeWellbeing() {
    const plugin = getNativePlugin();
    if (!plugin) return { captured: false, reason: 'not-native' };
    try {
      const perm = await plugin.hasUsagePermission();
      if (!perm?.granted) return { captured: false, reason: 'permission-needed' };
      const data = await plugin.getTodayUsage();
      if (!data || !data.date) return { captured: false, reason: 'empty' };

      const payload = {
        date: data.date,
        mode: 'merge',
        source: 'android_auto',
        phoneMinutes: Number(data.totalMinutes) || 0,
        unlocks: Number(data.unlocks) || 0,
        phoneApps: Array.isArray(data.apps) ? data.apps : [],
      };
      if (Number(data.sleepMinutes) > 0) payload.sleepMinutes = Number(data.sleepMinutes);
      if (Number(data.steps) > 0) payload.steps = Number(data.steps);

      await enqueueWellbeing(payload);
      return { captured: true, payload };
    } catch (err) {
      return { captured: false, reason: err?.message || 'error' };
    }
  }

  async function flushQueue({ reason = 'manual' } = {}) {
    const q = readQueue();
    const pendingTotal = q.laptop.length + q.wellbeing.length;

    if (syncing) return { ok: false, busy: true, pendingCount: pendingTotal };
    if (pendingTotal === 0) return { ok: true, skipped: true, pendingCount: 0 };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      emit({ syncing: false, offline: true, pendingCount: pendingTotal });
      return { ok: false, offline: true, pendingCount: pendingTotal };
    }

    syncing = true;
    emit({ syncing: true, reason, pendingCount: pendingTotal });

    try {
      const res = await fetch(`${getApiBase()}/api/sync`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          laptop: q.laptop,
          wellbeing: q.wellbeing,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }

      // Remove only successfully synced items (keep any that returned an error)
      const failedLaptopDates = new Set(
        (data.errors || []).filter((e) => e.type === 'laptop').map((e) => e.date)
      );
      const failedWbDates = new Set(
        (data.errors || []).filter((e) => e.type === 'wellbeing').map((e) => e.date)
      );

      // Re-read queue in case new items arrived while request was in flight
      const latestQ = readQueue();
      const sentLaptopDates = new Set(q.laptop.map((x) => x.date));
      const sentWbDates = new Set(q.wellbeing.map((x) => x.date));

      latestQ.laptop = latestQ.laptop.filter(
        (x) => !sentLaptopDates.has(x.date) || failedLaptopDates.has(x.date)
      );
      latestQ.wellbeing = latestQ.wellbeing.filter(
        (x) => !sentWbDates.has(x.date) || failedWbDates.has(x.date)
      );
      writeQueue(latestQ);

      const syncAt = data.serverTime || new Date().toISOString();
      localStorage.setItem(LAST_SYNC_KEY, syncAt);
      syncing = false;

      emit({
        syncing: false,
        synced: true,
        lastSyncAt: syncAt,
        pendingCount: getPendingCount(),
        data,
      });

      return { ok: true, synced: true, data, pendingCount: getPendingCount() };
    } catch (err) {
      syncing = false;
      emit({
        syncing: false,
        error: err?.message || 'Sync failed',
        pendingCount: getPendingCount(),
      });
      return { ok: false, queued: true, error: err?.message || 'Offline', pendingCount: getPendingCount() };
    }
  }

  function startAutoSync({ onSyncData } = {}) {
    if (typeof onSyncData === 'function') {
      onChange((detail) => {
        if (detail.synced && detail.data) onSyncData(detail.data);
      });
    }

    const trigger = async (reason) => {
      if (!isAutoSyncEnabled()) return;
      if (getNativePlugin()) {
        await captureNativeWellbeing();
      }
      await flushQueue({ reason });
    };

    window.addEventListener('online', () => trigger('online'));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') trigger('visible');
    });

    if (timerId) clearInterval(timerId);
    timerId = setInterval(() => {
      if (document.visibilityState === 'visible') trigger('interval');
    }, 30000);

    // Kick off immediately on boot if anything is queued
    setTimeout(() => trigger('boot'), 800);
  }

  window.DayTrackerSync = {
    isAutoSyncEnabled,
    setAutoSyncEnabled,
    readQueue,
    getPendingCount,
    getLastSyncAt,
    enqueueLaptop,
    enqueueWellbeing,
    flushQueue,
    startAutoSync,
    onChange,
    getNativeStatus,
    requestNativePermission,
    captureNativeWellbeing,
  };
})();
