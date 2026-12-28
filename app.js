(() => {
  'use strict';

  // --- КЛЮЧИ ЛОКАЛЬНОГО ХРАНИЛИЩА ---
  const LEGACY_KEYS = {
    SITES: 'geojournal_sites_v1',
    TAGS: 'geojournal_tags_v1',
    ENTRIES: 'geojournal_entries_v1',
    WORKDAYS: 'geojournal_workdays_v1',
    TIMER: 'geojournal_active_timer_v1'
  };

  const STORAGE_KEYS = {
    THEME: 'geojournal_theme_v1',
    ACCOUNTS: 'geojournal_accounts_v2',
    SERVER_URL: 'geojournal_server_url_v2'
  };

  const DEFAULT_TAGS = [
    'Tartunnat',
    'Väliseinät',
    'Antura',
    'PV seinät',
    'Katto krs ',
    'Weld',
    'Kaivot',
    'Tarket',
    'Alakatto',
    'Parvekkeet',
    'Korko',
    'Lattia korko',
    'Talo nurkka',
    'Elementit',
    'Обед'
  ];

  // --- СОСТОЯНИЕ АВТОРИЗАЦИИ И АККАУНТОВ ---
  let savedAccounts = []; // [{ key, serverUrl, token, user }]
  let activeAccountKey = '';
  let customServerUrl = '';
  let currentUser = null; // { id, name, email, role, isActive }
  let currentToken = '';
  let appSettings = { allowRegistration: true };

  // Состояние синхронизации
  let syncStatus = 'online'; // 'online' | 'syncing' | 'offline' | 'error'
  let pendingQueue = [];
  let isSyncingNow = false;
  let lastSyncedAt = 0;

  // --- СОСТОЯНИЕ ДАННЫХ ПРИЛОЖЕНИЯ ---
  let sites = [];
  let tags = [...DEFAULT_TAGS];
  let entries = [];
  let workdays = {}; // рабочие дни текущего пользователя { 'YYYY-MM-DD': { startTime, endTime, durationMins } }
  let workdaysByUser = {}; // { [userId]: { 'YYYY-MM-DD': ... } }
  let teamUsers = [];
  let activeTimer = {
    isRunning: false,
    startTimestamp: null,
    selectedSiteId: '',
    selectedTags: [],
    note: ''
  };

  // Текущее состояние формы записи
  let currentWorkMode = 'manual'; // 'manual' | 'timer'
  let manualSubMode = 'duration'; // 'duration' | 'interval'
  let selectedSiteId = '';
  let selectedTags = [];

  // Текущее состояние фильтров журнала
  let currentPeriod = 'week'; // 'today' | 'yesterday' | 'week' | 'month' | 'all' | 'custom'
  let currentFilterSiteId = 'all';
  let currentFilterUserId = 'all'; // для руководителя: 'all' или userId
  let reportGroupBy = 'date'; // 'date' | 'site' | 'user'

  // Состояние модального окна записи и авторизации
  let modalMode = 'edit'; // 'edit' | 'finish-timer'
  let modalSelectedTags = [];
  let authMode = 'login'; // 'login' | 'register'
  let authAllowBack = false;

  let timerIntervalId = null;
  let liveTimersIntervalId = null;
  let bgSyncIntervalId = null;
  let toastTimeoutId = null;

  // --- УТИЛИТЫ ---
  function isAdmin() {
    return Boolean(currentUser && currentUser.role === 'admin');
  }

  function getTodayISO() {
    return formatDateISO(new Date());
  }

  function formatDateISO(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function formatTimeHHMM(dateObj) {
    const h = String(dateObj.getHours()).padStart(2, '0');
    const m = String(dateObj.getMinutes()).padStart(2, '0');
    return `${h}:${m}`;
  }

  function formatDurationHuman(totalMinutes) {
    const mins = Math.max(0, Math.round(Number(totalMinutes) || 0));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h === 0) return `${m} мин`;
    if (m === 0) return `${h} ч`;
    return `${h} ч ${String(m).padStart(2, '0')} м`;
  }

  function formatDurationClock(totalMinutes) {
    const mins = Math.max(0, Math.round(Number(totalMinutes) || 0));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${h} ч ${String(m).padStart(2, '0')} м`;
  }

  function formatDurationHHMM(totalMinutes) {
    const mins = Math.max(0, Math.round(Number(totalMinutes) || 0));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  function formatDecimalHours(totalMinutes) {
    const mins = Math.max(0, Number(totalMinutes) || 0);
    return (mins / 60).toFixed(1);
  }

  function formatElapsedHMS(ms) {
    const totalSeconds = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
  }

  function calcMinutesBetweenTimes(startHHMM, endHHMM) {
    if (!startHHMM || !endHHMM) return 0;
    const [sh, sm] = startHHMM.split(':').map(Number);
    const [eh, em] = endHHMM.split(':').map(Number);
    if (Number.isNaN(sh) || Number.isNaN(sm) || Number.isNaN(eh) || Number.isNaN(em)) return 0;
    let diff = eh * 60 + em - (sh * 60 + sm);
    if (diff < 0) diff += 24 * 60;
    return diff;
  }

  function formatRussianDateTitle(isoDate) {
    if (!isoDate) return '';
    const today = getTodayISO();
    const yesterdayDate = new Date();
    yesterdayDate.setDate(yesterdayDate.getDate() - 1);
    const yesterday = formatDateISO(yesterdayDate);

    const [y, m, d] = isoDate.split('-').map(Number);
    const dateObj = new Date(y, m - 1, d);
    const formatted = dateObj.toLocaleDateString('ru-RU', {
      weekday: 'short',
      day: 'numeric',
      month: 'short'
    });

    if (isoDate === today) return `Сегодня, ${formatted}`;
    if (isoDate === yesterday) return `Вчера, ${formatted}`;
    return formatted;
  }

  function formatReportDate(isoDate) {
    if (!isoDate) return '';
    const [y, m, d] = isoDate.split('-').map(Number);
    const dateObj = new Date(y, m - 1, d);
    const weekday = dateObj.toLocaleDateString('ru-RU', { weekday: 'short' });
    return `${String(d).padStart(2, '0')}.${String(m).padStart(2, '0')}.${y} (${weekday})`;
  }

  function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pluralize(count, one, few, many) {
    const n = Math.abs(count) % 100;
    const n1 = n % 10;
    if (n > 10 && n < 20) return many;
    if (n1 > 1 && n1 < 5) return few;
    if (n1 === 1) return one;
    return many;
  }

  function getInitials(name) {
    const parts = String(name || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (parts.length === 0) return '??';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }

  function normalizeServerUrl(url) {
    return String(url || '')
      .trim()
      .replace(/\/+$/, '');
  }

  function getActiveServerUrl() {
    const active = savedAccounts.find((a) => a.key === activeAccountKey);
    if (active && active.serverUrl) return normalizeServerUrl(active.serverUrl);
    return normalizeServerUrl(customServerUrl);
  }

  function getCacheKey(userId) {
    return `geojournal_cache_v2_${userId}`;
  }

  function getQueueKey(userId) {
    return `geojournal_queue_v2_${userId}`;
  }

  function getMigratedKey(userId) {
    return `geojournal_legacy_migrated_${userId}`;
  }

  // --- УВЕДОМЛЕНИЯ (TOAST) ---
  function showToast(message) {
    const toast = document.getElementById('toast-notification');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.remove('hidden');
    if (toastTimeoutId) clearTimeout(toastTimeoutId);
    toastTimeoutId = setTimeout(() => {
      toast.classList.add('hidden');
    }, 3000);
  }

  // --- ТЕМА ОФОРМЛЕНИЯ ---
  function initTheme() {
    const savedTheme = localStorage.getItem(STORAGE_KEYS.THEME) || 'dark';
    applyTheme(savedTheme);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(STORAGE_KEYS.THEME, theme);
    const symbol = theme === 'dark' ? '☀️' : '🌙';
    const icon = document.getElementById('theme-icon');
    const authIcon = document.getElementById('auth-theme-icon');
    const metaTheme = document.getElementById('meta-theme-color');
    if (icon) icon.textContent = symbol;
    if (authIcon) authIcon.textContent = symbol;
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#0b1120' : '#f1f5f9');
    }
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || 'dark';
    const next = current === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    showToast(next === 'light' ? '☀️ Светлая тема (для яркого солнца)' : '🌙 Тёмная тема');
  }

  // --- ХРАНЕНИЕ АККАУНТОВ И КЕША НА УСТРОЙСТВЕ ---
  function loadAccountsStore() {
    customServerUrl = normalizeServerUrl(localStorage.getItem(STORAGE_KEYS.SERVER_URL) || '');
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.ACCOUNTS);
      if (raw) {
        const parsed = JSON.parse(raw);
        savedAccounts = Array.isArray(parsed.accounts) ? parsed.accounts : [];
        activeAccountKey = parsed.activeAccountKey || '';
      }
    } catch {
      savedAccounts = [];
      activeAccountKey = '';
    }
  }

  function saveAccountsStore() {
    localStorage.setItem(STORAGE_KEYS.SERVER_URL, customServerUrl);
    localStorage.setItem(
      STORAGE_KEYS.ACCOUNTS,
      JSON.stringify({
        activeAccountKey,
        accounts: savedAccounts
      })
    );
  }

  function upsertSavedAccount({ serverUrl, token, user }) {
    const normUrl = normalizeServerUrl(serverUrl);
    const key = `${normUrl}|${user.id}`;
    const existingIdx = savedAccounts.findIndex((a) => a.key === key);
    const record = { key, serverUrl: normUrl, token, user };
    if (existingIdx !== -1) {
      savedAccounts[existingIdx] = record;
    } else {
      savedAccounts.push(record);
    }
    activeAccountKey = key;
    currentUser = user;
    currentToken = token;
    saveAccountsStore();
    return record;
  }

  function saveUserCache() {
    if (!currentUser) return;
    try {
      localStorage.setItem(
        getCacheKey(currentUser.id),
        JSON.stringify({
          sites,
          tags,
          entries,
          workdays,
          workdaysByUser,
          activeTimer,
          teamUsers,
          appSettings,
          lastSyncedAt
        })
      );
    } catch {
      // ignore quota error
    }
  }

  function loadUserCache(userId) {
    sites = [];
    tags = [...DEFAULT_TAGS];
    entries = [];
    workdays = {};
    workdaysByUser = {};
    teamUsers = [];
    activeTimer = {
      isRunning: false,
      startTimestamp: null,
      selectedSiteId: '',
      selectedTags: [],
      note: ''
    };

    try {
      const raw = localStorage.getItem(getCacheKey(userId));
      if (raw) {
        const c = JSON.parse(raw);
        if (Array.isArray(c.sites)) sites = c.sites;
        if (Array.isArray(c.tags) && c.tags.length > 0) tags = c.tags;
        if (Array.isArray(c.entries)) entries = c.entries;
        if (c.workdays && typeof c.workdays === 'object') workdays = c.workdays;
        if (c.workdaysByUser && typeof c.workdaysByUser === 'object') workdaysByUser = c.workdaysByUser;
        if (Array.isArray(c.teamUsers)) teamUsers = c.teamUsers;
        if (c.appSettings && typeof c.appSettings === 'object') appSettings = c.appSettings;
        if (c.activeTimer && typeof c.activeTimer === 'object') {
          activeTimer = {
            isRunning: Boolean(c.activeTimer.isRunning && c.activeTimer.startTimestamp),
            startTimestamp: c.activeTimer.startTimestamp || null,
            selectedSiteId: c.activeTimer.selectedSiteId || '',
            selectedTags: Array.isArray(c.activeTimer.selectedTags) ? c.activeTimer.selectedTags : [],
            note: c.activeTimer.note || ''
          };
        }
        lastSyncedAt = Number(c.lastSyncedAt) || 0;
      }
    } catch {
      // ignore
    }

    try {
      const rawQ = localStorage.getItem(getQueueKey(userId));
      pendingQueue = rawQ ? JSON.parse(rawQ) : [];
      if (!Array.isArray(pendingQueue)) pendingQueue = [];
    } catch {
      pendingQueue = [];
    }

    if (activeTimer.isRunning) {
      selectedSiteId = activeTimer.selectedSiteId || (sites[0] ? sites[0].id : '');
      selectedTags = [...activeTimer.selectedTags];
      const noteEl = document.getElementById('work-note-input');
      if (noteEl) noteEl.value = activeTimer.note || '';
    } else if (sites.length > 0) {
      const sorted = [...sites].sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
      selectedSiteId = sorted[0].id;
    } else {
      selectedSiteId = '';
    }
  }

  function savePendingQueue() {
    if (!currentUser) return;
    localStorage.setItem(getQueueKey(currentUser.id), JSON.stringify(pendingQueue));
  }

  // --- API КЛИЕНТ И ОФЛАЙН-ОЧЕРЕДЬ ---
  async function apiRequest(method, apiPath, body = null, { tokenOverride, serverUrlOverride } = {}) {
    const base =
      serverUrlOverride !== undefined ? normalizeServerUrl(serverUrlOverride) : getActiveServerUrl();
    const token = tokenOverride !== undefined ? tokenOverride : currentToken;

    const headers = {};
    if (body !== null) {
      headers['Content-Type'] = 'application/json';
    }
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    let response;
    try {
      response = await fetch(`${base}${apiPath}`, {
        method,
        headers,
        body: body !== null ? JSON.stringify(body) : undefined
      });
    } catch {
      const netErr = new Error('Нет связи с сервером');
      netErr.isNetworkError = true;
      throw netErr;
    }

    let data = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }

    if (!response.ok) {
      const err = new Error(data.error || `Ошибка сервера (${response.status})`);
      err.status = response.status;
      throw err;
    }

    return data;
  }

  function updateSyncUI() {
    const dot = document.getElementById('sync-status-dot');
    const banner = document.getElementById('sync-banner');
    const bannerText = document.getElementById('sync-banner-text');
    const teamBadge = document.getElementById('team-sync-status-badge');

    if (dot) {
      dot.classList.remove('online', 'syncing', 'offline', 'error');
      dot.classList.add(syncStatus);
    }

    const qLen = pendingQueue.length;

    if (teamBadge) {
      if (syncStatus === 'syncing') {
        teamBadge.textContent = '🟡 Синхронизация...';
      } else if (syncStatus === 'offline') {
        teamBadge.textContent = qLen > 0 ? `⚪ Офлайн (в очереди: ${qLen})` : '⚪ Офлайн';
      } else if (syncStatus === 'error') {
        teamBadge.textContent = '🔴 Ошибка связи';
      } else if (qLen > 0) {
        teamBadge.textContent = `🟡 Ожидает отправки: ${qLen}`;
      } else {
        teamBadge.textContent = '🟢 Онлайн • Синхронизировано';
      }
    }

    if (banner && bannerText) {
      if (syncStatus === 'offline' || syncStatus === 'error' || qLen > 0) {
        banner.classList.remove('hidden');
        if (qLen > 0) {
          bannerText.textContent = `Не отправлено изменений: ${qLen}. Данные сохранены локально и отправятся при появлении сети.`;
        } else {
          bannerText.textContent = 'Нет связи с сервером — вы работаете в офлайн-режиме.';
        }
      } else {
        banner.classList.add('hidden');
      }
    }
  }

  async function mutateServer(method, apiPath, body = null, { onSuccess } = {}) {
    if (!currentUser) return null;

    if (!navigator.onLine) {
      enqueueMutation(method, apiPath, body);
      syncStatus = 'offline';
      updateSyncUI();
      return null;
    }

    try {
      const result = await apiRequest(method, apiPath, body);
      syncStatus = 'online';
      updateSyncUI();
      if (typeof onSuccess === 'function') onSuccess(result);
      return result;
    } catch (err) {
      if (err.isNetworkError) {
        enqueueMutation(method, apiPath, body);
        syncStatus = 'offline';
        updateSyncUI();
        return null;
      }
      if (err.status === 401) {
        handleExpiredSession();
        return null;
      }
      showToast(`❌ ${err.message}`);
      syncFromServer({ silent: true });
      return null;
    }
  }

  function enqueueMutation(method, apiPath, body) {
    pendingQueue.push({
      id: generateId(),
      method,
      path: apiPath,
      body,
      createdAt: Date.now()
    });
    savePendingQueue();
  }

  async function flushPendingQueue() {
    if (!currentUser || pendingQueue.length === 0) return true;
    if (!navigator.onLine) {
      syncStatus = 'offline';
      updateSyncUI();
      return false;
    }

    while (pendingQueue.length > 0) {
      const item = pendingQueue[0];
      try {
        await apiRequest(item.method, item.path, item.body);
        pendingQueue.shift();
        savePendingQueue();
      } catch (err) {
        if (err.isNetworkError) {
          syncStatus = 'offline';
          updateSyncUI();
          return false;
        }
        if (err.status === 401) {
          handleExpiredSession();
          return false;
        }
        // Если сервер отклонил старую мутацию (4xx), пропускаем её, чтобы не блокировать очередь
        pendingQueue.shift();
        savePendingQueue();
      }
    }
    return true;
  }

  function applyBootstrapData(data) {
    if (!data || !data.user) return;
    currentUser = data.user;
    upsertSavedAccount({
      serverUrl: getActiveServerUrl(),
      token: currentToken,
      user: data.user
    });

    appSettings = data.settings || { allowRegistration: true };
    sites = Array.isArray(data.sites) ? data.sites : [];
    tags = Array.isArray(data.tags) && data.tags.length > 0 ? data.tags : [...DEFAULT_TAGS];
    entries = Array.isArray(data.entries) ? data.entries : [];
    workdays = data.workdays && typeof data.workdays === 'object' ? data.workdays : {};
    workdaysByUser =
      data.workdaysByUser && typeof data.workdaysByUser === 'object'
        ? data.workdaysByUser
        : { [currentUser.id]: workdays };
    teamUsers = Array.isArray(data.team) ? data.team : [];

    // Таймер: синхронизируем с сервером, не затирая локально запущенный офлайн-таймер
    if (data.activeTimer && data.activeTimer.isRunning && data.activeTimer.startTimestamp) {
      activeTimer = data.activeTimer;
      selectedSiteId = activeTimer.selectedSiteId || selectedSiteId;
      if (Array.isArray(activeTimer.selectedTags) && activeTimer.selectedTags.length > 0) {
        selectedTags = [...activeTimer.selectedTags];
      }
      const noteEl = document.getElementById('work-note-input');
      if (noteEl && document.activeElement !== noteEl && activeTimer.note) {
        noteEl.value = activeTimer.note;
      }
    } else if (!activeTimer.isRunning && data.activeTimer) {
      activeTimer = data.activeTimer;
    }

    if (!selectedSiteId || !sites.some((s) => s.id === selectedSiteId)) {
      const sorted = [...sites].sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
      selectedSiteId = sorted[0] ? sorted[0].id : '';
    }

    if (!isAdmin()) {
      currentFilterUserId = currentUser.id;
    } else if (
      currentFilterUserId !== 'all' &&
      !teamUsers.some((u) => u.id === currentFilterUserId)
    ) {
      currentFilterUserId = 'all';
    }

    lastSyncedAt = Date.now();
    saveUserCache();
  }

  async function syncFromServer({ silent = false } = {}) {
    if (!currentUser || !currentToken || isSyncingNow) return;
    isSyncingNow = true;
    syncStatus = 'syncing';
    updateSyncUI();

    try {
      const flushed = await flushPendingQueue();
      if (!flushed) {
        isSyncingNow = false;
        return;
      }

      const data = await apiRequest('GET', '/api/bootstrap');
      applyBootstrapData(data);
      syncStatus = 'online';
      updateSyncUI();
      renderAll();

      if (activeTimer.isRunning) {
        startTimerLoop();
      } else if (timerIntervalId) {
        clearInterval(timerIntervalId);
        timerIntervalId = null;
      }

      if (!silent) {
        showToast('🔄 Данные синхронизированы');
      }
    } catch (err) {
      if (err.isNetworkError) {
        syncStatus = 'offline';
        updateSyncUI();
        if (!silent) showToast('Нет связи с сервером — показаны локальные данные');
      } else if (err.status === 401) {
        handleExpiredSession();
      } else {
        syncStatus = 'error';
        updateSyncUI();
        if (!silent) showToast(`❌ ${err.message}`);
      }
    } finally {
      isSyncingNow = false;
    }
  }

  function handleExpiredSession() {
    showToast('Сессия истекла — войдите в аккаунт снова');
    const prevKey = activeAccountKey;
    savedAccounts = savedAccounts.filter((a) => a.key !== prevKey);
    activeAccountKey = '';
    currentUser = null;
    currentToken = '';
    saveAccountsStore();
    openAuthScreen({ allowBack: false });
  }

  // --- МИГРАЦИЯ СТАРЫХ ЛОКАЛЬНЫХ ДАННЫХ (ИЗ V1) ---
  function getLegacyLocalData() {
    try {
      const rawSites = localStorage.getItem(LEGACY_KEYS.SITES);
      const rawTags = localStorage.getItem(LEGACY_KEYS.TAGS);
      const rawEntries = localStorage.getItem(LEGACY_KEYS.ENTRIES);
      const rawWorkdays = localStorage.getItem(LEGACY_KEYS.WORKDAYS);

      const legacySites = rawSites ? JSON.parse(rawSites) : [];
      const legacyTags = rawTags ? JSON.parse(rawTags) : [];
      const legacyEntries = rawEntries ? JSON.parse(rawEntries) : [];
      const legacyWorkdays = rawWorkdays ? JSON.parse(rawWorkdays) : {};

      const hasData =
        (Array.isArray(legacySites) && legacySites.length > 0) ||
        (Array.isArray(legacyEntries) && legacyEntries.length > 0) ||
        (legacyWorkdays && Object.keys(legacyWorkdays).length > 0);

      if (!hasData) return null;
      return {
        sites: Array.isArray(legacySites) ? legacySites : [],
        tags: Array.isArray(legacyTags) ? legacyTags : [],
        entries: Array.isArray(legacyEntries) ? legacyEntries : [],
        workdays: legacyWorkdays && typeof legacyWorkdays === 'object' ? legacyWorkdays : {}
      };
    } catch {
      return null;
    }
  }

  function renderLegacyMigrationBanner() {
    const banner = document.getElementById('legacy-migration-banner');
    const desc = document.getElementById('legacy-migration-desc');
    if (!banner || !currentUser) return;

    const alreadyDone = localStorage.getItem(getMigratedKey(currentUser.id)) === '1';
    const legacy = alreadyDone ? null : getLegacyLocalData();

    if (!legacy) {
      banner.classList.add('hidden');
      return;
    }

    if (desc) {
      desc.textContent = `Найдено объектов: ${legacy.sites.length}, записей: ${legacy.entries.length}, рабочих дней: ${Object.keys(legacy.workdays).length}. Перенести их в облако?`;
    }
    banner.classList.remove('hidden');
  }

  async function runLegacyMigration() {
    if (!currentUser) return;
    const legacy = getLegacyLocalData();
    if (!legacy) {
      document.getElementById('legacy-migration-banner')?.classList.add('hidden');
      return;
    }

    try {
      const res = await apiRequest('POST', '/api/import', legacy);
      if (res.bootstrap) {
        applyBootstrapData(res.bootstrap);
      }
      localStorage.setItem(getMigratedKey(currentUser.id), '1');
      document.getElementById('legacy-migration-banner')?.classList.add('hidden');
      renderAll();
      showToast(
        `✅ Перенесено в облако: объектов ${res.importedSites}, записей ${res.importedEntries}`
      );
    } catch (err) {
      showToast(`❌ Ошибка переноса: ${err.message}`);
    }
  }

  // --- ЭКРАН АВТОРИЗАЦИИ И ПЕРЕКЛЮЧЕНИЕ АККАУНТОВ ---
  async function openAuthScreen({ allowBack = false } = {}) {
    authAllowBack = allowBack && Boolean(currentUser);
    document.getElementById('auth-screen')?.classList.remove('hidden');
    document.getElementById('app-shell')?.classList.add('hidden');

    const backBtn = document.getElementById('btn-auth-back');
    if (backBtn) {
      backBtn.classList.toggle('hidden', !authAllowBack);
    }

    const serverInput = document.getElementById('auth-server-url-input');
    if (serverInput) {
      serverInput.value = customServerUrl;
    }

    hideAuthError();
    renderSavedAccountsList('auth-saved-accounts-list', { hideIfEmptyBlockId: 'auth-saved-accounts-block' });

    // Проверяем статус сервера (есть ли уже пользователи)
    try {
      const health = await apiRequest('GET', '/api/health', null, {
        tokenOverride: '',
        serverUrlOverride: customServerUrl
      });
      const hint = document.getElementById('auth-first-admin-hint');
      if (hint) {
        hint.classList.toggle('hidden', Boolean(health.hasUsers));
      }
      if (!health.hasUsers) {
        setAuthMode('register');
      } else {
        setAuthMode('login');
      }
    } catch {
      // Сервер недоступен или ещё не настроен URL
    }
  }

  function showAppShell() {
    document.getElementById('auth-screen')?.classList.add('hidden');
    document.getElementById('app-shell')?.classList.remove('hidden');
  }

  function setAuthMode(mode) {
    authMode = mode;
    const tabLogin = document.getElementById('auth-tab-login');
    const tabReg = document.getElementById('auth-tab-register');
    const nameGroup = document.getElementById('auth-name-group');
    const submitBtn = document.getElementById('btn-auth-submit');
    const passInput = document.getElementById('auth-password-input');

    const isReg = mode === 'register';
    tabLogin?.classList.toggle('active', !isReg);
    tabLogin?.setAttribute('aria-selected', String(!isReg));
    tabReg?.classList.toggle('active', isReg);
    tabReg?.setAttribute('aria-selected', String(isReg));
    nameGroup?.classList.toggle('hidden', !isReg);
    if (submitBtn) {
      submitBtn.textContent = isReg ? 'Создать аккаунт' : 'Войти в аккаунт';
    }
    if (passInput) {
      passInput.setAttribute('autocomplete', isReg ? 'new-password' : 'current-password');
    }
    hideAuthError();
  }

  function showAuthError(msg) {
    const el = document.getElementById('auth-error-box');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  function hideAuthError() {
    const el = document.getElementById('auth-error-box');
    if (!el) return;
    el.textContent = '';
    el.classList.add('hidden');
  }

  async function submitAuthForm(e) {
    e.preventDefault();
    hideAuthError();

    const nameVal = document.getElementById('auth-name-input')?.value.trim() || '';
    const emailVal = document.getElementById('auth-email-input')?.value.trim() || '';
    const passVal = document.getElementById('auth-password-input')?.value || '';
    const submitBtn = document.getElementById('btn-auth-submit');

    if (authMode === 'register' && nameVal.length < 2) {
      showAuthError('Введите имя (минимум 2 символа).');
      return;
    }
    if (!emailVal || !emailVal.includes('@')) {
      showAuthError('Введите корректный email.');
      return;
    }
    if (passVal.length < 6) {
      showAuthError('Пароль должен содержать минимум 6 символов.');
      return;
    }

    if (submitBtn) submitBtn.disabled = true;

    try {
      const endpoint = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const payload =
        authMode === 'register'
          ? { name: nameVal, email: emailVal, password: passVal }
          : { email: emailVal, password: passVal };

      const res = await apiRequest('POST', endpoint, payload, {
        tokenOverride: '',
        serverUrlOverride: customServerUrl
      });

      // Очищаем поле пароля
      const passEl = document.getElementById('auth-password-input');
      if (passEl) passEl.value = '';

      const record = upsertSavedAccount({
        serverUrl: customServerUrl,
        token: res.token,
        user: res.user
      });

      await activateAccount(record.key);
      showToast(
        authMode === 'register'
          ? `✅ Добро пожаловать, ${res.user.name}!`
          : `✅ Вход выполнен: ${res.user.name}`
      );
    } catch (err) {
      showAuthError(err.message || 'Не удалось выполнить вход.');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  async function activateAccount(accountKey) {
    const account = savedAccounts.find((a) => a.key === accountKey);
    if (!account) {
      openAuthScreen({ allowBack: false });
      return;
    }

    if (timerIntervalId) {
      clearInterval(timerIntervalId);
      timerIntervalId = null;
    }

    activeAccountKey = account.key;
    currentUser = account.user;
    currentToken = account.token;
    saveAccountsStore();

    currentFilterSiteId = 'all';
    currentFilterUserId = currentUser.role === 'admin' ? 'all' : currentUser.id;
    reportGroupBy = 'date';

    loadUserCache(currentUser.id);
    showAppShell();
    renderAll();

    if (activeTimer.isRunning) {
      startTimerLoop();
    }

    await syncFromServer({ silent: true });
    renderLegacyMigrationBanner();
  }

  function logoutCurrentAccount() {
    if (!currentUser) return;
    if (!window.confirm(`Выйти из аккаунта «${currentUser.name}» (${currentUser.email}) на этом устройстве?`)) {
      return;
    }

    if (timerIntervalId) {
      clearInterval(timerIntervalId);
      timerIntervalId = null;
    }

    const removedKey = activeAccountKey;
    const removedUserId = currentUser.id;
    savedAccounts = savedAccounts.filter((a) => a.key !== removedKey);
    localStorage.removeItem(getCacheKey(removedUserId));
    localStorage.removeItem(getQueueKey(removedUserId));

    closeAccountModal();

    if (savedAccounts.length > 0) {
      activeAccountKey = savedAccounts[0].key;
      saveAccountsStore();
      activateAccount(savedAccounts[0].key);
      showToast(`Переключено на аккаунт ${savedAccounts[0].user.name}`);
    } else {
      activeAccountKey = '';
      currentUser = null;
      currentToken = '';
      saveAccountsStore();
      openAuthScreen({ allowBack: false });
      showToast('Вы вышли из аккаунта');
    }
  }

  function renderSavedAccountsList(containerId, { hideIfEmptyBlockId } = {}) {
    const container = document.getElementById(containerId);
    if (!container) return;

    if (hideIfEmptyBlockId) {
      const block = document.getElementById(hideIfEmptyBlockId);
      if (block) block.classList.toggle('hidden', savedAccounts.length === 0);
    }

    if (savedAccounts.length === 0) {
      container.innerHTML = `<div class="empty-hint-box">Нет сохранённых аккаунтов.</div>`;
      return;
    }

    container.innerHTML = savedAccounts
      .map((acc) => {
        const isCurrent = acc.key === activeAccountKey && Boolean(currentUser);
        const roleLabel = acc.user.role === 'admin' ? '👑 Руководитель' : '👷 Сотрудник';
        return `
          <div class="saved-account-item ${isCurrent ? 'active' : ''}" data-account-key="${escapeHtml(acc.key)}">
            <div class="saved-account-main">
              <div class="saved-account-avatar">${escapeHtml(getInitials(acc.user.name))}</div>
              <div class="saved-account-meta">
                <div class="saved-account-name">${escapeHtml(acc.user.name)}</div>
                <div class="saved-account-email">${escapeHtml(acc.user.email)} • ${roleLabel}</div>
              </div>
            </div>
            <div class="saved-account-right">
              ${isCurrent ? '<span class="role-badge admin">Активен</span>' : '<span class="subtle-count">Войти →</span>'}
              ${
                !isCurrent
                  ? `<button type="button" class="btn-remove-saved" data-remove-key="${escapeHtml(acc.key)}" title="Убрать аккаунт с устройства">✕</button>`
                  : ''
              }
            </div>
          </div>
        `;
      })
      .join('');

    container.querySelectorAll('.saved-account-item').forEach((item) => {
      item.addEventListener('click', (ev) => {
        if (ev.target.closest('.btn-remove-saved')) return;
        const key = item.getAttribute('data-account-key');
        if (!key) return;
        closeAccountModal();
        if (key === activeAccountKey && currentUser) {
          showAppShell();
          return;
        }
        activateAccount(key);
        const found = savedAccounts.find((a) => a.key === key);
        if (found) showToast(`👤 Аккаунт: ${found.user.name}`);
      });
    });

    container.querySelectorAll('.btn-remove-saved').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const key = btn.getAttribute('data-remove-key');
        const acc = savedAccounts.find((a) => a.key === key);
        if (!acc) return;
        if (window.confirm(`Убрать аккаунт «${acc.user.name}» с этого устройства?`)) {
          savedAccounts = savedAccounts.filter((a) => a.key !== key);
          localStorage.removeItem(getCacheKey(acc.user.id));
          localStorage.removeItem(getQueueKey(acc.user.id));
          saveAccountsStore();
          renderSavedAccountsList('auth-saved-accounts-list', { hideIfEmptyBlockId: 'auth-saved-accounts-block' });
          renderSavedAccountsList('modal-saved-accounts-list');
          renderSavedAccountsList('team-saved-accounts-list');
        }
      });
    });
  }

  function openAccountModal() {
    renderSavedAccountsList('modal-saved-accounts-list');
    document.getElementById('account-modal')?.classList.remove('hidden');
  }

  function closeAccountModal() {
    document.getElementById('account-modal')?.classList.add('hidden');
  }

  function openProfileModal() {
    if (!currentUser) return;
    closeAccountModal();
    document.getElementById('profile-name-input').value = currentUser.name || '';
    document.getElementById('profile-current-password').value = '';
    document.getElementById('profile-new-password').value = '';
    document.getElementById('profile-modal')?.classList.remove('hidden');
  }

  function closeProfileModal() {
    document.getElementById('profile-modal')?.classList.add('hidden');
  }

  async function saveProfileModal() {
    if (!currentUser) return;
    const name = document.getElementById('profile-name-input')?.value.trim() || '';
    const currentPassword = document.getElementById('profile-current-password')?.value || '';
    const newPassword = document.getElementById('profile-new-password')?.value || '';

    if (name.length < 2) {
      showToast('Имя должно содержать минимум 2 символа');
      return;
    }
    if (newPassword && newPassword.length < 6) {
      showToast('Новый пароль должен быть не короче 6 символов');
      return;
    }

    try {
      const payload = { name };
      if (newPassword) {
        payload.currentPassword = currentPassword;
        payload.newPassword = newPassword;
      }
      const res = await apiRequest('PATCH', '/api/auth/me', payload);
      if (res.user) {
        currentUser = res.user;
        upsertSavedAccount({
          serverUrl: getActiveServerUrl(),
          token: currentToken,
          user: res.user
        });
      }
      closeProfileModal();
      renderAll();
      showToast('✅ Профиль обновлён');
    } catch (err) {
      showToast(`❌ ${err.message}`);
    }
  }

  // --- ШАПКА И РАБОЧИЙ ДЕНЬ С ДОРОГОЙ ---
  function updateHeader() {
    const now = new Date();
    const dateLabel = document.getElementById('header-date-label');
    if (dateLabel) {
      dateLabel.textContent = now.toLocaleDateString('ru-RU', {
        weekday: 'short',
        day: 'numeric',
        month: 'long'
      });
    }

    const todayISO = getTodayISO();
    const todayWorkday = workdays[todayISO];
    const todayMins = todayWorkday ? Number(todayWorkday.durationMins) || 0 : 0;

    const todayTotalEl = document.getElementById('header-today-total');
    if (todayTotalEl) {
      todayTotalEl.textContent = formatDurationClock(todayMins);
    }

    const initialsEl = document.getElementById('header-account-initials');
    if (initialsEl && currentUser) {
      initialsEl.textContent = getInitials(currentUser.name);
    }

    updateSyncUI();
  }

  function getActiveWorkdayDateISO() {
    return document.getElementById('manual-date-input')?.value || getTodayISO();
  }

  function getWorkdaysForUser(userId) {
    if (!userId) return workdays;
    if (currentUser && userId === currentUser.id) return workdays;
    return workdaysByUser[userId] || {};
  }

  // --- ГЕОКОДИНГ, МАРШРУТ И РАСЧЁТ КИЛОМЕТРОВ ---
  function formatKm(km) {
    const num = Number(km);
    if (!Number.isFinite(num) || num <= 0) return '0 км';
    const rounded = Math.round(num * 10) / 10;
    return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} км`;
  }

  async function geocodeAddress(address) {
    const q = String(address || '').trim();
    if (!q) return null;

    // 1. OpenStreetMap Nominatim
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data) && data.length > 0) {
          const lat = parseFloat(data[0].lat);
          const lon = parseFloat(data[0].lon);
          if (Number.isFinite(lat) && Number.isFinite(lon)) {
            return { lat, lon, displayName: data[0].display_name || q };
          }
        }
      }
    } catch {
      // fallback below
    }

    // 2. Fallback: Photon (OpenStreetMap)
    try {
      const url = `https://photon.komoot.io/api/?limit=1&q=${encodeURIComponent(q)}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (res.ok) {
        const data = await res.json();
        const feat = data?.features?.[0];
        if (feat?.geometry?.coordinates?.length >= 2) {
          const lon = Number(feat.geometry.coordinates[0]);
          const lat = Number(feat.geometry.coordinates[1]);
          if (Number.isFinite(lat) && Number.isFinite(lon)) {
            return { lat, lon, displayName: feat.properties?.name || q };
          }
        }
      }
    } catch {
      // offline or blocked
    }

    return null;
  }

  async function fetchDrivingRouteOSRM(waypoints) {
    const compact = [];
    for (const wp of waypoints) {
      const prev = compact[compact.length - 1];
      if (
        prev &&
        Math.abs(prev.lat - wp.lat) < 0.0001 &&
        Math.abs(prev.lon - wp.lon) < 0.0001
      ) {
        continue;
      }
      compact.push(wp);
    }

    if (compact.length < 2) {
      return { km: 0, summary: 'Недостаточно разных точек с адресами для маршрута (нужно минимум 2).' };
    }

    const coordsStr = compact.map((wp) => `${wp.lon},${wp.lat}`).join(';');
    const url = `https://router.project-osrm.org/route/v1/driving/${coordsStr}?overview=false`;
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error('OSRM error');
    }
    const data = await res.json();
    const route = data?.routes?.[0];
    if (!route || typeof route.distance !== 'number') {
      throw new Error('No route found');
    }

    const totalKm = Math.round((route.distance / 1000) * 10) / 10;
    const legs = Array.isArray(route.legs) ? route.legs : [];
    const parts = [compact[0].name];
    for (let i = 0; i < legs.length && i + 1 < compact.length; i++) {
      const legKm = Math.round(((legs[i].distance || 0) / 1000) * 10) / 10;
      parts.push(`→ ${compact[i + 1].name} (${legKm} км)`);
    }

    return {
      km: totalKm,
      summary: parts.join(' ')
    };
  }

  function getOrderedDayEntries(dateISO, userId) {
    const uid = userId || currentUser?.id;
    return entries
      .filter((e) => e.date === dateISO && (!uid || e.userId === uid))
      .sort((a, b) => {
        const oa = typeof a.sortOrder === 'number' ? a.sortOrder : a.createdAt || 0;
        const ob = typeof b.sortOrder === 'number' ? b.sortOrder : b.createdAt || 0;
        return oa - ob;
      });
  }

  function moveEntryOrder(entryId, direction) {
    const target = entries.find((e) => e.id === entryId);
    if (!target) return;
    const dayList = getOrderedDayEntries(target.date, target.userId);
    const idx = dayList.findIndex((e) => e.id === entryId);
    const swapIdx = idx + direction;
    if (idx === -1 || swapIdx < 0 || swapIdx >= dayList.length) return;

    dayList.forEach((item, i) => {
      item.sortOrder = i + 1;
    });
    const tmp = dayList[idx].sortOrder;
    dayList[idx].sortOrder = dayList[swapIdx].sortOrder;
    dayList[swapIdx].sortOrder = tmp;

    const newOrderedIds = [...dayList]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((item) => item.id);

    saveUserCache();
    renderAll();
    mutateServer('PUT', '/api/entries/reorder', { orderedIds: newOrderedIds });
  }

  async function calculateDayKilometers(dateISO) {
    if (!currentUser) return;
    const btn = document.getElementById('btn-calc-workday-km');
    const prevText = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ Считаю...';
    }

    try {
      const dayEntries = getOrderedDayEntries(dateISO, currentUser.id);
      if (dayEntries.length === 0) {
        showToast('Сначала добавьте хотя бы один объект за этот день');
        return;
      }

      const waypoints = [];
      const missingAddresses = [];

      for (const entry of dayEntries) {
        const site = sites.find((s) => s.id === entry.siteId);
        if (!site) continue;

        const addrQuery = (site.address || '').trim();
        if (typeof site.lat !== 'number' || typeof site.lon !== 'number') {
          if (addrQuery) {
            const geo = await geocodeAddress(addrQuery);
            if (geo) {
              site.lat = geo.lat;
              site.lon = geo.lon;
              saveUserCache();
              mutateServer('PATCH', `/api/sites/${encodeURIComponent(site.id)}`, {
                lat: site.lat,
                lon: site.lon
              });
            }
          }
        }

        if (typeof site.lat === 'number' && typeof site.lon === 'number') {
          waypoints.push({ name: site.name, lat: site.lat, lon: site.lon });
        } else if (!missingAddresses.includes(site.name)) {
          missingAddresses.push(site.name);
        }
      }

      if (waypoints.length < 2) {
        if (missingAddresses.length > 0) {
          showToast(`Укажите адрес на вкладке «Объекты» для: ${missingAddresses.join(', ')}`);
        } else {
          showToast('Нужно минимум 2 разных объекта с адресами за день');
        }
        return;
      }

      const result = await fetchDrivingRouteOSRM(waypoints);
      const startTime =
        document.getElementById('workday-start-time')?.value ||
        workdays[dateISO]?.startTime ||
        '07:00';
      const endTime =
        document.getElementById('workday-end-time')?.value ||
        workdays[dateISO]?.endTime ||
        '15:30';
      const existingDuration =
        workdays[dateISO]?.durationMins || calcMinutesBetweenTimes(startTime, endTime);

      const wd = {
        startTime,
        endTime,
        durationMins: existingDuration,
        km: result.km,
        routeSummary: result.summary
      };
      workdays[dateISO] = wd;
      if (!workdaysByUser[currentUser.id]) workdaysByUser[currentUser.id] = {};
      workdaysByUser[currentUser.id][dateISO] = wd;
      saveUserCache();
      renderAll();
      mutateServer('PUT', `/api/workdays/${dateISO}`, { ...wd, userId: currentUser.id });

      if (missingAddresses.length > 0) {
        showToast(`🗺️ ${formatKm(result.km)} (без адреса пропущены: ${missingAddresses.join(', ')})`);
      } else {
        showToast(`🗺️ Посчитано по дорогам: ${formatKm(result.km)}`);
      }
    } catch {
      showToast('❌ Не удалось рассчитать маршрут (проверьте интернет или введите км вручную)');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = prevText || '🗺️ Посчитать км';
      }
    }
  }

  function renderWorkdayCard() {
    const dateISO = getActiveWorkdayDateISO();
    const dateSubEl = document.getElementById('workday-date-label');
    const badgeEl = document.getElementById('workday-total-badge');
    const startInput = document.getElementById('workday-start-time');
    const endInput = document.getElementById('workday-end-time');
    const kmInput = document.getElementById('workday-km-input');
    const routeSummaryEl = document.getElementById('workday-route-summary');
    const clearBtn = document.getElementById('btn-clear-workday');

    if (dateSubEl) {
      dateSubEl.textContent = formatRussianDateTitle(dateISO);
    }

    const saved = workdays[dateISO];
    if (saved && (saved.durationMins > 0 || saved.km > 0)) {
      if (startInput && document.activeElement !== startInput) startInput.value = saved.startTime || '07:00';
      if (endInput && document.activeElement !== endInput) endInput.value = saved.endTime || '15:30';
      if (kmInput && document.activeElement !== kmInput) {
        kmInput.value = saved.km > 0 ? String(saved.km) : '';
      }
      const kmSuffix = saved.km > 0 ? ` • ${formatKm(saved.km)}` : '';
      if (badgeEl) badgeEl.textContent = `${formatDurationHuman(saved.durationMins)}${kmSuffix}`;
      if (routeSummaryEl) {
        if (saved.routeSummary) {
          routeSummaryEl.textContent = `Маршрут: ${saved.routeSummary}`;
          routeSummaryEl.classList.remove('hidden');
        } else {
          routeSummaryEl.classList.add('hidden');
        }
      }
      clearBtn?.classList.remove('hidden');
    } else {
      const s = startInput?.value || '07:00';
      const e = endInput?.value || '15:30';
      const previewMins = calcMinutesBetweenTimes(s, e);
      if (kmInput && document.activeElement !== kmInput) kmInput.value = '';
      if (badgeEl) badgeEl.textContent = `Не указано (${formatDurationHuman(previewMins)})`;
      routeSummaryEl?.classList.add('hidden');
      clearBtn?.classList.add('hidden');
    }
  }

  function saveWorkdayForActiveDate() {
    if (!currentUser) return;
    const dateISO = getActiveWorkdayDateISO();
    const startTime = document.getElementById('workday-start-time')?.value || '';
    const endTime = document.getElementById('workday-end-time')?.value || '';
    const durationMins = calcMinutesBetweenTimes(startTime, endTime);
    const kmRaw = parseFloat(String(document.getElementById('workday-km-input')?.value || '').replace(',', '.'));
    const km = Number.isFinite(kmRaw) && kmRaw > 0 ? Math.round(kmRaw * 10) / 10 : 0;

    if (durationMins <= 0 && km <= 0) {
      showToast('Укажите время рабочего дня или пробег');
      return;
    }

    const wd = {
      startTime,
      endTime,
      durationMins,
      km,
      routeSummary: workdays[dateISO]?.routeSummary || ''
    };
    workdays[dateISO] = wd;
    if (!workdaysByUser[currentUser.id]) workdaysByUser[currentUser.id] = {};
    workdaysByUser[currentUser.id][dateISO] = wd;
    saveUserCache();
    renderAll();

    mutateServer('PUT', `/api/workdays/${dateISO}`, { ...wd, userId: currentUser.id });
    const kmPart = km > 0 ? `, ${formatKm(km)}` : '';
    showToast(`✅ День сохранён (${formatRussianDateTitle(dateISO)}): ${formatDurationHuman(durationMins)}${kmPart}`);
  }

  function clearWorkdayForActiveDate() {
    if (!currentUser) return;
    const dateISO = getActiveWorkdayDateISO();
    if (workdays[dateISO]) {
      delete workdays[dateISO];
      if (workdaysByUser[currentUser.id]) delete workdaysByUser[currentUser.id][dateISO];
      saveUserCache();
      renderAll();
      mutateServer('DELETE', `/api/workdays/${dateISO}?userId=${encodeURIComponent(currentUser.id)}`);
      showToast('Данные рабочего дня очищены');
    }
  }

  function promptEditWorkdayForDate(dateISO, targetUserId) {
    if (!currentUser) return;
    const uid = targetUserId || currentUser.id;
    const userWorkdays = getWorkdaysForUser(uid);
    const existing = userWorkdays[dateISO];
    const defaultVal =
      existing && existing.startTime && existing.endTime
        ? `${existing.startTime}-${existing.endTime}`
        : '07:00-15:30';

    const ownerName =
      uid === currentUser.id
        ? ''
        : ` (${getUserNameById(uid)})`;

    const input = window.prompt(
      `Общее время рабочего дня с дорогой (${formatRussianDateTitle(dateISO)})${ownerName}\nВведите интервал ЧЧ:ММ-ЧЧ:ММ (или оставьте пустым для удаления):`,
      defaultVal
    );
    if (input === null) return;

    const trimmed = input.trim();
    if (!trimmed) {
      if (uid === currentUser.id) delete workdays[dateISO];
      if (workdaysByUser[uid]) delete workdaysByUser[uid][dateISO];
      saveUserCache();
      renderAll();
      mutateServer('DELETE', `/api/workdays/${dateISO}?userId=${encodeURIComponent(uid)}`);
      showToast('Время рабочего дня удалено');
      return;
    }

    const match = trimmed.match(/^(\d{1,2}:\d{2})\s*[-–—\s]\s*(\d{1,2}:\d{2})$/);
    if (!match) {
      showToast('Формат: 07:00-15:30');
      return;
    }

    const padTime = (t) => {
      const [h, m] = t.split(':').map(Number);
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    };

    const startTime = padTime(match[1]);
    const endTime = padTime(match[2]);
    const durationMins = calcMinutesBetweenTimes(startTime, endTime);

    if (durationMins <= 0) {
      showToast('Некорректный интервал времени');
      return;
    }

    const kmPrompt = window.prompt(
      'Пробег за день в км (необязательно):',
      existing?.km > 0 ? String(existing.km) : ''
    );
    const kmParsed = kmPrompt !== null ? parseFloat(kmPrompt.replace(',', '.')) : existing?.km;
    const km = Number.isFinite(kmParsed) && kmParsed > 0 ? Math.round(kmParsed * 10) / 10 : 0;

    const wd = {
      startTime,
      endTime,
      durationMins,
      km,
      routeSummary: existing?.routeSummary || ''
    };
    if (uid === currentUser.id) workdays[dateISO] = wd;
    if (!workdaysByUser[uid]) workdaysByUser[uid] = {};
    workdaysByUser[uid][dateISO] = wd;
    saveUserCache();
    renderAll();

    mutateServer('PUT', `/api/workdays/${dateISO}`, { ...wd, userId: uid });
    showToast(`✅ День с дорогой: ${formatDurationHuman(durationMins)}${km > 0 ? ` • ${formatKm(km)}` : ''}`);
  }

  // --- ОБЪЕКТЫ И ТЕГИ ---
  function getSiteNameById(siteId, fallbackName) {
    const found = sites.find((s) => s.id === siteId);
    return found ? found.name : fallbackName || 'Без названия';
  }

  function getUserNameById(userId, fallbackName) {
    if (currentUser && userId === currentUser.id) return currentUser.name;
    const found = teamUsers.find((u) => u.id === userId);
    return found ? found.name : fallbackName || 'Сотрудник';
  }

  function renderQuickSiteChips() {
    const container = document.getElementById('quick-site-chips');
    if (!container) return;

    if (sites.length === 0) {
      container.innerHTML = `
        <div class="empty-hint-box">
          Список объектов пока пуст. Нажмите <strong>«+ Новый объект»</strong> выше, чтобы добавить первый строительный объект.
        </div>
      `;
      return;
    }

    const sortedSites = [...sites].sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));

    container.innerHTML = sortedSites
      .map((site) => {
        const isActive = site.id === selectedSiteId;
        return `
          <button type="button" class="site-chip ${isActive ? 'active' : ''}" data-site-id="${escapeHtml(site.id)}">
            <span>🏗️</span>
            <span>${escapeHtml(site.name)}</span>
          </button>
        `;
      })
      .join('');

    container.querySelectorAll('.site-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedSiteId = btn.getAttribute('data-site-id');
        if (activeTimer.isRunning) {
          saveActiveTimer();
          updateTimerUI();
        }
        renderQuickSiteChips();
      });
    });
  }

  function renderWorkTags() {
    const container = document.getElementById('work-tags-container');
    if (!container) return;

    if (tags.length === 0) {
      container.innerHTML = `<p class="card-desc">Шаблоны не добавлены.</p>`;
      return;
    }

    container.innerHTML = tags
      .map((tag) => {
        const isActive = selectedTags.includes(tag);
        return `
          <button type="button" class="work-tag ${isActive ? 'active' : ''}" data-tag="${escapeHtml(tag)}">
            ${isActive ? '✓ ' : ''}${escapeHtml(tag)}
          </button>
        `;
      })
      .join('');

    container.querySelectorAll('.work-tag').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tag = btn.getAttribute('data-tag');
        if (selectedTags.includes(tag)) {
          selectedTags = selectedTags.filter((t) => t !== tag);
        } else {
          selectedTags.push(tag);
        }
        if (activeTimer.isRunning) {
          saveActiveTimer();
        }
        renderWorkTags();
      });
    });
  }

  function touchSiteLastUsed(siteId) {
    const site = sites.find((s) => s.id === siteId);
    if (site) {
      site.lastUsedAt = Date.now();
      saveUserCache();
    }
  }

  // --- ЖИВОЙ ТАЙМЕР ---
  function saveActiveTimer() {
    activeTimer.selectedSiteId = selectedSiteId;
    activeTimer.selectedTags = [...selectedTags];
    const noteEl = document.getElementById('work-note-input');
    if (noteEl) activeTimer.note = noteEl.value;
    saveUserCache();
    mutateServer('PUT', '/api/timer', activeTimer);
  }

  function startTimer() {
    if (!selectedSiteId && sites.length === 0) {
      const newSiteBox = document.getElementById('inline-new-site-box');
      if (newSiteBox) newSiteBox.classList.remove('hidden');
      document.getElementById('new-site-name-input')?.focus();
      showToast('Сначала укажите название объекта');
      return;
    }

    if (!selectedSiteId && sites.length > 0) {
      selectedSiteId = sites[0].id;
    }

    activeTimer.isRunning = true;
    activeTimer.startTimestamp = Date.now();
    touchSiteLastUsed(selectedSiteId);
    saveActiveTimer();

    startTimerLoop();
    updateTimerUI();
    showToast('⏱ Таймер запущен! Удачной работы на объекте');
  }

  function startTimerLoop() {
    if (timerIntervalId) clearInterval(timerIntervalId);
    if (!activeTimer.isRunning || !activeTimer.startTimestamp) return;

    const tick = () => {
      if (!activeTimer.isRunning || !activeTimer.startTimestamp) return;
      const elapsed = Date.now() - activeTimer.startTimestamp;
      const formatted = formatElapsedHMS(elapsed);

      const digitsEl = document.getElementById('timer-digits');
      if (digitsEl) digitsEl.textContent = formatted;

      const floatingClockEl = document.getElementById('floating-timer-clock');
      if (floatingClockEl) floatingClockEl.textContent = formatted;
    };

    tick();
    timerIntervalId = setInterval(tick, 1000);
  }

  function updateTimerUI() {
    const displayBox = document.getElementById('timer-display-box');
    const badge = document.getElementById('timer-status-badge');
    const meta = document.getElementById('timer-meta');
    const startLabel = document.getElementById('timer-start-label');
    const btnStart = document.getElementById('btn-start-timer');
    const runningActions = document.getElementById('timer-running-actions');
    const floatingBar = document.getElementById('floating-timer-bar');
    const floatingSite = document.getElementById('floating-timer-site');
    const digitsEl = document.getElementById('timer-digits');

    const activeTab = document.querySelector('.tab-view.active');
    const isOnWorkTab = activeTab && activeTab.id === 'view-work';

    if (activeTimer.isRunning && activeTimer.startTimestamp) {
      displayBox?.classList.add('running');
      if (badge) {
        badge.textContent = 'Идёт запись на объекте';
        badge.classList.add('running');
      }
      meta?.classList.remove('hidden');
      if (startLabel) {
        startLabel.textContent = formatTimeHHMM(new Date(activeTimer.startTimestamp));
      }
      btnStart?.classList.add('hidden');
      runningActions?.classList.remove('hidden');

      if (floatingSite) {
        floatingSite.textContent = getSiteNameById(selectedSiteId, 'Объект не выбран');
      }

      if (!isOnWorkTab || currentWorkMode !== 'timer') {
        floatingBar?.classList.remove('hidden');
      } else {
        floatingBar?.classList.add('hidden');
      }
    } else {
      displayBox?.classList.remove('running');
      if (badge) {
        badge.textContent = 'Ожидание старта';
        badge.classList.remove('running');
      }
      meta?.classList.add('hidden');
      document.getElementById('timer-start-adjust-box')?.classList.add('hidden');
      btnStart?.classList.remove('hidden');
      runningActions?.classList.add('hidden');
      floatingBar?.classList.add('hidden');
      if (digitsEl) digitsEl.textContent = '00:00:00';
    }
  }

  function roundUpToHalfHour(mins) {
    const raw = Math.max(1, Math.ceil(Number(mins) || 0));
    return Math.ceil(raw / 30) * 30;
  }

  function openStopTimerModal() {
    if (!activeTimer.isRunning || !activeTimer.startTimestamp) return;

    const startDate = new Date(activeTimer.startTimestamp);
    const endDate = new Date();
    const diffMs = Math.max(60000, endDate.getTime() - startDate.getTime());
    const rawMins = Math.ceil(diffMs / 60000);
    const totalMins = roundUpToHalfHour(rawMins);

    const noteEl = document.getElementById('work-note-input');
    const currentNote = noteEl ? noteEl.value.trim() : activeTimer.note;

    openEntryModal({
      mode: 'finish-timer',
      id: '',
      userId: currentUser?.id || '',
      siteId: selectedSiteId || (sites[0] ? sites[0].id : ''),
      date: formatDateISO(startDate),
      startTime: formatTimeHHMM(startDate),
      endTime: formatTimeHHMM(endDate),
      durationMins: totalMins,
      tags: [...selectedTags],
      note: currentNote
    });
  }

  function resetActiveTimer() {
    if (timerIntervalId) {
      clearInterval(timerIntervalId);
      timerIntervalId = null;
    }
    activeTimer = {
      isRunning: false,
      startTimestamp: null,
      selectedSiteId,
      selectedTags: [],
      note: ''
    };
    saveUserCache();
    mutateServer('DELETE', '/api/timer');
    updateTimerUI();
  }

  // --- РУЧНОЙ ВВОД ВЫЕЗДА ---
  function updateManualIntervalCalc() {
    const startVal = document.getElementById('manual-start-time')?.value;
    const endVal = document.getElementById('manual-end-time')?.value;
    const hintEl = document.getElementById('interval-calc-hint');
    if (!hintEl) return;

    const mins = calcMinutesBetweenTimes(startVal, endVal);
    hintEl.innerHTML = `Итого: <strong>${formatDurationClock(mins)}</strong> (${formatDecimalHours(mins)} ч)`;
  }

  function saveManualEntry() {
    if (!currentUser) return;
    if (!selectedSiteId) {
      const newSiteBox = document.getElementById('inline-new-site-box');
      if (newSiteBox) newSiteBox.classList.remove('hidden');
      document.getElementById('new-site-name-input')?.focus();
      showToast('Выберите или добавьте объект');
      return;
    }

    const dateVal = document.getElementById('manual-date-input')?.value || getTodayISO();
    let durationMins = 0;
    let startTime = '';
    let endTime = '';

    if (manualSubMode === 'duration') {
      const h = parseInt(document.getElementById('manual-hours-input')?.value || '0', 10) || 0;
      const m = parseInt(document.getElementById('manual-mins-input')?.value || '0', 10) || 0;
      durationMins = h * 60 + m;
    } else {
      startTime = document.getElementById('manual-start-time')?.value || '';
      endTime = document.getElementById('manual-end-time')?.value || '';
      durationMins = calcMinutesBetweenTimes(startTime, endTime);
    }

    if (durationMins <= 0) {
      showToast('Укажите время больше 0 минут');
      return;
    }

    const noteVal = document.getElementById('work-note-input')?.value.trim() || '';
    const siteName = getSiteNameById(selectedSiteId);

    const newEntry = {
      id: generateId(),
      userId: currentUser.id,
      userName: currentUser.name,
      userEmail: currentUser.email,
      siteId: selectedSiteId,
      siteName,
      date: dateVal,
      startTime,
      endTime,
      durationMins,
      tags: [...selectedTags],
      note: noteVal,
      createdAt: Date.now()
    };

    entries.unshift(newEntry);
    touchSiteLastUsed(selectedSiteId);
    saveUserCache();

    selectedTags = [];
    const noteInput = document.getElementById('work-note-input');
    if (noteInput) noteInput.value = '';

    renderAll();
    mutateServer('POST', '/api/entries', newEntry);
    showToast(`✅ Записано: ${siteName} (${formatDurationHuman(durationMins)})`);
  }

  // --- СПИСОК МОИХ ВЫЕЗДОВ ЗА ВЫБРАННЫЙ ДЕНЬ (НА ГЛАВНОЙ) ---
  function renderTodayEntries() {
    if (!currentUser) return;
    const activeDateISO = getActiveWorkdayDateISO();
    const dayList = getOrderedDayEntries(activeDateISO, currentUser.id);

    const headingEl = document.querySelector('#view-work .today-section .section-heading');
    if (headingEl) {
      headingEl.textContent =
        activeDateISO === getTodayISO()
          ? 'Мои объекты за сегодня'
          : `Мои объекты за ${formatRussianDateTitle(activeDateISO)}`;
    }

    const countEl = document.getElementById('today-entries-count');
    if (countEl) {
      countEl.textContent = `${dayList.length} ${pluralize(dayList.length, 'выезд', 'выезда', 'выездов')}`;
    }

    const container = document.getElementById('today-entries-list');
    if (!container) return;

    if (dayList.length === 0) {
      container.innerHTML = `
        <div class="empty-hint-box">
          За выбранный день записей пока нет. Запустите таймер по приезду на объект или добавьте выезд вручную.
        </div>
      `;
      return;
    }

    const allowReorder = dayList.length > 1;
    container.innerHTML = dayList
      .map((entry, idx) =>
        renderEntryCardHTML(entry, {
          showOwner: false,
          allowReorder,
          isFirst: idx === 0,
          isLast: idx === dayList.length - 1,
          orderNum: idx + 1
        })
      )
      .join('');
    bindEntryCardActions(container);
  }

  function renderEntryCardHTML(entry, { showOwner = false, allowReorder = false, isFirst = false, isLast = false, orderNum = 0 } = {}) {
    const siteTitle = getSiteNameById(entry.siteId, entry.siteName);
    const numPrefix = allowReorder ? `${orderNum}. ` : '';
    const ownerBadge = showOwner
      ? `<div class="entry-owner-badge">👤 ${escapeHtml(getUserNameById(entry.userId, entry.userName))}</div>`
      : '';

    const timeRange =
      entry.startTime && entry.endTime
        ? `<div class="entry-time-range">🕒 ${escapeHtml(entry.startTime)} — ${escapeHtml(entry.endTime)}</div>`
        : '';

    const tagsHTML =
      Array.isArray(entry.tags) && entry.tags.length > 0
        ? `<div class="entry-tags-row">${entry.tags
            .map((t) => `<span class="entry-tag-pill">${escapeHtml(t)}</span>`)
            .join('')}</div>`
        : '';

    const noteHTML = entry.note
      ? `<div class="entry-note">${escapeHtml(entry.note)}</div>`
      : '';

    const reorderButtons = allowReorder
      ? `
        <button type="button" class="btn-entry-action btn-order-move move-up" data-id="${escapeHtml(entry.id)}" ${isFirst ? 'disabled' : ''} title="Поднять выше в маршруте">↑</button>
        <button type="button" class="btn-entry-action btn-order-move move-down" data-id="${escapeHtml(entry.id)}" ${isLast ? 'disabled' : ''} title="Опустить ниже в маршруте">↓</button>
      `
      : '';

    return `
      <article class="entry-card" data-entry-id="${escapeHtml(entry.id)}">
        <div class="entry-top">
          <div>
            ${ownerBadge}
            <div class="entry-site-title">${numPrefix}🏗️ ${escapeHtml(siteTitle)}</div>
            ${timeRange}
          </div>
          <span class="entry-duration-badge">${formatDurationHuman(entry.durationMins)}</span>
        </div>
        ${tagsHTML}
        ${noteHTML}
        <div class="entry-actions">
          ${reorderButtons}
          <button type="button" class="btn-entry-action edit" data-id="${escapeHtml(entry.id)}">✏️ Изменить</button>
          <button type="button" class="btn-entry-action delete" data-id="${escapeHtml(entry.id)}">🗑 Удалить</button>
        </div>
      </article>
    `;
  }

  function bindEntryCardActions(container) {
    container.querySelectorAll('.btn-entry-action.move-up').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        if (id) moveEntryOrder(id, -1);
      });
    });

    container.querySelectorAll('.btn-entry-action.move-down').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        if (id) moveEntryOrder(id, 1);
      });
    });

    container.querySelectorAll('.btn-entry-action.edit').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        const entry = entries.find((e) => e.id === id);
        if (!entry) return;
        openEntryModal({
          mode: 'edit',
          id: entry.id,
          userId: entry.userId,
          userName: getUserNameById(entry.userId, entry.userName),
          siteId: entry.siteId,
          date: entry.date,
          startTime: entry.startTime || '',
          endTime: entry.endTime || '',
          durationMins: entry.durationMins,
          tags: Array.isArray(entry.tags) ? [...entry.tags] : [],
          note: entry.note || ''
        });
      });
    });

    container.querySelectorAll('.btn-entry-action.delete').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        const entry = entries.find((e) => e.id === id);
        if (!entry) return;
        const siteTitle = getSiteNameById(entry.siteId, entry.siteName);
        if (window.confirm(`Удалить запись по объекту «${siteTitle}» (${formatDurationHuman(entry.durationMins)})?`)) {
          entries = entries.filter((e) => e.id !== id);
          saveUserCache();
          renderAll();
          mutateServer('DELETE', `/api/entries/${encodeURIComponent(id)}`);
          showToast('🗑 Запись удалена');
        }
      });
    });
  }

  // --- МОДАЛЬНОЕ ОКНО СОХРАНЕНИЯ ТАЙМЕРА / РЕДАКТИРОВАНИЯ ЗАПИСИ ---
  function openEntryModal(data) {
    modalMode = data.mode;
    modalSelectedTags = [...(data.tags || [])];

    const modal = document.getElementById('entry-modal');
    const titleEl = document.getElementById('modal-title');
    if (titleEl) {
      titleEl.textContent =
        data.mode === 'finish-timer' ? 'Завершение работы на объекте' : 'Редактирование записи';
    }

    const ownerBanner = document.getElementById('modal-entry-owner-banner');
    if (ownerBanner) {
      if (data.userId && currentUser && data.userId !== currentUser.id) {
        ownerBanner.textContent = `👤 Запись сотрудника: ${data.userName || getUserNameById(data.userId)}`;
        ownerBanner.classList.remove('hidden');
      } else {
        ownerBanner.classList.add('hidden');
      }
    }

    document.getElementById('modal-entry-id').value = data.id || '';

    const siteSelect = document.getElementById('modal-site-select');
    if (siteSelect) {
      siteSelect.innerHTML = sites
        .map(
          (s) =>
            `<option value="${escapeHtml(s.id)}" ${s.id === data.siteId ? 'selected' : ''}>${escapeHtml(s.name)}</option>`
        )
        .join('');
    }

    document.getElementById('modal-date-input').value = data.date || getTodayISO();
    document.getElementById('modal-start-time').value = data.startTime || '';
    document.getElementById('modal-end-time').value = data.endTime || '';

    const mins = Math.max(1, Math.round(Number(data.durationMins) || 0));
    document.getElementById('modal-hours-input').value = Math.floor(mins / 60);
    document.getElementById('modal-mins-input').value = mins % 60;
    document.getElementById('modal-note-input').value = data.note || '';

    renderModalTags();
    modal?.classList.remove('hidden');
  }

  function renderModalTags() {
    const container = document.getElementById('modal-tags-container');
    if (!container) return;

    container.innerHTML = tags
      .map((tag) => {
        const isActive = modalSelectedTags.includes(tag);
        return `
          <button type="button" class="work-tag ${isActive ? 'active' : ''}" data-tag="${escapeHtml(tag)}">
            ${isActive ? '✓ ' : ''}${escapeHtml(tag)}
          </button>
        `;
      })
      .join('');

    container.querySelectorAll('.work-tag').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tag = btn.getAttribute('data-tag');
        if (modalSelectedTags.includes(tag)) {
          modalSelectedTags = modalSelectedTags.filter((t) => t !== tag);
        } else {
          modalSelectedTags.push(tag);
        }
        renderModalTags();
      });
    });
  }

  function closeEntryModal() {
    document.getElementById('entry-modal')?.classList.add('hidden');
  }

  function confirmEntryModal() {
    if (!currentUser) return;
    const entryId = document.getElementById('modal-entry-id').value;
    const siteId = document.getElementById('modal-site-select').value;
    const dateVal = document.getElementById('modal-date-input').value || getTodayISO();
    const startTime = document.getElementById('modal-start-time').value || '';
    const endTime = document.getElementById('modal-end-time').value || '';
    const h = parseInt(document.getElementById('modal-hours-input').value || '0', 10) || 0;
    const m = parseInt(document.getElementById('modal-mins-input').value || '0', 10) || 0;
    const durationMins = h * 60 + m;
    const note = document.getElementById('modal-note-input').value.trim();

    if (!siteId) {
      showToast('Выберите объект');
      return;
    }
    if (durationMins <= 0) {
      showToast('Время на объекте должно быть больше 0');
      return;
    }

    const siteName = getSiteNameById(siteId);

    if (modalMode === 'finish-timer') {
      const newEntry = {
        id: generateId(),
        userId: currentUser.id,
        userName: currentUser.name,
        userEmail: currentUser.email,
        siteId,
        siteName,
        date: dateVal,
        startTime,
        endTime,
        durationMins,
        tags: [...modalSelectedTags],
        note,
        createdAt: Date.now()
      };
      entries.unshift(newEntry);
      resetActiveTimer();
      selectedTags = [];
      const workNoteEl = document.getElementById('work-note-input');
      if (workNoteEl) workNoteEl.value = '';
      touchSiteLastUsed(siteId);
      saveUserCache();
      mutateServer('POST', '/api/entries', newEntry);
      showToast(`✅ Выезд завершён: ${siteName} (${formatDurationHuman(durationMins)})`);
    } else {
      const idx = entries.findIndex((e) => e.id === entryId);
      if (idx !== -1) {
        const updated = {
          ...entries[idx],
          siteId,
          siteName,
          date: dateVal,
          startTime,
          endTime,
          durationMins,
          tags: [...modalSelectedTags],
          note
        };
        entries[idx] = updated;
        saveUserCache();
        mutateServer('PATCH', `/api/entries/${encodeURIComponent(entryId)}`, {
          siteId,
          siteName,
          date: dateVal,
          startTime,
          endTime,
          durationMins,
          tags: [...modalSelectedTags],
          note
        });
        showToast('✅ Изменения сохранены');
      }
    }

    closeEntryModal();
    renderAll();
  }

  // --- ВКЛАДКА 2: ФИЛЬТРАЦИЯ, ЖУРНАЛ И ОТЧЁТЫ ---
  function getPeriodDateRange() {
    const today = new Date();
    const todayISO = formatDateISO(today);

    if (currentPeriod === 'today') {
      return { from: todayISO, to: todayISO, label: 'За сегодня' };
    }
    if (currentPeriod === 'yesterday') {
      const y = new Date(today);
      y.setDate(y.getDate() - 1);
      const yISO = formatDateISO(y);
      return { from: yISO, to: yISO, label: 'За вчера' };
    }
    if (currentPeriod === 'week') {
      const d = new Date(today);
      const day = d.getDay() || 7;
      d.setDate(d.getDate() - day + 1);
      return { from: formatDateISO(d), to: todayISO, label: 'За текущую неделю' };
    }
    if (currentPeriod === 'month') {
      const firstDay = new Date(today.getFullYear(), today.getMonth(), 1);
      return { from: formatDateISO(firstDay), to: todayISO, label: 'За текущий месяц' };
    }
    if (currentPeriod === 'custom') {
      const fromVal = document.getElementById('filter-date-from')?.value || '2000-01-01';
      const toVal = document.getElementById('filter-date-to')?.value || '2099-12-31';
      return { from: fromVal, to: toVal, label: `За период ${fromVal} — ${toVal}` };
    }
    return { from: '2000-01-01', to: '2099-12-31', label: 'За всё время' };
  }

  function getFilteredEntries() {
    const { from, to } = getPeriodDateRange();
    return entries
      .filter((e) => {
        if (e.date < from || e.date > to) return false;
        if (currentFilterSiteId !== 'all' && e.siteId !== currentFilterSiteId) return false;
        if (isAdmin()) {
          if (currentFilterUserId !== 'all' && e.userId !== currentFilterUserId) return false;
        } else if (currentUser && e.userId !== currentUser.id) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        return (b.createdAt || 0) - (a.createdAt || 0);
      });
  }

  function renderHistoryTab() {
    if (!currentUser) return;

    // Фильтр по сотруднику (только для руководителя)
    const userFilterBox = document.getElementById('history-user-filter-box');
    const userSelect = document.getElementById('filter-user-select');
    if (userFilterBox && userSelect) {
      if (isAdmin()) {
        userFilterBox.classList.remove('hidden');
        const opts = [
          `<option value="all" ${currentFilterUserId === 'all' ? 'selected' : ''}>Все сотрудники (команда)</option>`,
          `<option value="${escapeHtml(currentUser.id)}" ${currentFilterUserId === currentUser.id ? 'selected' : ''}>Мои записи (${escapeHtml(currentUser.name)})</option>`
        ];
        teamUsers
          .filter((u) => u.id !== currentUser.id)
          .forEach((u) => {
            opts.push(
              `<option value="${escapeHtml(u.id)}" ${currentFilterUserId === u.id ? 'selected' : ''}>👤 ${escapeHtml(u.name)}${u.isActive ? '' : ' (откл.)'}</option>`
            );
          });
        userSelect.innerHTML = opts.join('');
      } else {
        userFilterBox.classList.add('hidden');
      }
    }

    // Фильтр по объекту
    const filterSelect = document.getElementById('filter-site-select');
    if (filterSelect) {
      const prevVal = currentFilterSiteId;
      filterSelect.innerHTML =
        `<option value="all">Все объекты</option>` +
        sites
          .map(
            (s) =>
              `<option value="${escapeHtml(s.id)}" ${s.id === prevVal ? 'selected' : ''}>${escapeHtml(s.name)}</option>`
          )
          .join('');
    }

    const filtered = getFilteredEntries();
    const totalMins = filtered.reduce((acc, e) => acc + (Number(e.durationMins) || 0), 0);
    const isTeamAllMode = isAdmin() && currentFilterUserId === 'all';

    const statLabel = document.getElementById('stat-total-label');
    if (statLabel) {
      if (isTeamAllMode) {
        statLabel.textContent = 'Всего времени команды за период';
      } else if (isAdmin() && currentFilterUserId !== currentUser.id) {
        statLabel.textContent = `Время сотрудника: ${getUserNameById(currentFilterUserId)}`;
      } else {
        statLabel.textContent = 'Всего времени за период';
      }
    }

    const statTime = document.getElementById('stat-total-time');
    const statDec = document.getElementById('stat-total-decimal');
    const statKmBox = document.getElementById('stat-km-box');
    const statTotalKm = document.getElementById('stat-total-km');
    if (statTime) statTime.textContent = formatDurationClock(totalMins);
    if (statDec) statDec.textContent = `${formatDecimalHours(totalMins)} ч`;

    // Сумма километров по уникальным парам (сотрудник, дата) за период
    const seenUserDates = new Set();
    let totalPeriodKm = 0;
    filtered.forEach((e) => {
      const pairKey = `${e.userId}|${e.date}`;
      if (seenUserDates.has(pairKey)) return;
      seenUserDates.add(pairKey);
      const wd = getWorkdaysForUser(e.userId)[e.date];
      if (wd && wd.km > 0) {
        totalPeriodKm += Number(wd.km) || 0;
      }
    });
    if (statKmBox && statTotalKm) {
      if (totalPeriodKm > 0) {
        statKmBox.classList.remove('hidden');
        statTotalKm.textContent = formatKm(totalPeriodKm);
      } else {
        statKmBox.classList.add('hidden');
      }
    }

    // Сводка по сотрудникам (для руководителя при "Все сотрудники")
    const usersBreakdownCard = document.getElementById('period-users-breakdown-card');
    const usersBreakdownList = document.getElementById('period-users-breakdown');
    if (usersBreakdownCard && usersBreakdownList) {
      if (!isTeamAllMode || filtered.length === 0) {
        usersBreakdownCard.classList.add('hidden');
      } else {
        usersBreakdownCard.classList.remove('hidden');
        const mapByUser = new Map();
        filtered.forEach((e) => {
          const uname = getUserNameById(e.userId, e.userName);
          const cur = mapByUser.get(e.userId) || { name: uname, mins: 0, count: 0 };
          cur.mins += Number(e.durationMins) || 0;
          cur.count += 1;
          mapByUser.set(e.userId, cur);
        });
        const sortedUsers = [...mapByUser.entries()].sort((a, b) => b[1].mins - a[1].mins);
        usersBreakdownList.innerHTML = sortedUsers
          .map(([, info]) => {
            const pct = totalMins > 0 ? Math.max(4, Math.round((info.mins / totalMins) * 100)) : 0;
            return `
              <div class="breakdown-item">
                <div class="breakdown-top">
                  <span>👤 ${escapeHtml(info.name)}</span>
                  <span>${formatDurationHuman(info.mins)} (${info.count})</span>
                </div>
                <div class="breakdown-bar-wrap">
                  <div class="breakdown-bar" style="width: ${pct}%"></div>
                </div>
              </div>
            `;
          })
          .join('');
      }
    }

    // Сводка по объектам
    const breakdownCard = document.getElementById('period-sites-breakdown-card');
    const breakdownList = document.getElementById('period-sites-breakdown');
    if (breakdownCard && breakdownList) {
      if (filtered.length === 0) {
        breakdownCard.classList.add('hidden');
      } else {
        breakdownCard.classList.remove('hidden');
        const mapBySite = new Map();
        filtered.forEach((e) => {
          const title = getSiteNameById(e.siteId, e.siteName);
          const cur = mapBySite.get(title) || { mins: 0 };
          cur.mins += Number(e.durationMins) || 0;
          mapBySite.set(title, cur);
        });

        const sortedBreakdown = [...mapBySite.entries()].sort((a, b) => b[1].mins - a[1].mins);
        breakdownList.innerHTML = sortedBreakdown
          .map(([siteTitle, info]) => {
            const pct = totalMins > 0 ? Math.max(4, Math.round((info.mins / totalMins) * 100)) : 0;
            return `
              <div class="breakdown-item">
                <div class="breakdown-top">
                  <span>🏗️ ${escapeHtml(siteTitle)}</span>
                  <span>${formatDurationHuman(info.mins)}</span>
                </div>
                <div class="breakdown-bar-wrap">
                  <div class="breakdown-bar" style="width: ${pct}%"></div>
                </div>
              </div>
            `;
          })
          .join('');
      }
    }

    // Список записей по дням
    const listContainer = document.getElementById('history-entries-list');
    if (!listContainer) return;

    if (filtered.length === 0) {
      listContainer.innerHTML = `
        <div class="empty-hint-box">
          За выбранный период записей не найдено.
        </div>
      `;
      return;
    }

    const groupedByDate = new Map();
    filtered.forEach((e) => {
      if (!groupedByDate.has(e.date)) groupedByDate.set(e.date, []);
      groupedByDate.get(e.date).push(e);
    });

    const singleUserId = isTeamAllMode ? null : isAdmin() ? currentFilterUserId : currentUser.id;
    const singleUserWorkdays = singleUserId ? getWorkdaysForUser(singleUserId) : null;

    let html = '';
    for (const [dateISO, dayEntries] of groupedByDate.entries()) {
      let dayShiftHTML = '';
      if (singleUserId && singleUserWorkdays) {
        const wd = singleUserWorkdays[dateISO];
        const hasTime = wd && wd.durationMins > 0;
        const hasKm = wd && wd.km > 0;
        if (hasTime || hasKm) {
          const parts = [];
          if (hasTime) parts.push(`${formatDurationHuman(wd.durationMins)} (${escapeHtml(wd.startTime)}–${escapeHtml(wd.endTime)})`);
          if (hasKm) parts.push(formatKm(wd.km));
          dayShiftHTML = `<button type="button" class="day-shift-pill" data-workday-date="${escapeHtml(dateISO)}" data-workday-user="${escapeHtml(singleUserId)}" title="Изменить время дня и пробег">
               🚗 ${parts.join(' • ')} ✏️
             </button>`;
        } else {
          dayShiftHTML = `<button type="button" class="day-shift-pill" data-workday-date="${escapeHtml(dateISO)}" data-workday-user="${escapeHtml(singleUserId)}" title="Указать время дня и пробег">
               + День / км ✏️
             </button>`;
        }
      } else {
        const dayTotalMins = dayEntries.reduce((s, e) => s + (Number(e.durationMins) || 0), 0);
        const dayUsers = [...new Set(dayEntries.map((e) => e.userId))];
        const dayKmSum = dayUsers.reduce((sum, uid) => {
          const wd = getWorkdaysForUser(uid)[dateISO];
          return sum + (wd && wd.km > 0 ? Number(wd.km) || 0 : 0);
        }, 0);
        const kmSuffix = dayKmSum > 0 ? ` • ${formatKm(dayKmSum)}` : '';
        dayShiftHTML = `<span class="subtle-count">Команда: ${formatDurationHuman(dayTotalMins)}${kmSuffix}</span>`;
      }

      html += `
        <div class="date-group-header">
          <span>📅 ${escapeHtml(formatRussianDateTitle(dateISO))}</span>
          ${dayShiftHTML}
        </div>
      `;
      html += dayEntries
        .map((e) => renderEntryCardHTML(e, { showOwner: isTeamAllMode }))
        .join('');
    }

    listContainer.innerHTML = html;
    listContainer.querySelectorAll('.day-shift-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = btn.getAttribute('data-workday-date');
        const uid = btn.getAttribute('data-workday-user');
        if (d) promptEditWorkdayForDate(d, uid);
      });
    });
    bindEntryCardActions(listContainer);
  }

  // --- ГЕНЕРАЦИЯ ТЕКСТОВОГО ОТЧЁТА (WHATSAPP / TELEGRAM) ---
  function isLunchTag(tag) {
    const normalized = String(tag || '').trim().toLowerCase();
    return normalized === 'обед' || normalized === 'lounas';
  }

  function getReportEntryAdjusted(entry) {
    const rawTags = Array.isArray(entry.tags) ? entry.tags : [];
    const hasLunch = rawTags.some(isLunchTag);
    const visibleTags = rawTags.filter((t) => !isLunchTag(t));
    const rawMins = Number(entry.durationMins) || 0;
    const adjustedMins = hasLunch ? Math.max(0, rawMins - 30) : rawMins;
    return { hasLunch, visibleTags, adjustedMins };
  }

  function getWeekInfo(isoDate) {
    const [y, m, d] = isoDate.split('-').map(Number);
    const dateObj = new Date(y, m - 1, d);
    const dayOfWeek = dateObj.getDay() || 7; // Пн = 1 ... Вс = 7
    const monday = new Date(dateObj);
    monday.setDate(dateObj.getDate() - dayOfWeek + 1);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);

    const fmtShort = (dt) =>
      `${String(dt.getDate()).padStart(2, '0')}.${String(dt.getMonth() + 1).padStart(2, '0')}`;

    return {
      key: formatDateISO(monday),
      label: `${fmtShort(monday)}–${fmtShort(sunday)}`
    };
  }

  function buildSingleUserDateReportLines(userEntries, userWorkdaysMap) {
    const lines = [];
    const byDate = new Map();
    userEntries.forEach((e) => {
      if (!byDate.has(e.date)) byDate.set(e.date, []);
      byDate.get(e.date).push(e);
    });

    const byWeek = new Map();
    const sortedDatesAsc = [...byDate.keys()].sort((a, b) => a.localeCompare(b));
    sortedDatesAsc.forEach((dateISO) => {
      const week = getWeekInfo(dateISO);
      if (!byWeek.has(week.key)) {
        byWeek.set(week.key, { label: week.label, dates: [] });
      }
      byWeek.get(week.key).dates.push(dateISO);
    });

    const showWeeklyTotals = currentPeriod !== 'today' && currentPeriod !== 'yesterday';
    let firstWeek = true;

    for (const weekData of byWeek.values()) {
      if (!firstWeek) lines.push('', '');
      firstWeek = false;

      let weekTotalMins = 0;
      let weekTotalKm = 0;

      weekData.dates.forEach((dateISO, idx) => {
        if (idx > 0) lines.push('');
        const list = byDate.get(dateISO) || [];

        let entriesDayMins = 0;
        const bySiteInDay = new Map();
        list.forEach((e) => {
          const { visibleTags, adjustedMins } = getReportEntryAdjusted(e);
          entriesDayMins += adjustedMins;

          const siteTitle = getSiteNameById(e.siteId, e.siteName);
          if (!bySiteInDay.has(siteTitle)) {
            bySiteInDay.set(siteTitle, { mins: 0, works: [] });
          }
          const rec = bySiteInDay.get(siteTitle);
          rec.mins += adjustedMins;
          visibleTags.forEach((t) => {
            if (t && !rec.works.includes(t)) rec.works.push(t);
          });
          if (e.note && e.note.trim()) {
            rec.works.push(e.note.trim());
          }
        });

        const wd = userWorkdaysMap ? userWorkdaysMap[dateISO] : null;
        const dayTotalMins = wd && wd.durationMins > 0 ? wd.durationMins : entriesDayMins;
        const dayKm = wd && wd.km > 0 ? Number(wd.km) || 0 : 0;

        weekTotalMins += dayTotalMins;
        weekTotalKm += dayKm;

        const intervalInfo =
          wd && wd.durationMins > 0 && wd.startTime && wd.endTime
            ? ` (${wd.startTime}–${wd.endTime})`
            : '';

        lines.push(`📅 ${formatReportDate(dateISO)}`);
        lines.push(`Всего за день: ${formatDurationHuman(dayTotalMins)}${intervalInfo}`);
        if (dayKm > 0) {
          lines.push(`Пробег: ${formatKm(dayKm)}`);
        }

        for (const [siteTitle, info] of bySiteInDay.entries()) {
          const worksStr = info.works.length > 0 ? ` — ${info.works.join(', ')}` : '';
          lines.push(`• ${siteTitle}: ${formatDurationHuman(info.mins)}${worksStr}`);
        }
      });

      if (showWeeklyTotals) {
        lines.push('──────────────────────');
        lines.push(`📊 Итого за неделю (${weekData.label}):`);
        lines.push(`⏱ Часы за неделю: ${formatDurationClock(weekTotalMins)} (${formatDecimalHours(weekTotalMins)} ч)`);
        lines.push(`🚗 Пробег за неделю: ${formatKm(weekTotalKm)}`);
      }
    }
    return lines;
  }

  function generateTextReport() {
    const filtered = getFilteredEntries();
    if (filtered.length === 0) {
      return 'За выбранный период записей нет.';
    }

    const isTeamAllMode = isAdmin() && currentFilterUserId === 'all';
    const distinctUsers = [...new Set(filtered.map((e) => e.userId))];
    const hasMultipleUsers = isTeamAllMode && distinctUsers.length > 1;
    const lines = [];

    if (reportGroupBy === 'user' && isTeamAllMode) {
      let firstUser = true;
      for (const uid of distinctUsers) {
        if (!firstUser) lines.push('', '————————————', '');
        firstUser = false;
        const uEntries = filtered.filter((e) => e.userId === uid);
        const uTotal = uEntries.reduce((s, e) => s + getReportEntryAdjusted(e).adjustedMins, 0);
        lines.push(`👤 ${getUserNameById(uid, uEntries[0]?.userName)} — итого ${formatDurationHuman(uTotal)}`);
        lines.push(...buildSingleUserDateReportLines(uEntries, getWorkdaysForUser(uid)));
      }
      return lines.join('\n');
    }

    if (reportGroupBy === 'date') {
      if (!hasMultipleUsers) {
        const uid = distinctUsers[0] || currentUser?.id;
        if (isAdmin() && uid && currentUser && uid !== currentUser.id) {
          lines.push(`👤 Сотрудник: ${getUserNameById(uid)}`);
          lines.push('');
        }
        lines.push(...buildSingleUserDateReportLines(filtered, getWorkdaysForUser(uid)));
      } else {
        const byDate = new Map();
        filtered.forEach((e) => {
          if (!byDate.has(e.date)) byDate.set(e.date, []);
          byDate.get(e.date).push(e);
        });

        let firstDay = true;
        for (const [dateISO, list] of byDate.entries()) {
          if (!firstDay) lines.push('');
          firstDay = false;
          lines.push(`📅 ${formatReportDate(dateISO)}`);

          const byUserInDay = new Map();
          list.forEach((e) => {
            if (!byUserInDay.has(e.userId)) byUserInDay.set(e.userId, []);
            byUserInDay.get(e.userId).push(e);
          });

          for (const [uid, uList] of byUserInDay.entries()) {
            const wd = getWorkdaysForUser(uid)[dateISO];
            const entriesSum = uList.reduce((s, e) => s + getReportEntryAdjusted(e).adjustedMins, 0);
            const dayTotal = wd && wd.durationMins > 0 ? wd.durationMins : entriesSum;
            const intervalInfo =
              wd && wd.durationMins > 0 && wd.startTime && wd.endTime
                ? ` (${wd.startTime}–${wd.endTime})`
                : '';
            const kmInfo = wd && wd.km > 0 ? ` • ${formatKm(wd.km)}` : '';
            lines.push(`👤 ${getUserNameById(uid, uList[0]?.userName)} — ${formatDurationHuman(dayTotal)}${intervalInfo}${kmInfo}:`);
            uList.forEach((e) => {
              const { visibleTags, adjustedMins } = getReportEntryAdjusted(e);
              const works = [...visibleTags];
              if (e.note && e.note.trim()) works.push(e.note.trim());
              const worksStr = works.length > 0 ? ` — ${works.join(', ')}` : '';
              lines.push(`  • ${getSiteNameById(e.siteId, e.siteName)}: ${formatDurationHuman(adjustedMins)}${worksStr}`);
            });
          }
        }
      }
      return lines.join('\n');
    }

    // Группировка по объектам
    const bySite = new Map();
    filtered.forEach((e) => {
      const siteTitle = getSiteNameById(e.siteId, e.siteName);
      if (!bySite.has(siteTitle)) bySite.set(siteTitle, []);
      bySite.get(siteTitle).push(e);
    });

    let firstSite = true;
    for (const [siteTitle, list] of bySite.entries()) {
      if (!firstSite) lines.push('');
      firstSite = false;

      const siteMins = list.reduce((s, e) => s + getReportEntryAdjusted(e).adjustedMins, 0);
      lines.push(`🏗️ ${siteTitle} — всего ${formatDurationHuman(siteMins)}:`);
      list.forEach((e) => {
        const { visibleTags, adjustedMins } = getReportEntryAdjusted(e);
        const works = [...visibleTags];
        if (e.note && e.note.trim()) works.push(e.note.trim());
        const worksStr = works.length > 0 ? ` — ${works.join(', ')}` : '';
        const userPrefix = hasMultipleUsers ? `[${getUserNameById(e.userId, e.userName)}] ` : '';
        lines.push(`• ${userPrefix}${formatReportDate(e.date)}: ${formatDurationHuman(adjustedMins)}${worksStr}`);
      });
    }

    return lines.join('\n');
  }

  function openTextReportModal() {
    const isTeamAllMode = isAdmin() && currentFilterUserId === 'all';
    const tabsWrap = document.getElementById('report-group-tabs');
    const userTabBtn = document.getElementById('report-group-user');
    if (tabsWrap && userTabBtn) {
      userTabBtn.classList.toggle('hidden', !isTeamAllMode);
      tabsWrap.classList.toggle('three-cols', isTeamAllMode);
    }
    if (!isTeamAllMode && reportGroupBy === 'user') {
      reportGroupBy = 'date';
    }
    updateReportTabButtons();

    const preview = document.getElementById('report-preview-text');
    if (preview) {
      preview.value = generateTextReport();
    }
    document.getElementById('report-modal')?.classList.remove('hidden');
  }

  function updateReportTabButtons() {
    document.getElementById('report-group-date')?.classList.toggle('active', reportGroupBy === 'date');
    document.getElementById('report-group-site')?.classList.toggle('active', reportGroupBy === 'site');
    document.getElementById('report-group-user')?.classList.toggle('active', reportGroupBy === 'user');
  }

  async function copyReportToClipboard() {
    const preview = document.getElementById('report-preview-text');
    if (!preview) return;
    const text = preview.value;
    try {
      await navigator.clipboard.writeText(text);
      showToast('📋 Отчёт скопирован! Можно вставить в WhatsApp / Telegram');
    } catch {
      preview.select();
      document.execCommand('copy');
      showToast('📋 Отчёт скопирован в буфер обмена!');
    }
  }

  // --- ВЫГРУЗКА В EXCEL (CSV С UTF-8 BOM) ---
  function exportFilteredToCSV() {
    const filtered = getFilteredEntries();
    if (filtered.length === 0) {
      showToast('Нет записей за выбранный период для выгрузки');
      return;
    }

    const includeUserCol = isAdmin();
    const headers = [
      ...(includeUserCol ? ['Сотрудник'] : []),
      'Дата',
      'День с дорогой (ЧЧ:ММ)',
      'Пробег за день (км)',
      'Объект',
      'Адрес объекта',
      'Примечание к объекту',
      'Приезд (С)',
      'Отъезд (До)',
      'Время на объекте (ЧЧ:ММ)',
      'Часы на объекте (десятичные)',
      'Виды работ',
      'Комментарий'
    ];

    const escapeCSV = (val) => {
      const str = String(val ?? '').replace(/\r?\n/g, ' ');
      if (str.includes(';') || str.includes('"')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const kmSeenUserDates = new Set();
    let totalCsvKm = 0;

    const rows = filtered.map((e) => {
      const siteObj = sites.find((s) => s.id === e.siteId);
      const siteTitle = siteObj ? siteObj.name : e.siteName || '';
      const siteAddr = siteObj ? siteObj.address || '' : '';
      const siteNote = siteObj ? siteObj.note || '' : '';
      const decimalHours = formatDecimalHours(e.durationMins).replace('.', ',');
      const worksStr = Array.isArray(e.tags) ? e.tags.join(', ') : '';
      const wd = getWorkdaysForUser(e.userId)[e.date];
      const wdStr = wd && wd.durationMins > 0 ? formatDurationHHMM(wd.durationMins) : '';

      let kmStr = '';
      const pairKey = `${e.userId}|${e.date}`;
      if (!kmSeenUserDates.has(pairKey)) {
        kmSeenUserDates.add(pairKey);
        if (wd && wd.km > 0) {
          kmStr = String(wd.km).replace('.', ',');
          totalCsvKm += Number(wd.km) || 0;
        }
      }

      return [
        ...(includeUserCol ? [getUserNameById(e.userId, e.userName)] : []),
        e.date,
        wdStr,
        kmStr,
        siteTitle,
        siteAddr,
        siteNote,
        e.startTime || '',
        e.endTime || '',
        formatDurationHHMM(e.durationMins),
        decimalHours,
        worksStr,
        e.note || ''
      ]
        .map(escapeCSV)
        .join(';');
    });

    const totalMins = filtered.reduce((acc, e) => acc + (Number(e.durationMins) || 0), 0);
    const totalKmCell = totalCsvKm > 0 ? String(Math.round(totalCsvKm * 10) / 10).replace('.', ',') : '';
    rows.push(
      [
        ...(includeUserCol ? ['ИТОГО'] : []),
        includeUserCol ? '' : 'ИТОГО',
        '',
        totalKmCell,
        '',
        '',
        '',
        '',
        '',
        formatDurationHHMM(totalMins),
        formatDecimalHours(totalMins).replace('.', ','),
        '',
        ''
      ]
        .map(escapeCSV)
        .join(';')
    );

    const csvContent = '\uFEFF' + [headers.join(';'), ...rows].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `geojournal_${getTodayISO()}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    showToast('📊 Таблица CSV (для Excel) скачана!');
  }

  // --- ВКЛАДКА 3: ОБЩИЙ СПРАВОЧНИК ОБЪЕКТОВ И ШАБЛОНОВ ---
  function renderDirectoryTab() {
    const countEl = document.getElementById('sites-total-count');
    if (countEl) {
      countEl.textContent = `${sites.length} ${pluralize(sites.length, 'объект', 'объекта', 'объектов')}`;
    }

    const dirList = document.getElementById('directory-sites-list');
    if (dirList) {
      if (sites.length === 0) {
        dirList.innerHTML = `<div class="empty-hint-box">Объекты ещё не добавлены.</div>`;
      } else {
        const sorted = [...sites].sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
        dirList.innerHTML = sorted
          .map((site) => {
            const siteEntries = entries.filter((e) => e.siteId === site.id);
            const totalMins = siteEntries.reduce((s, e) => s + (Number(e.durationMins) || 0), 0);
            const canDelete = isAdmin() || (currentUser && site.createdBy === currentUser.id);
            const hasCoords = typeof site.lat === 'number' && typeof site.lon === 'number';
            const addrHTML = site.address
              ? `<div class="dir-site-address">📍 ${escapeHtml(site.address)} ${
                  hasCoords
                    ? '<span class="site-geo-ok">✓</span>'
                    : '<span class="site-geo-warn">(не найден)</span>'
                }</div>`
              : `<div class="dir-site-address" style="color:var(--text-muted)">📍 Адрес не указан</div>`;
            return `
              <div class="dir-site-card">
                <div class="dir-site-header">
                  <div>
                    <div class="dir-site-name">🏗️ ${escapeHtml(site.name)}</div>
                    ${addrHTML}
                    ${site.note ? `<div class="dir-site-note">${escapeHtml(site.note)}</div>` : ''}
                  </div>
                  <span class="dir-site-stats">${siteEntries.length} выезд. • ${formatDurationHuman(totalMins)}</span>
                </div>
                <div class="dir-site-actions">
                  <button type="button" class="btn-entry-action select-site" data-id="${escapeHtml(site.id)}">▶ Выбрать</button>
                  <button type="button" class="btn-entry-action edit-site" data-id="${escapeHtml(site.id)}">✏️ Изменить</button>
                  ${canDelete ? `<button type="button" class="btn-entry-action delete delete-site" data-id="${escapeHtml(site.id)}">🗑</button>` : ''}
                </div>
              </div>
            `;
          })
          .join('');

        dirList.querySelectorAll('.select-site').forEach((btn) => {
          btn.addEventListener('click', () => {
            selectedSiteId = btn.getAttribute('data-id');
            touchSiteLastUsed(selectedSiteId);
            switchTab('view-work');
            renderAll();
            showToast(`Выбран объект: ${getSiteNameById(selectedSiteId)}`);
          });
        });

        dirList.querySelectorAll('.edit-site').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const id = btn.getAttribute('data-id');
            const site = sites.find((s) => s.id === id);
            if (!site) return;
            const newName = window.prompt('Название объекта:', site.name);
            if (newName === null) return;
            const trimmed = newName.trim();
            if (!trimmed) return;
            const newAddress = window.prompt(
              'Адрес объекта для расчёта км (напр. Keskuskatu 5, Espoo):',
              site.address || ''
            );
            const newNote = window.prompt('Прораб / примечание:', site.note || '');
            site.name = trimmed;
            if (newNote !== null) site.note = newNote.trim();

            let addressChanged = false;
            if (newAddress !== null) {
              const trimmedAddr = newAddress.trim();
              if (trimmedAddr !== (site.address || '')) {
                site.address = trimmedAddr;
                site.lat = null;
                site.lon = null;
                addressChanged = true;
              }
            }

            saveUserCache();
            renderAll();
            mutateServer('PATCH', `/api/sites/${encodeURIComponent(id)}`, {
              name: site.name,
              address: site.address || '',
              lat: site.lat,
              lon: site.lon,
              note: site.note
            });

            if (addressChanged && site.address) {
              showToast('🔍 Проверяю адрес на карте...');
              const geo = await geocodeAddress(site.address);
              if (geo) {
                site.lat = geo.lat;
                site.lon = geo.lon;
                saveUserCache();
                renderAll();
                mutateServer('PATCH', `/api/sites/${encodeURIComponent(id)}`, {
                  lat: site.lat,
                  lon: site.lon
                });
                showToast('✅ Объект обновлён, адрес найден на карте');
              } else {
                showToast('⚠️ Объект обновлён, но адрес не найден (уточните город/улицу)');
              }
            } else {
              showToast('✅ Объект обновлён');
            }
          });
        });

        dirList.querySelectorAll('.delete-site').forEach((btn) => {
          btn.addEventListener('click', () => {
            const id = btn.getAttribute('data-id');
            const site = sites.find((s) => s.id === id);
            if (!site) return;
            if (
              window.confirm(
                `Удалить объект «${site.name}» из общего справочника? (Прошлые записи в журнале сохранятся)`
              )
            ) {
              sites = sites.filter((s) => s.id !== id);
              if (selectedSiteId === id) {
                selectedSiteId = sites[0] ? sites[0].id : '';
              }
              saveUserCache();
              renderAll();
              mutateServer('DELETE', `/api/sites/${encodeURIComponent(id)}`);
              showToast('🗑 Объект удалён из справочника');
            }
          });
        });
      }
    }

    const tagsManageList = document.getElementById('directory-tags-list');
    if (tagsManageList) {
      tagsManageList.innerHTML = tags
        .map(
          (tag) => `
          <span class="manage-tag-item">
            <span>${escapeHtml(tag)}</span>
            <button type="button" class="btn-remove-tag" data-tag="${escapeHtml(tag)}" title="Удалить шаблон">✕</button>
          </span>
        `
        )
        .join('');

      tagsManageList.querySelectorAll('.btn-remove-tag').forEach((btn) => {
        btn.addEventListener('click', () => {
          const t = btn.getAttribute('data-tag');
          tags = tags.filter((item) => item !== t);
          selectedTags = selectedTags.filter((item) => item !== t);
          saveUserCache();
          renderAll();
          mutateServer('DELETE', `/api/tags/${encodeURIComponent(t)}`);
        });
      });
    }
  }

  function addNewSite(name, address, note) {
    const trimmedName = (name || '').trim();
    if (!trimmedName) {
      showToast('Введите название объекта');
      return null;
    }

    const trimmedAddr = (address || '').trim();
    const existing = sites.find((s) => s.name.toLowerCase() === trimmedName.toLowerCase());
    if (existing) {
      selectedSiteId = existing.id;
      existing.lastUsedAt = Date.now();
      if (trimmedAddr && !existing.address) {
        existing.address = trimmedAddr;
        geocodeAddress(trimmedAddr).then((geo) => {
          if (geo) {
            existing.lat = geo.lat;
            existing.lon = geo.lon;
            saveUserCache();
            renderDirectoryTab();
            mutateServer('PATCH', `/api/sites/${encodeURIComponent(existing.id)}`, {
              address: existing.address,
              lat: existing.lat,
              lon: existing.lon
            });
          }
        });
      }
      if (note && !existing.note) existing.note = note.trim();
      saveUserCache();
      renderAll();
      mutateServer('PATCH', `/api/sites/${encodeURIComponent(existing.id)}`, {
        address: existing.address || '',
        note: existing.note,
        lastUsedAt: existing.lastUsedAt
      });
      return existing;
    }

    const newSite = {
      id: generateId(),
      name: trimmedName,
      address: trimmedAddr,
      lat: null,
      lon: null,
      note: (note || '').trim(),
      createdBy: currentUser?.id || null,
      lastUsedAt: Date.now(),
      createdAt: Date.now()
    };

    sites.unshift(newSite);
    selectedSiteId = newSite.id;
    saveUserCache();
    renderAll();

    mutateServer('POST', '/api/sites', newSite, {
      onSuccess: (res) => {
        if (res && res.site && res.site.id !== newSite.id) {
          sites = sites.filter((s) => s.id !== newSite.id);
          if (!sites.some((s) => s.id === res.site.id)) sites.unshift(res.site);
          if (selectedSiteId === newSite.id) selectedSiteId = res.site.id;
          saveUserCache();
          renderAll();
        }
      }
    });

    if (trimmedAddr) {
      showToast(`🏗️ Добавлен «${newSite.name}», ищу адрес...`);
      geocodeAddress(trimmedAddr).then((geo) => {
        if (geo) {
          newSite.lat = geo.lat;
          newSite.lon = geo.lon;
          saveUserCache();
          renderDirectoryTab();
          mutateServer('PATCH', `/api/sites/${encodeURIComponent(newSite.id)}`, {
            lat: newSite.lat,
            lon: newSite.lon
          });
          showToast(`✅ Адрес «${newSite.name}» найден на карте`);
        } else {
          showToast('⚠️ Объект добавлен, но адрес не распознан (уточните город)');
        }
      });
    } else {
      showToast(`🏗️ Добавлен общий объект: ${newSite.name}`);
    }
    return newSite;
  }

  function addNewTag(tagName) {
    const trimmed = (tagName || '').trim();
    if (!trimmed) return false;
    if (!tags.includes(trimmed)) {
      tags.push(trimmed);
      saveUserCache();
      mutateServer('POST', '/api/tags', { name: trimmed });
    }
    if (!selectedTags.includes(trimmed)) {
      selectedTags.push(trimmed);
    }
    renderAll();
    showToast(`Добавлен вид работ: ${trimmed}`);
    return true;
  }

  // --- ВКЛАДКА 4: КОМАНДА И АККАУНТЫ ---
  function renderTeamTab() {
    if (!currentUser) return;

    const avatarEl = document.getElementById('team-my-avatar');
    const nameEl = document.getElementById('team-my-name');
    const emailEl = document.getElementById('team-my-email');
    const roleEl = document.getElementById('team-my-role-badge');

    if (avatarEl) avatarEl.textContent = getInitials(currentUser.name);
    if (nameEl) nameEl.textContent = currentUser.name;
    if (emailEl) emailEl.textContent = currentUser.email;
    if (roleEl) {
      roleEl.textContent = isAdmin() ? '👑 Руководитель' : '👷 Сотрудник';
      roleEl.classList.toggle('admin', isAdmin());
    }

    renderSavedAccountsList('team-saved-accounts-list');

    const liveCard = document.getElementById('team-live-timers-card');
    const adminCard = document.getElementById('team-admin-card');
    const workerCard = document.getElementById('team-worker-card');

    if (isAdmin()) {
      adminCard?.classList.remove('hidden');
      workerCard?.classList.add('hidden');

      const regToggle = document.getElementById('toggle-allow-registration');
      if (regToggle) {
        regToggle.checked = Boolean(appSettings.allowRegistration);
      }

      // Живые таймеры команды
      const activeTeamTimers = teamUsers.filter(
        (u) => u.activeTimer && u.activeTimer.isRunning && u.activeTimer.startTimestamp
      );
      if (liveCard) {
        liveCard.classList.toggle('hidden', activeTeamTimers.length === 0);
        const liveCount = document.getElementById('team-live-count');
        if (liveCount) liveCount.textContent = String(activeTeamTimers.length);

        const liveList = document.getElementById('team-live-timers-list');
        if (liveList) {
          liveList.innerHTML = activeTeamTimers
            .map((u) => {
              const t = u.activeTimer;
              const siteTitle = getSiteNameById(t.selectedSiteId, 'Объект не выбран');
              const startStr = formatTimeHHMM(new Date(t.startTimestamp));
              const elapsed = formatElapsedHMS(Date.now() - t.startTimestamp);
              return `
                <div class="live-timer-card">
                  <div class="live-timer-left">
                    <span class="pulse-dot"></span>
                    <div>
                      <div class="live-timer-name">${escapeHtml(u.name)}</div>
                      <div class="live-timer-site">🏗️ ${escapeHtml(siteTitle)} • с ${escapeHtml(startStr)}</div>
                    </div>
                  </div>
                  <div class="live-timer-clock" data-live-start="${Number(t.startTimestamp)}">${elapsed}</div>
                </div>
              `;
            })
            .join('');
        }
      }

      // Список всех сотрудников
      const usersList = document.getElementById('team-users-list');
      if (usersList) {
        if (teamUsers.length === 0) {
          usersList.innerHTML = `<div class="empty-hint-box">Список сотрудников загружается...</div>`;
        } else {
          usersList.innerHTML = teamUsers
            .map((u) => {
              const isMe = u.id === currentUser.id;
              const roleBadge =
                u.role === 'admin'
                  ? `<span class="role-badge admin">👑 Руководитель</span>`
                  : `<span class="role-badge">👷 Сотрудник</span>`;
              const statusBadge = !u.isActive
                ? `<span class="role-badge inactive">Отключён</span>`
                : '';
              return `
                <div class="dir-site-card">
                  <div class="dir-site-header">
                    <div>
                      <div class="dir-site-name">${escapeHtml(u.name)}${isMe ? ' (Вы)' : ''}</div>
                      <div class="dir-site-note">${escapeHtml(u.email)}</div>
                      <div class="account-hero-badges mt-6">${roleBadge}${statusBadge}</div>
                    </div>
                    <span class="dir-site-stats">За месяц: ${formatDurationHuman(u.monthMins || 0)}</span>
                  </div>
                  <div class="dir-site-actions">
                    <button type="button" class="btn-entry-action btn-view-user-report" data-user-id="${escapeHtml(u.id)}">📊 Отчёт</button>
                    <button type="button" class="btn-entry-action btn-toggle-user-role" data-user-id="${escapeHtml(u.id)}">${u.role === 'admin' ? '👷 Сделать сотрудником' : '👑 Сделать руководителем'}</button>
                    <button type="button" class="btn-entry-action btn-reset-user-pass" data-user-id="${escapeHtml(u.id)}">🔑 Пароль</button>
                    ${
                      !isMe
                        ? `<button type="button" class="btn-entry-action btn-toggle-user-active" data-user-id="${escapeHtml(u.id)}">${u.isActive ? '⏸ Откл.' : '▶ Вкл.'}</button>
                           <button type="button" class="btn-entry-action delete btn-delete-user" data-user-id="${escapeHtml(u.id)}">🗑</button>`
                        : ''
                    }
                  </div>
                </div>
              `;
            })
            .join('');

          bindAdminTeamActions(usersList);
        }
      }
    } else {
      liveCard?.classList.add('hidden');
      adminCard?.classList.add('hidden');
      workerCard?.classList.remove('hidden');

      const wCount = document.getElementById('team-worker-count');
      if (wCount) wCount.textContent = String(teamUsers.length);

      const wRoster = document.getElementById('team-worker-roster');
      if (wRoster) {
        wRoster.innerHTML = teamUsers
          .map(
            (u) => `
            <div class="dir-site-card">
              <div class="dir-site-header">
                <div class="dir-site-name">${escapeHtml(u.name)}${u.id === currentUser.id ? ' (Вы)' : ''}</div>
                <span class="role-badge ${u.role === 'admin' ? 'admin' : ''}">${u.role === 'admin' ? '👑 Руководитель' : '👷 Сотрудник'}</span>
              </div>
            </div>
          `
          )
          .join('');
      }
    }
  }

  function bindAdminTeamActions(container) {
    container.querySelectorAll('.btn-view-user-report').forEach((btn) => {
      btn.addEventListener('click', () => {
        const uid = btn.getAttribute('data-user-id');
        if (!uid) return;
        currentFilterUserId = uid;
        renderHistoryTab();
        switchTab('view-history');
      });
    });

    container.querySelectorAll('.btn-toggle-user-role').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.getAttribute('data-user-id');
        const user = teamUsers.find((u) => u.id === uid);
        if (!user) return;
        const nextRole = user.role === 'admin' ? 'worker' : 'admin';
        const label = nextRole === 'admin' ? 'руководителем' : 'сотрудником';
        if (!window.confirm(`Назначить «${user.name}» ${label}?`)) return;
        try {
          const res = await apiRequest('PATCH', `/api/team/users/${encodeURIComponent(uid)}`, {
            role: nextRole
          });
          if (Array.isArray(res.users)) teamUsers = res.users;
          if (uid === currentUser.id) {
            await syncFromServer({ silent: true });
          } else {
            saveUserCache();
            renderAll();
          }
          showToast(`✅ Роль обновлена: ${user.name}`);
        } catch (err) {
          showToast(`❌ ${err.message}`);
        }
      });
    });

    container.querySelectorAll('.btn-reset-user-pass').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.getAttribute('data-user-id');
        const user = teamUsers.find((u) => u.id === uid);
        if (!user) return;
        const newPass = window.prompt(`Новый пароль для «${user.name}» (минимум 6 символов):`);
        if (newPass === null) return;
        if (newPass.length < 6) {
          showToast('Пароль должен быть не короче 6 символов');
          return;
        }
        try {
          await apiRequest('PATCH', `/api/team/users/${encodeURIComponent(uid)}`, {
            password: newPass
          });
          showToast(`🔑 Пароль для ${user.name} обновлён`);
        } catch (err) {
          showToast(`❌ ${err.message}`);
        }
      });
    });

    container.querySelectorAll('.btn-toggle-user-active').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.getAttribute('data-user-id');
        const user = teamUsers.find((u) => u.id === uid);
        if (!user) return;
        try {
          const res = await apiRequest('PATCH', `/api/team/users/${encodeURIComponent(uid)}`, {
            isActive: !user.isActive
          });
          if (Array.isArray(res.users)) teamUsers = res.users;
          saveUserCache();
          renderAll();
          showToast(user.isActive ? `⏸ Аккаунт ${user.name} отключён` : `▶ Аккаунт ${user.name} включён`);
        } catch (err) {
          showToast(`❌ ${err.message}`);
        }
      });
    });

    container.querySelectorAll('.btn-delete-user').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = btn.getAttribute('data-user-id');
        const user = teamUsers.find((u) => u.id === uid);
        if (!user) return;
        if (
          !window.confirm(
            `Удалить аккаунт «${user.name}» (${user.email}) и все его записи? Это действие необратимо.`
          )
        ) {
          return;
        }
        try {
          const res = await apiRequest('DELETE', `/api/team/users/${encodeURIComponent(uid)}`);
          if (Array.isArray(res.users)) teamUsers = res.users;
          entries = entries.filter((e) => e.userId !== uid);
          delete workdaysByUser[uid];
          saveUserCache();
          renderAll();
          showToast(`🗑 Аккаунт ${user.name} удалён`);
        } catch (err) {
          showToast(`❌ ${err.message}`);
        }
      });
    });
  }

  async function adminCreateUser() {
    const nameEl = document.getElementById('admin-new-user-name');
    const emailEl = document.getElementById('admin-new-user-email');
    const passEl = document.getElementById('admin-new-user-password');
    const roleEl = document.getElementById('admin-new-user-role');

    const name = nameEl?.value.trim() || '';
    const email = emailEl?.value.trim() || '';
    const password = passEl?.value || '';
    const role = roleEl?.value === 'admin' ? 'admin' : 'worker';

    if (name.length < 2) {
      showToast('Введите имя сотрудника');
      return;
    }
    if (!email || !email.includes('@')) {
      showToast('Введите корректный email');
      return;
    }
    if (password.length < 6) {
      showToast('Пароль должен быть не короче 6 символов');
      return;
    }

    try {
      const res = await apiRequest('POST', '/api/team/users', { name, email, password, role });
      if (Array.isArray(res.users)) teamUsers = res.users;
      if (nameEl) nameEl.value = '';
      if (emailEl) emailEl.value = '';
      if (passEl) passEl.value = '';
      document.getElementById('inline-add-user-box')?.classList.add('hidden');
      saveUserCache();
      renderAll();
      showToast(`✅ Сотрудник ${name} добавлен`);
    } catch (err) {
      showToast(`❌ ${err.message}`);
    }
  }

  // --- РЕЗЕРВНОЕ КОПИРОВАНИЕ (JSON) ---
  function exportBackupJSON() {
    const backup = {
      version: 3,
      exportedAt: new Date().toISOString(),
      account: currentUser ? { name: currentUser.name, email: currentUser.email } : null,
      sites,
      tags,
      entries,
      workdays
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `geojournal_backup_${getTodayISO()}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast('⬇️ Файл резервной копии сохранён');
  }

  function importBackupJSON(file) {
    if (!file || !currentUser) return;
    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const parsed = JSON.parse(String(e.target?.result || '{}'));
        if (!Array.isArray(parsed.entries) && !Array.isArray(parsed.sites)) {
          showToast('❌ Некорректный файл резервной копии');
          return;
        }
        const res = await apiRequest('POST', '/api/import', {
          sites: Array.isArray(parsed.sites) ? parsed.sites : [],
          tags: Array.isArray(parsed.tags) ? parsed.tags : [],
          entries: Array.isArray(parsed.entries) ? parsed.entries : [],
          workdays: parsed.workdays && typeof parsed.workdays === 'object' ? parsed.workdays : {}
        });
        if (res.bootstrap) {
          applyBootstrapData(res.bootstrap);
        }
        renderAll();
        showToast(
          `✅ Импортировано в облако: объектов ${res.importedSites}, записей ${res.importedEntries}`
        );
      } catch (err) {
        showToast(`❌ Ошибка импорта: ${err.message || 'неверный файл'}`);
      }
    };
    reader.readAsText(file);
  }

  // --- НАВИГАЦИЯ ---
  function switchTab(targetId) {
    document.querySelectorAll('.tab-view').forEach((sec) => {
      sec.classList.toggle('active', sec.id === targetId);
    });
    document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-target') === targetId);
    });
    updateTimerUI();
    if (targetId === 'view-team') {
      syncFromServer({ silent: true });
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function switchWorkMode(mode) {
    currentWorkMode = mode;
    const btnTimer = document.getElementById('mode-btn-timer');
    const btnManual = document.getElementById('mode-btn-manual');
    const timerSec = document.getElementById('timer-section');
    const manualSec = document.getElementById('manual-time-section');
    const btnSaveManual = document.getElementById('btn-save-manual');

    if (mode === 'timer') {
      btnTimer?.classList.add('active');
      btnTimer?.setAttribute('aria-selected', 'true');
      btnManual?.classList.remove('active');
      btnManual?.setAttribute('aria-selected', 'false');
      timerSec?.classList.remove('hidden');
      manualSec?.classList.add('hidden');
      btnSaveManual?.classList.add('hidden');
    } else {
      btnManual?.classList.add('active');
      btnManual?.setAttribute('aria-selected', 'true');
      btnTimer?.classList.remove('active');
      btnTimer?.setAttribute('aria-selected', 'false');
      timerSec?.classList.add('hidden');
      manualSec?.classList.remove('hidden');
      btnSaveManual?.classList.remove('hidden');
    }
    updateTimerUI();
  }

  function renderAll() {
    if (!currentUser) return;
    updateHeader();
    renderQuickSiteChips();
    renderWorkTags();
    updateTimerUI();
    renderWorkdayCard();
    renderTodayEntries();
    renderHistoryTab();
    renderDirectoryTab();
    renderTeamTab();
    renderLegacyMigrationBanner();
  }

  // --- ПРИВЯЗКА СОБЫТИЙ ---
  function bindEvents() {
    // Темы
    document.getElementById('btn-theme-toggle')?.addEventListener('click', toggleTheme);
    document.getElementById('btn-auth-theme-toggle')?.addEventListener('click', toggleTheme);

    // Авторизация
    document.getElementById('auth-tab-login')?.addEventListener('click', () => setAuthMode('login'));
    document.getElementById('auth-tab-register')?.addEventListener('click', () => setAuthMode('register'));
    document.getElementById('auth-form')?.addEventListener('submit', submitAuthForm);
    document.getElementById('btn-auth-back')?.addEventListener('click', () => {
      if (currentUser) showAppShell();
    });
    document.getElementById('btn-save-server-url')?.addEventListener('click', () => {
      const val = document.getElementById('auth-server-url-input')?.value || '';
      customServerUrl = normalizeServerUrl(val);
      saveAccountsStore();
      showToast(customServerUrl ? `Сервер: ${customServerUrl}` : 'Используется текущий сервер');
    });

    // Шапка: кнопка аккаунта, пилюля «Сегодня», кнопка повтора синхронизации
    document.getElementById('btn-account-header')?.addEventListener('click', openAccountModal);
    document.getElementById('btn-sync-banner-retry')?.addEventListener('click', () => syncFromServer());
    document.getElementById('header-today-pill')?.addEventListener('click', () => {
      currentPeriod = 'today';
      if (isAdmin() && currentUser) {
        currentFilterUserId = currentUser.id;
      }
      document.querySelectorAll('#period-chips .period-chip').forEach((c) => {
        c.classList.toggle('active', c.getAttribute('data-period') === 'today');
      });
      document.getElementById('custom-dates-row')?.classList.add('hidden');
      renderHistoryTab();
      switchTab('view-history');
    });

    // Баннер миграции старых данных
    document.getElementById('btn-run-legacy-migration')?.addEventListener('click', runLegacyMigration);
    document.getElementById('btn-dismiss-migration')?.addEventListener('click', () => {
      if (currentUser) localStorage.setItem(getMigratedKey(currentUser.id), '1');
      document.getElementById('legacy-migration-banner')?.classList.add('hidden');
    });

    // Модальное окно переключения аккаунтов и профиля
    document.getElementById('btn-close-account-modal')?.addEventListener('click', closeAccountModal);
    document.getElementById('btn-modal-add-account')?.addEventListener('click', () => {
      closeAccountModal();
      openAuthScreen({ allowBack: true });
    });
    document.getElementById('btn-modal-edit-profile')?.addEventListener('click', openProfileModal);
    document.getElementById('btn-modal-logout')?.addEventListener('click', logoutCurrentAccount);

    document.getElementById('btn-close-profile-modal')?.addEventListener('click', closeProfileModal);
    document.getElementById('btn-cancel-profile-modal')?.addEventListener('click', closeProfileModal);
    document.getElementById('btn-save-profile-modal')?.addEventListener('click', saveProfileModal);

    // Вкладка Команда
    document.getElementById('btn-team-sync-now')?.addEventListener('click', () => syncFromServer());
    document.getElementById('btn-team-open-switcher')?.addEventListener('click', openAccountModal);
    document.getElementById('btn-team-edit-profile')?.addEventListener('click', openProfileModal);
    document.getElementById('btn-team-logout')?.addEventListener('click', logoutCurrentAccount);
    document.getElementById('btn-team-add-account')?.addEventListener('click', () => {
      openAuthScreen({ allowBack: true });
    });

    document.getElementById('btn-toggle-add-user')?.addEventListener('click', () => {
      const box = document.getElementById('inline-add-user-box');
      box?.classList.toggle('hidden');
      if (!box?.classList.contains('hidden')) {
        document.getElementById('admin-new-user-name')?.focus();
      }
    });
    document.getElementById('btn-cancel-add-user')?.addEventListener('click', () => {
      document.getElementById('inline-add-user-box')?.classList.add('hidden');
    });
    document.getElementById('btn-save-add-user')?.addEventListener('click', adminCreateUser);

    document.getElementById('toggle-allow-registration')?.addEventListener('change', async (e) => {
      const allowed = Boolean(e.target.checked);
      try {
        const res = await apiRequest('PATCH', '/api/team/settings', { allowRegistration: allowed });
        appSettings = res.settings || { allowRegistration: allowed };
        saveUserCache();
        showToast(
          allowed ? '✅ Самостоятельная регистрация включена' : '🔒 Самостоятельная регистрация отключена'
        );
      } catch (err) {
        e.target.checked = !allowed;
        showToast(`❌ ${err.message}`);
      }
    });

    // Нижняя навигация
    document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-target');
        if (target) switchTab(target);
      });
    });

    // Плавающая плашка таймера
    document.getElementById('floating-timer-click')?.addEventListener('click', () => {
      switchWorkMode('timer');
      switchTab('view-work');
    });
    document.getElementById('btn-floating-stop')?.addEventListener('click', openStopTimerModal);

    // Режим Таймер / Вручную
    document.getElementById('mode-btn-timer')?.addEventListener('click', () => switchWorkMode('timer'));
    document.getElementById('mode-btn-manual')?.addEventListener('click', () => switchWorkMode('manual'));

    // Добавление нового объекта на главной
    document.getElementById('btn-toggle-new-site')?.addEventListener('click', () => {
      const box = document.getElementById('inline-new-site-box');
      box?.classList.toggle('hidden');
      if (!box?.classList.contains('hidden')) {
        document.getElementById('new-site-name-input')?.focus();
      }
    });
    document.getElementById('btn-cancel-new-site')?.addEventListener('click', () => {
      document.getElementById('inline-new-site-box')?.classList.add('hidden');
    });
    document.getElementById('btn-save-new-site')?.addEventListener('click', () => {
      const nameInput = document.getElementById('new-site-name-input');
      const addrInput = document.getElementById('new-site-address-input');
      const noteInput = document.getElementById('new-site-note-input');
      const created = addNewSite(nameInput?.value, addrInput?.value, noteInput?.value);
      if (created) {
        if (nameInput) nameInput.value = '';
        if (addrInput) addrInput.value = '';
        if (noteInput) noteInput.value = '';
        document.getElementById('inline-new-site-box')?.classList.add('hidden');
      }
    });

    // Живой таймер
    document.getElementById('btn-start-timer')?.addEventListener('click', startTimer);
    document.getElementById('btn-stop-timer')?.addEventListener('click', openStopTimerModal);
    document.getElementById('btn-cancel-timer')?.addEventListener('click', () => {
      if (window.confirm('Сбросить текущий таймер без сохранения записи?')) {
        resetActiveTimer();
        showToast('Таймер сброшен');
      }
    });

    document.getElementById('btn-edit-timer-start')?.addEventListener('click', () => {
      const box = document.getElementById('timer-start-adjust-box');
      const input = document.getElementById('timer-custom-start-time');
      if (box && input && activeTimer.startTimestamp) {
        input.value = formatTimeHHMM(new Date(activeTimer.startTimestamp));
        box.classList.toggle('hidden');
      }
    });

    document.getElementById('btn-apply-timer-start')?.addEventListener('click', () => {
      const val = document.getElementById('timer-custom-start-time')?.value;
      if (!val || !activeTimer.startTimestamp) return;
      const [h, m] = val.split(':').map(Number);
      const adjusted = new Date(activeTimer.startTimestamp);
      adjusted.setHours(h, m, 0, 0);
      if (adjusted.getTime() > Date.now()) {
        adjusted.setDate(adjusted.getDate() - 1);
      }
      activeTimer.startTimestamp = adjusted.getTime();
      saveActiveTimer();
      startTimerLoop();
      updateTimerUI();
      document.getElementById('timer-start-adjust-box')?.classList.add('hidden');
      showToast(`Время начала изменено на ${val}`);
    });

    // Ручной режим: дата
    const manualDateInput = document.getElementById('manual-date-input');
    if (manualDateInput) {
      manualDateInput.value = getTodayISO();
      manualDateInput.addEventListener('change', () => {
        renderWorkdayCard();
        renderTodayEntries();
      });
    }
    document.getElementById('btn-date-today')?.addEventListener('click', () => {
      if (manualDateInput) manualDateInput.value = getTodayISO();
      document.getElementById('btn-date-today')?.classList.add('active');
      document.getElementById('btn-date-yesterday')?.classList.remove('active');
      renderWorkdayCard();
      renderTodayEntries();
    });
    document.getElementById('btn-date-yesterday')?.addEventListener('click', () => {
      const y = new Date();
      y.setDate(y.getDate() - 1);
      if (manualDateInput) manualDateInput.value = formatDateISO(y);
      document.getElementById('btn-date-yesterday')?.classList.add('active');
      document.getElementById('btn-date-today')?.classList.remove('active');
      renderWorkdayCard();
      renderTodayEntries();
    });

    // Рабочий день с дорогой и расчёт километров
    const previewWorkday = () => {
      const s = document.getElementById('workday-start-time')?.value || '07:00';
      const e = document.getElementById('workday-end-time')?.value || '15:30';
      const badgeEl = document.getElementById('workday-total-badge');
      if (badgeEl) badgeEl.textContent = formatDurationHuman(calcMinutesBetweenTimes(s, e));
    };
    document.getElementById('workday-start-time')?.addEventListener('input', previewWorkday);
    document.getElementById('workday-end-time')?.addEventListener('input', previewWorkday);
    document.getElementById('btn-calc-workday-km')?.addEventListener('click', () => {
      calculateDayKilometers(getActiveWorkdayDateISO());
    });
    document.getElementById('btn-save-workday')?.addEventListener('click', saveWorkdayForActiveDate);
    document.getElementById('btn-clear-workday')?.addEventListener('click', clearWorkdayForActiveDate);

    // Подрежим ручного ввода
    document.getElementById('subtab-duration')?.addEventListener('click', () => {
      manualSubMode = 'duration';
      document.getElementById('subtab-duration')?.classList.add('active');
      document.getElementById('subtab-interval')?.classList.remove('active');
      document.getElementById('manual-duration-box')?.classList.remove('hidden');
      document.getElementById('manual-interval-box')?.classList.add('hidden');
    });
    document.getElementById('subtab-interval')?.addEventListener('click', () => {
      manualSubMode = 'interval';
      document.getElementById('subtab-interval')?.classList.add('active');
      document.getElementById('subtab-duration')?.classList.remove('active');
      document.getElementById('manual-interval-box')?.classList.remove('hidden');
      document.getElementById('manual-duration-box')?.classList.add('hidden');
      updateManualIntervalCalc();
    });

    document.querySelectorAll('#duration-presets .preset-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        document.querySelectorAll('#duration-presets .preset-chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        const mins = parseInt(chip.getAttribute('data-mins') || '120', 10);
        const hInput = document.getElementById('manual-hours-input');
        const mInput = document.getElementById('manual-mins-input');
        if (hInput) hInput.value = String(Math.floor(mins / 60));
        if (mInput) mInput.value = String(mins % 60);
      });
    });

    document.getElementById('manual-start-time')?.addEventListener('input', updateManualIntervalCalc);
    document.getElementById('manual-end-time')?.addEventListener('input', updateManualIntervalCalc);

    // Шаблоны работ на главной
    document.getElementById('btn-toggle-new-tag')?.addEventListener('click', () => {
      const box = document.getElementById('inline-new-tag-box');
      box?.classList.toggle('hidden');
      if (!box?.classList.contains('hidden')) {
        document.getElementById('new-tag-input')?.focus();
      }
    });
    document.getElementById('btn-save-new-tag')?.addEventListener('click', () => {
      const input = document.getElementById('new-tag-input');
      if (addNewTag(input?.value)) {
        if (input) input.value = '';
        document.getElementById('inline-new-tag-box')?.classList.add('hidden');
      }
    });

    // Автосохранение заметки при таймере (с небольшой задержкой)
    let noteDebounceId = null;
    document.getElementById('work-note-input')?.addEventListener('input', () => {
      if (activeTimer.isRunning) {
        if (noteDebounceId) clearTimeout(noteDebounceId);
        noteDebounceId = setTimeout(saveActiveTimer, 600);
      }
    });

    document.getElementById('btn-save-manual')?.addEventListener('click', saveManualEntry);

    // Модальное окно записи
    document.getElementById('btn-close-entry-modal')?.addEventListener('click', closeEntryModal);
    document.getElementById('btn-cancel-entry-modal')?.addEventListener('click', closeEntryModal);
    document.getElementById('btn-confirm-entry-modal')?.addEventListener('click', confirmEntryModal);

    const recalcModalDuration = () => {
      const s = document.getElementById('modal-start-time')?.value;
      const e = document.getElementById('modal-end-time')?.value;
      if (s && e) {
        const rawMins = calcMinutesBetweenTimes(s, e);
        const mins = modalMode === 'finish-timer' ? roundUpToHalfHour(rawMins) : rawMins;
        document.getElementById('modal-hours-input').value = Math.floor(mins / 60);
        document.getElementById('modal-mins-input').value = mins % 60;
      }
    };
    document.getElementById('modal-start-time')?.addEventListener('input', recalcModalDuration);
    document.getElementById('modal-end-time')?.addEventListener('input', recalcModalDuration);

    // Фильтры на вкладке 2
    const todayISO = getTodayISO();
    const firstOfMonth = `${todayISO.slice(0, 8)}01`;
    const fromInput = document.getElementById('filter-date-from');
    const toInput = document.getElementById('filter-date-to');
    if (fromInput) fromInput.value = firstOfMonth;
    if (toInput) toInput.value = todayISO;

    document.querySelectorAll('#period-chips .period-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        document.querySelectorAll('#period-chips .period-chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        currentPeriod = chip.getAttribute('data-period') || 'week';
        document.getElementById('custom-dates-row')?.classList.toggle('hidden', currentPeriod !== 'custom');
        renderHistoryTab();
      });
    });

    fromInput?.addEventListener('change', renderHistoryTab);
    toInput?.addEventListener('change', renderHistoryTab);

    document.getElementById('filter-user-select')?.addEventListener('change', (e) => {
      currentFilterUserId = e.target.value;
      renderHistoryTab();
    });

    document.getElementById('filter-site-select')?.addEventListener('change', (e) => {
      currentFilterSiteId = e.target.value;
      renderHistoryTab();
    });

    // Модальное окно текстового отчёта и экспорт CSV
    document.getElementById('btn-open-text-report')?.addEventListener('click', openTextReportModal);
    document.getElementById('btn-close-report-modal')?.addEventListener('click', () => {
      document.getElementById('report-modal')?.classList.add('hidden');
    });
    document.getElementById('btn-close-report-footer')?.addEventListener('click', () => {
      document.getElementById('report-modal')?.classList.add('hidden');
    });
    document.getElementById('btn-copy-report-text')?.addEventListener('click', copyReportToClipboard);

    ['date', 'site', 'user'].forEach((group) => {
      document.getElementById(`report-group-${group}`)?.addEventListener('click', () => {
        reportGroupBy = group;
        updateReportTabButtons();
        const preview = document.getElementById('report-preview-text');
        if (preview) preview.value = generateTextReport();
      });
    });

    document.getElementById('btn-export-csv')?.addEventListener('click', exportFilteredToCSV);

    // Вкладка 3: справочник
    document.getElementById('btn-dir-add-site')?.addEventListener('click', () => {
      const nameEl = document.getElementById('dir-site-name');
      const addrEl = document.getElementById('dir-site-address');
      const noteEl = document.getElementById('dir-site-note');
      if (addNewSite(nameEl?.value, addrEl?.value, noteEl?.value)) {
        if (nameEl) nameEl.value = '';
        if (addrEl) addrEl.value = '';
        if (noteEl) noteEl.value = '';
      }
    });

    document.getElementById('btn-dir-add-tag')?.addEventListener('click', () => {
      const tagEl = document.getElementById('dir-tag-name');
      if (addNewTag(tagEl?.value)) {
        if (tagEl) tagEl.value = '';
      }
    });

    document.getElementById('btn-reset-default-tags')?.addEventListener('click', () => {
      if (window.confirm('Восстановить стандартный набор геодезических видов работ для всей команды?')) {
        DEFAULT_TAGS.forEach((t) => {
          if (!tags.includes(t)) tags.push(t);
        });
        saveUserCache();
        renderAll();
        mutateServer('POST', '/api/tags/reset', {});
        showToast('✅ Стандартные шаблоны восстановлены');
      }
    });

    // Резервное копирование
    document.getElementById('btn-backup-export')?.addEventListener('click', exportBackupJSON);
    document.getElementById('input-backup-import')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) {
        importBackupJSON(file);
        e.target.value = '';
      }
    });

    // События сети и возврата на вкладку
    window.addEventListener('online', () => {
      if (currentUser) syncFromServer({ silent: true });
    });
    window.addEventListener('offline', () => {
      syncStatus = 'offline';
      updateSyncUI();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && currentUser && navigator.onLine) {
        syncFromServer({ silent: true });
      }
    });
  }

  // Живой тик для таймеров сотрудников на вкладке «Команда»
  function startTeamLiveTimersTick() {
    if (liveTimersIntervalId) clearInterval(liveTimersIntervalId);
    liveTimersIntervalId = setInterval(() => {
      const nodes = document.querySelectorAll('[data-live-start]');
      if (nodes.length === 0) return;
      const now = Date.now();
      nodes.forEach((el) => {
        const ts = Number(el.getAttribute('data-live-start'));
        if (ts > 0) el.textContent = formatElapsedHMS(now - ts);
      });
    }, 1000);
  }

  function startBackgroundSyncLoop() {
    if (bgSyncIntervalId) clearInterval(bgSyncIntervalId);
    bgSyncIntervalId = setInterval(() => {
      if (currentUser && navigator.onLine && document.visibilityState === 'visible') {
        syncFromServer({ silent: true });
      }
    }, 60 * 1000);
  }

  function registerServiceWorker() {
    if (
      'serviceWorker' in navigator &&
      (location.protocol === 'https:' ||
        location.hostname === 'localhost' ||
        location.hostname === '127.0.0.1')
    ) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      });
    }
  }

  // --- ИНИЦИАЛИЗАЦИЯ ---
  function init() {
    initTheme();
    loadAccountsStore();
    bindEvents();
    switchWorkMode('manual');
    startTeamLiveTimersTick();
    startBackgroundSyncLoop();
    registerServiceWorker();

    const active = savedAccounts.find((a) => a.key === activeAccountKey) || savedAccounts[0];
    if (active) {
      activateAccount(active.key);
    } else {
      openAuthScreen({ allowBack: false });
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
