'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { createDatabase, DEFAULT_TAGS } = require('./db');
const {
  getJwtSecret,
  hashPassword,
  verifyPassword,
  signToken,
  verifyToken,
  createRateLimiter
} = require('./auth');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT_DIR, 'data');
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';

const { db, dbPath, getSetting, setSetting, runInTransaction } = createDatabase(DATA_DIR);
const JWT_SECRET = getJwtSecret(DATA_DIR);
const checkAuthRate = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 30 });

const STATIC_FILES = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'application/javascript; charset=utf-8' }],
  ['/sw.js', { file: 'sw.js', type: 'application/javascript; charset=utf-8' }],
  ['/manifest.json', { file: 'manifest.json', type: 'application/manifest+json; charset=utf-8' }],
  ['/icon.svg', { file: 'icon.svg', type: 'image/svg+xml' }]
]);

function generateId() {
  return Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 160;
}

function isValidDateISO(dateStr) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''));
}

function isValidTimeHHMM(timeStr) {
  if (!timeStr) return true;
  return /^\d{2}:\d{2}$/.test(String(timeStr));
}

function sanitizeUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at
  };
}

function mapSiteRow(row) {
  return {
    id: row.id,
    name: row.name,
    address: row.address || '',
    lat: typeof row.lat === 'number' && Number.isFinite(row.lat) ? row.lat : null,
    lon: typeof row.lon === 'number' && Number.isFinite(row.lon) ? row.lon : null,
    note: row.note || '',
    createdBy: row.created_by || null,
    lastUsedAt: Number(row.last_used_at) || 0,
    createdAt: Number(row.created_at) || 0
  };
}

function mapEntryRow(row) {
  let parsedTags = [];
  try {
    const arr = JSON.parse(row.tags_json || '[]');
    if (Array.isArray(arr)) parsedTags = arr.map((t) => String(t));
  } catch {
    parsedTags = [];
  }
  return {
    id: row.id,
    userId: row.user_id,
    userName: row.user_name || '',
    userEmail: row.user_email || '',
    siteId: row.site_id || '',
    siteName: row.site_name || '',
    date: row.date,
    startTime: row.start_time || '',
    endTime: row.end_time || '',
    durationMins: Number(row.duration_mins) || 0,
    tags: parsedTags,
    note: row.note || '',
    sortOrder: typeof row.sort_order === 'number' ? row.sort_order : null,
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0
  };
}

function mapTimerRow(row) {
  if (!row || !row.is_running || !row.start_timestamp) {
    return {
      isRunning: false,
      startTimestamp: null,
      selectedSiteId: row?.selected_site_id || '',
      selectedTags: [],
      note: ''
    };
  }
  let parsedTags = [];
  try {
    const arr = JSON.parse(row.selected_tags_json || '[]');
    if (Array.isArray(arr)) parsedTags = arr.map((t) => String(t));
  } catch {
    parsedTags = [];
  }
  return {
    isRunning: true,
    startTimestamp: Number(row.start_timestamp),
    selectedSiteId: row.selected_site_id || '',
    selectedTags: parsedTags,
    note: row.note || ''
  };
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function setSecurityHeaders(res, isApi) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (isApi) {
    res.setHeader('Access-Control-Allow-Origin', CORS_ORIGIN);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Cache-Control', 'no-store');
  }
}

function sendJson(res, statusCode, payload) {
  setSecurityHeaders(res, true);
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        const err = new Error('Слишком большой размер запроса');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        const err = new Error('Некорректный формат JSON');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function authenticateRequest(req) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const payload = verifyToken(token, JWT_SECRET);
  if (!payload || !payload.sub) return null;

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub);
  if (!user || !user.is_active) return null;
  return user;
}

function getActiveAdminCount() {
  const row = db
    .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND is_active = 1")
    .get();
  return Number(row?.cnt) || 0;
}

function buildTeamUsersList(isAdmin) {
  if (!isAdmin) {
    return db
      .prepare('SELECT id, name, role, is_active FROM users WHERE is_active = 1 ORDER BY role ASC, name ASC')
      .all()
      .map((u) => ({
        id: u.id,
        name: u.name,
        role: u.role,
        isActive: Boolean(u.is_active)
      }));
  }

  const now = new Date();
  const monthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  const users = db
    .prepare('SELECT * FROM users ORDER BY is_active DESC, role ASC, created_at ASC')
    .all();

  const monthStats = new Map();
  const statsRows = db
    .prepare(
      `SELECT user_id, COUNT(*) AS entries_count, COALESCE(SUM(duration_mins), 0) AS month_mins
       FROM entries
       WHERE date LIKE ?
       GROUP BY user_id`
    )
    .all(`${monthPrefix}%`);
  statsRows.forEach((r) => {
    monthStats.set(r.user_id, {
      entriesCount: Number(r.entries_count) || 0,
      monthMins: Number(r.month_mins) || 0
    });
  });

  const timersMap = new Map();
  const timerRows = db
    .prepare('SELECT * FROM active_timers WHERE is_running = 1 AND start_timestamp IS NOT NULL')
    .all();
  timerRows.forEach((t) => {
    timersMap.set(t.user_id, mapTimerRow(t));
  });

  return users.map((u) => {
    const st = monthStats.get(u.id) || { entriesCount: 0, monthMins: 0 };
    return {
      ...sanitizeUser(u),
      monthEntriesCount: st.entriesCount,
      monthMins: st.monthMins,
      activeTimer: timersMap.get(u.id) || null
    };
  });
}

function buildBootstrapPayload(currentUser) {
  const isAdmin = currentUser.role === 'admin';
  const allowRegistration = getSetting('allow_registration', 'true') === 'true';

  const sites = db
    .prepare('SELECT * FROM sites ORDER BY last_used_at DESC, created_at DESC')
    .all()
    .map(mapSiteRow);

  const tags = db
    .prepare('SELECT name FROM tags ORDER BY sort_order ASC, created_at ASC')
    .all()
    .map((r) => r.name);

  const entries = (
    isAdmin
      ? db
          .prepare(
            `SELECT e.*, u.name AS user_name, u.email AS user_email
             FROM entries e
             LEFT JOIN users u ON u.id = e.user_id
             ORDER BY e.date DESC, e.created_at DESC`
          )
          .all()
      : db
          .prepare(
            `SELECT e.*, u.name AS user_name, u.email AS user_email
             FROM entries e
             LEFT JOIN users u ON u.id = e.user_id
             WHERE e.user_id = ?
             ORDER BY e.date DESC, e.created_at DESC`
          )
          .all(currentUser.id)
  ).map(mapEntryRow);

  const workdayRows = isAdmin
    ? db.prepare('SELECT * FROM workdays').all()
    : db.prepare('SELECT * FROM workdays WHERE user_id = ?').all(currentUser.id);

  const workdaysByUser = {};
  workdayRows.forEach((w) => {
    if (!workdaysByUser[w.user_id]) workdaysByUser[w.user_id] = {};
    workdaysByUser[w.user_id][w.date] = {
      startTime: w.start_time || '',
      endTime: w.end_time || '',
      durationMins: Number(w.duration_mins) || 0,
      km: Number(w.km) || 0,
      routeSummary: w.route_summary || ''
    };
  });

  const myTimerRow = db
    .prepare('SELECT * FROM active_timers WHERE user_id = ?')
    .get(currentUser.id);

  return {
    user: sanitizeUser(currentUser),
    settings: {
      allowRegistration
    },
    sites,
    tags,
    entries,
    workdays: workdaysByUser[currentUser.id] || {},
    workdaysByUser,
    activeTimer: mapTimerRow(myTimerRow),
    team: buildTeamUsersList(isAdmin),
    serverTime: Date.now()
  };
}

function serveStatic(req, res, pathname) {
  const entry = STATIC_FILES.get(pathname);
  if (!entry) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const filePath = path.join(ROOT_DIR, entry.file);
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    setSecurityHeaders(res, false);
    const cacheHeader =
      entry.file === 'sw.js' || entry.file === 'index.html'
        ? 'no-cache'
        : 'public, max-age=300';
    res.writeHead(200, {
      'Content-Type': entry.type,
      'Content-Length': content.length,
      'Cache-Control': cacheHeader
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(content);
  });
}

async function handleApi(req, res, urlObj) {
  const pathname = urlObj.pathname;
  const method = req.method || 'GET';

  if (method === 'OPTIONS') {
    setSecurityHeaders(res, true);
    res.writeHead(204);
    res.end();
    return;
  }

  // --- ПУБЛИЧНЫЕ ЭНДПОИНТЫ ---
  if (method === 'GET' && pathname === '/api/health') {
    const userCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM users').get()?.cnt) || 0;
    const allowRegistration = getSetting('allow_registration', 'true') === 'true';
    sendJson(res, 200, {
      ok: true,
      version: '2.0.0',
      hasUsers: userCount > 0,
      allowRegistration: userCount === 0 ? true : allowRegistration,
      time: Date.now()
    });
    return;
  }

  if (method === 'POST' && pathname === '/api/auth/register') {
    if (!checkAuthRate(getClientIp(req))) {
      sendJson(res, 429, { error: 'Слишком много попыток. Попробуйте через несколько минут.' });
      return;
    }

    const body = await readJsonBody(req);
    const email = normalizeEmail(body.email);
    const password = String(body.password || '');
    const name = String(body.name || '').trim();

    if (!name || name.length < 2 || name.length > 80) {
      sendJson(res, 400, { error: 'Укажите имя (от 2 до 80 символов).' });
      return;
    }
    if (!isValidEmail(email)) {
      sendJson(res, 400, { error: 'Укажите корректный email.' });
      return;
    }
    if (password.length < 6 || password.length > 128) {
      sendJson(res, 400, { error: 'Пароль должен содержать минимум 6 символов.' });
      return;
    }

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      sendJson(res, 409, { error: 'Аккаунт с таким email уже существует.' });
      return;
    }

    const userCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM users').get()?.cnt) || 0;
    const allowRegistration = getSetting('allow_registration', 'true') === 'true';
    if (userCount > 0 && !allowRegistration) {
      sendJson(res, 403, {
        error: 'Самостоятельная регистрация отключена руководителем. Попросите создать аккаунт в разделе «Команда».'
      });
      return;
    }

    const now = Date.now();
    const role = userCount === 0 ? 'admin' : 'worker';
    const userId = generateId();
    const passwordHash = hashPassword(password);

    db.prepare(
      `INSERT INTO users (id, email, name, password_hash, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(userId, email, name, passwordHash, role, now, now);

    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    const token = signToken({ sub: userRow.id, role: userRow.role }, JWT_SECRET);

    sendJson(res, 201, {
      token,
      user: sanitizeUser(userRow)
    });
    return;
  }

  if (method === 'POST' && pathname === '/api/auth/login') {
    if (!checkAuthRate(getClientIp(req))) {
      sendJson(res, 429, { error: 'Слишком много попыток входа. Попробуйте позже.' });
      return;
    }

    const body = await readJsonBody(req);
    const email = normalizeEmail(body.email);
    const password = String(body.password || '');

    if (!email || !password) {
      sendJson(res, 400, { error: 'Введите email и пароль.' });
      return;
    }

    const userRow = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!userRow || !verifyPassword(password, userRow.password_hash)) {
      sendJson(res, 401, { error: 'Неверный email или пароль.' });
      return;
    }
    if (!userRow.is_active) {
      sendJson(res, 403, { error: 'Аккаунт отключён руководителем.' });
      return;
    }

    const token = signToken({ sub: userRow.id, role: userRow.role }, JWT_SECRET);
    sendJson(res, 200, {
      token,
      user: sanitizeUser(userRow)
    });
    return;
  }

  // --- АВТОРИЗОВАННЫЕ ЭНДПОИНТЫ ---
  const currentUser = authenticateRequest(req);
  if (!currentUser) {
    sendJson(res, 401, { error: 'Требуется вход в аккаунт.' });
    return;
  }
  const isAdmin = currentUser.role === 'admin';

  if (method === 'GET' && pathname === '/api/auth/me') {
    sendJson(res, 200, {
      user: sanitizeUser(currentUser),
      settings: {
        allowRegistration: getSetting('allow_registration', 'true') === 'true'
      }
    });
    return;
  }

  if (method === 'PATCH' && pathname === '/api/auth/me') {
    const body = await readJsonBody(req);
    const now = Date.now();
    let nextName = currentUser.name;
    let nextPasswordHash = currentUser.password_hash;

    if (typeof body.name === 'string') {
      const trimmed = body.name.trim();
      if (trimmed.length < 2 || trimmed.length > 80) {
        sendJson(res, 400, { error: 'Имя должно быть от 2 до 80 символов.' });
        return;
      }
      nextName = trimmed;
    }

    if (typeof body.newPassword === 'string' && body.newPassword.length > 0) {
      if (body.newPassword.length < 6 || body.newPassword.length > 128) {
        sendJson(res, 400, { error: 'Новый пароль должен содержать минимум 6 символов.' });
        return;
      }
      if (!verifyPassword(String(body.currentPassword || ''), currentUser.password_hash)) {
        sendJson(res, 400, { error: 'Неверный текущий пароль.' });
        return;
      }
      nextPasswordHash = hashPassword(body.newPassword);
    }

    db.prepare('UPDATE users SET name = ?, password_hash = ?, updated_at = ? WHERE id = ?').run(
      nextName,
      nextPasswordHash,
      now,
      currentUser.id
    );

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(currentUser.id);
    sendJson(res, 200, { user: sanitizeUser(updated) });
    return;
  }

  if (method === 'GET' && pathname === '/api/bootstrap') {
    sendJson(res, 200, buildBootstrapPayload(currentUser));
    return;
  }

  // --- ОБЪЕКТЫ (ОБЩИЕ ДЛЯ КОМАНДЫ) ---
  if (method === 'POST' && pathname === '/api/sites') {
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    const address = String(body.address || '').trim();
    const lat = typeof body.lat === 'number' && Number.isFinite(body.lat) ? body.lat : null;
    const lon = typeof body.lon === 'number' && Number.isFinite(body.lon) ? body.lon : null;
    const note = String(body.note || '').trim();
    if (!name || name.length > 160) {
      sendJson(res, 400, { error: 'Укажите название объекта.' });
      return;
    }

    const existing = db
      .prepare('SELECT * FROM sites WHERE LOWER(name) = LOWER(?)')
      .get(name);
    const now = Date.now();

    if (existing) {
      const nextNote = note && !existing.note ? note : existing.note;
      const nextAddress = address && !existing.address ? address : existing.address || '';
      const nextLat = lat !== null && existing.lat === null ? lat : existing.lat;
      const nextLon = lon !== null && existing.lon === null ? lon : existing.lon;
      db.prepare(
        'UPDATE sites SET address = ?, lat = ?, lon = ?, note = ?, last_used_at = ?, updated_at = ? WHERE id = ?'
      ).run(nextAddress, nextLat, nextLon, nextNote, now, now, existing.id);
      const updated = db.prepare('SELECT * FROM sites WHERE id = ?').get(existing.id);
      sendJson(res, 200, { site: mapSiteRow(updated), existed: true });
      return;
    }

    const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim().slice(0, 64) : generateId();
    db.prepare(
      `INSERT INTO sites (id, name, address, lat, lon, note, created_by, last_used_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, name, address, lat, lon, note, currentUser.id, now, now, now);

    const created = db.prepare('SELECT * FROM sites WHERE id = ?').get(id);
    sendJson(res, 201, { site: mapSiteRow(created), existed: false });
    return;
  }

  const siteMatch = pathname.match(/^\/api\/sites\/([^/]+)$/);
  if (siteMatch) {
    const siteId = decodeURIComponent(siteMatch[1]);
    const existing = db.prepare('SELECT * FROM sites WHERE id = ?').get(siteId);
    if (!existing) {
      sendJson(res, 404, { error: 'Объект не найден.' });
      return;
    }

    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const nextName =
        typeof body.name === 'string' ? body.name.trim() : existing.name;
      const nextAddress =
        typeof body.address === 'string' ? body.address.trim() : (existing.address || '');
      const nextLat =
        body.lat === null
          ? null
          : typeof body.lat === 'number' && Number.isFinite(body.lat)
            ? body.lat
            : existing.lat;
      const nextLon =
        body.lon === null
          ? null
          : typeof body.lon === 'number' && Number.isFinite(body.lon)
            ? body.lon
            : existing.lon;
      const nextNote =
        typeof body.note === 'string' ? body.note.trim() : existing.note;
      const nextLastUsed =
        typeof body.lastUsedAt === 'number' ? body.lastUsedAt : existing.last_used_at;

      if (!nextName || nextName.length > 160) {
        sendJson(res, 400, { error: 'Некорректное название объекта.' });
        return;
      }

      const now = Date.now();
      db.prepare(
        'UPDATE sites SET name = ?, address = ?, lat = ?, lon = ?, note = ?, last_used_at = ?, updated_at = ? WHERE id = ?'
      ).run(nextName, nextAddress, nextLat, nextLon, nextNote, nextLastUsed, now, siteId);

      // Обновляем отображаемое название объекта в существующих записях
      if (nextName !== existing.name) {
        db.prepare('UPDATE entries SET site_name = ? WHERE site_id = ?').run(nextName, siteId);
      }

      const updated = db.prepare('SELECT * FROM sites WHERE id = ?').get(siteId);
      sendJson(res, 200, { site: mapSiteRow(updated) });
      return;
    }

    if (method === 'DELETE') {
      if (!isAdmin && existing.created_by !== currentUser.id) {
        sendJson(res, 403, { error: 'Удалить общий объект может руководитель или автор объекта.' });
        return;
      }
      db.prepare('DELETE FROM sites WHERE id = ?').run(siteId);
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  // --- ШАБЛОНЫ ВИДОВ РАБОТ (ОБЩИЕ) ---
  if (method === 'POST' && pathname === '/api/tags') {
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    if (!name || name.length > 80) {
      sendJson(res, 400, { error: 'Укажите название вида работ.' });
      return;
    }
    const maxOrder = Number(db.prepare('SELECT MAX(sort_order) AS m FROM tags').get()?.m) || 0;
    db.prepare(
      'INSERT OR IGNORE INTO tags (name, sort_order, created_by, created_at) VALUES (?, ?, ?, ?)'
    ).run(name, maxOrder + 1, currentUser.id, Date.now());
    const tags = db
      .prepare('SELECT name FROM tags ORDER BY sort_order ASC, created_at ASC')
      .all()
      .map((r) => r.name);
    sendJson(res, 201, { tags });
    return;
  }

  if (method === 'POST' && pathname === '/api/tags/reset') {
    const now = Date.now();
    runInTransaction(() => {
      const insertTag = db.prepare(
        'INSERT OR IGNORE INTO tags (name, sort_order, created_by, created_at) VALUES (?, ?, ?, ?)'
      );
      DEFAULT_TAGS.forEach((tag, idx) => {
        insertTag.run(tag, idx, currentUser.id, now);
      });
    });
    const tags = db
      .prepare('SELECT name FROM tags ORDER BY sort_order ASC, created_at ASC')
      .all()
      .map((r) => r.name);
    sendJson(res, 200, { tags });
    return;
  }

  const tagMatch = pathname.match(/^\/api\/tags\/(.+)$/);
  if (method === 'DELETE' && tagMatch) {
    const tagName = decodeURIComponent(tagMatch[1]);
    db.prepare('DELETE FROM tags WHERE name = ?').run(tagName);
    const tags = db
      .prepare('SELECT name FROM tags ORDER BY sort_order ASC, created_at ASC')
      .all()
      .map((r) => r.name);
    sendJson(res, 200, { tags });
    return;
  }

  // --- ИЗМЕНЕНИЕ ПОРЯДКА ЗАПИСЕЙ В МАРШРУТЕ ДНЯ ---
  if (method === 'PUT' && pathname === '/api/entries/reorder') {
    const body = await readJsonBody(req);
    const orderedIds = Array.isArray(body.orderedIds) ? body.orderedIds.map(String) : [];
    if (orderedIds.length === 0) {
      sendJson(res, 400, { error: 'Пустой список записей.' });
      return;
    }
    const now = Date.now();
    runInTransaction(() => {
      const findStmt = db.prepare('SELECT id, user_id FROM entries WHERE id = ?');
      const updStmt = db.prepare('UPDATE entries SET sort_order = ?, updated_at = ? WHERE id = ?');
      orderedIds.forEach((eid, idx) => {
        const row = findStmt.get(eid);
        if (!row) return;
        if (!isAdmin && row.user_id !== currentUser.id) return;
        updStmt.run(idx + 1, now, eid);
      });
    });
    sendJson(res, 200, { ok: true });
    return;
  }

  // --- ЗАПИСИ ВЫЕЗДОВ ---
  if (method === 'POST' && pathname === '/api/entries') {
    const body = await readJsonBody(req);
    const targetUserId = isAdmin && typeof body.userId === 'string' && body.userId ? body.userId : currentUser.id;
    const siteId = String(body.siteId || '').trim();
    const date = String(body.date || '').trim();
    const startTime = String(body.startTime || '').trim();
    const endTime = String(body.endTime || '').trim();
    const durationMins = Math.round(Number(body.durationMins) || 0);
    const tags = Array.isArray(body.tags) ? body.tags.map((t) => String(t).trim()).filter(Boolean) : [];
    const note = String(body.note || '').trim();
    const sortOrder = typeof body.sortOrder === 'number' && Number.isFinite(body.sortOrder) ? Math.round(body.sortOrder) : null;

    if (!isValidDateISO(date)) {
      sendJson(res, 400, { error: 'Некорректная дата записи.' });
      return;
    }
    if (!isValidTimeHHMM(startTime) || !isValidTimeHHMM(endTime)) {
      sendJson(res, 400, { error: 'Некорректный формат времени.' });
      return;
    }
    if (durationMins <= 0 || durationMins > 24 * 60) {
      sendJson(res, 400, { error: 'Длительность должна быть больше 0 минут.' });
      return;
    }

    const siteRow = siteId ? db.prepare('SELECT * FROM sites WHERE id = ?').get(siteId) : null;
    const siteName = siteRow ? siteRow.name : String(body.siteName || 'Без названия').trim();

    const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim().slice(0, 64) : generateId();
    const existingById = db.prepare('SELECT id, user_id FROM entries WHERE id = ?').get(id);
    if (existingById && !isAdmin && existingById.user_id !== currentUser.id) {
      sendJson(res, 403, { error: 'Нет доступа к этой записи.' });
      return;
    }

    const now = Date.now();
    const createdAt = typeof body.createdAt === 'number' && body.createdAt > 0 ? body.createdAt : now;

    db.prepare(
      `INSERT INTO entries (id, user_id, site_id, site_name, date, start_time, end_time, duration_mins, tags_json, note, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         site_id = excluded.site_id,
         site_name = excluded.site_name,
         date = excluded.date,
         start_time = excluded.start_time,
         end_time = excluded.end_time,
         duration_mins = excluded.duration_mins,
         tags_json = excluded.tags_json,
         note = excluded.note,
         sort_order = COALESCE(excluded.sort_order, entries.sort_order),
         updated_at = excluded.updated_at`
    ).run(
      id,
      targetUserId,
      siteId,
      siteName,
      date,
      startTime,
      endTime,
      durationMins,
      JSON.stringify(tags),
      note,
      sortOrder,
      createdAt,
      now
    );

    if (siteRow) {
      db.prepare('UPDATE sites SET last_used_at = ? WHERE id = ?').run(now, siteRow.id);
    }

    const created = db
      .prepare(
        `SELECT e.*, u.name AS user_name, u.email AS user_email
         FROM entries e LEFT JOIN users u ON u.id = e.user_id
         WHERE e.id = ?`
      )
      .get(id);

    sendJson(res, 201, { entry: mapEntryRow(created) });
    return;
  }

  const entryMatch = pathname.match(/^\/api\/entries\/([^/]+)$/);
  if (entryMatch) {
    const entryId = decodeURIComponent(entryMatch[1]);
    const existing = db.prepare('SELECT * FROM entries WHERE id = ?').get(entryId);
    if (!existing) {
      sendJson(res, 404, { error: 'Запись не найдена.' });
      return;
    }
    if (!isAdmin && existing.user_id !== currentUser.id) {
      sendJson(res, 403, { error: 'Нет доступа к чужой записи.' });
      return;
    }

    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const siteId = typeof body.siteId === 'string' ? body.siteId.trim() : existing.site_id;
      const date = typeof body.date === 'string' ? body.date.trim() : existing.date;
      const startTime = typeof body.startTime === 'string' ? body.startTime.trim() : existing.start_time;
      const endTime = typeof body.endTime === 'string' ? body.endTime.trim() : existing.end_time;
      const durationMins =
        body.durationMins !== undefined ? Math.round(Number(body.durationMins) || 0) : existing.duration_mins;
      const tagsJson = Array.isArray(body.tags)
        ? JSON.stringify(body.tags.map((t) => String(t).trim()).filter(Boolean))
        : existing.tags_json;
      const note = typeof body.note === 'string' ? body.note.trim() : existing.note;

      if (!isValidDateISO(date) || !isValidTimeHHMM(startTime) || !isValidTimeHHMM(endTime)) {
        sendJson(res, 400, { error: 'Некорректная дата или время.' });
        return;
      }
      if (durationMins <= 0 || durationMins > 24 * 60) {
        sendJson(res, 400, { error: 'Длительность должна быть больше 0 минут.' });
        return;
      }

      const siteRow = siteId ? db.prepare('SELECT * FROM sites WHERE id = ?').get(siteId) : null;
      const siteName = siteRow
        ? siteRow.name
        : typeof body.siteName === 'string' && body.siteName.trim()
          ? body.siteName.trim()
          : existing.site_name;

      db.prepare(
        `UPDATE entries
         SET site_id = ?, site_name = ?, date = ?, start_time = ?, end_time = ?, duration_mins = ?, tags_json = ?, note = ?, updated_at = ?
         WHERE id = ?`
      ).run(siteId, siteName, date, startTime, endTime, durationMins, tagsJson, note, Date.now(), entryId);

      const updated = db
        .prepare(
          `SELECT e.*, u.name AS user_name, u.email AS user_email
           FROM entries e LEFT JOIN users u ON u.id = e.user_id
           WHERE e.id = ?`
        )
        .get(entryId);
      sendJson(res, 200, { entry: mapEntryRow(updated) });
      return;
    }

    if (method === 'DELETE') {
      db.prepare('DELETE FROM entries WHERE id = ?').run(entryId);
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  // --- ОБЩЕЕ ВРЕМЯ РАБОЧЕГО ДНЯ (С ДОРОГОЙ) ---
  const workdayMatch = pathname.match(/^\/api\/workdays\/(\d{4}-\d{2}-\d{2})$/);
  if (workdayMatch) {
    const dateISO = workdayMatch[1];

    if (method === 'PUT') {
      const body = await readJsonBody(req);
      const targetUserId =
        isAdmin && typeof body.userId === 'string' && body.userId ? body.userId : currentUser.id;
      const startTime = String(body.startTime || '').trim();
      const endTime = String(body.endTime || '').trim();
      const durationMins = Math.max(0, Math.round(Number(body.durationMins) || 0));
      const kmRaw = Number(body.km);
      const km = Number.isFinite(kmRaw) && kmRaw > 0 ? Math.round(kmRaw * 10) / 10 : 0;
      const routeSummary = String(body.routeSummary || '').trim().slice(0, 1000);

      if (!isValidTimeHHMM(startTime) || !isValidTimeHHMM(endTime) || (durationMins <= 0 && km <= 0) || durationMins > 24 * 60) {
        sendJson(res, 400, { error: 'Укажите корректное время рабочего дня или пробег.' });
        return;
      }

      db.prepare(
        `INSERT INTO workdays (user_id, date, start_time, end_time, duration_mins, km, route_summary, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, date) DO UPDATE SET
           start_time = excluded.start_time,
           end_time = excluded.end_time,
           duration_mins = excluded.duration_mins,
           km = excluded.km,
           route_summary = excluded.route_summary,
           updated_at = excluded.updated_at`
      ).run(targetUserId, dateISO, startTime, endTime, durationMins, km, routeSummary, Date.now());

      sendJson(res, 200, {
        userId: targetUserId,
        date: dateISO,
        workday: { startTime, endTime, durationMins, km, routeSummary }
      });
      return;
    }

    if (method === 'DELETE') {
      const requestedUserId = urlObj.searchParams.get('userId');
      const targetUserId = isAdmin && requestedUserId ? requestedUserId : currentUser.id;
      db.prepare('DELETE FROM workdays WHERE user_id = ? AND date = ?').run(targetUserId, dateISO);
      sendJson(res, 200, { ok: true, userId: targetUserId, date: dateISO });
      return;
    }
  }

  // --- АКТИВНЫЙ ТАЙМЕР ---
  if (method === 'PUT' && pathname === '/api/timer') {
    const body = await readJsonBody(req);
    const isRunning = Boolean(body.isRunning && body.startTimestamp);
    const startTimestamp = isRunning ? Number(body.startTimestamp) : null;
    const selectedSiteId = String(body.selectedSiteId || '');
    const selectedTags = Array.isArray(body.selectedTags) ? body.selectedTags.map(String) : [];
    const note = String(body.note || '');

    db.prepare(
      `INSERT INTO active_timers (user_id, is_running, start_timestamp, selected_site_id, selected_tags_json, note, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         is_running = excluded.is_running,
         start_timestamp = excluded.start_timestamp,
         selected_site_id = excluded.selected_site_id,
         selected_tags_json = excluded.selected_tags_json,
         note = excluded.note,
         updated_at = excluded.updated_at`
    ).run(
      currentUser.id,
      isRunning ? 1 : 0,
      startTimestamp,
      selectedSiteId,
      JSON.stringify(selectedTags),
      note,
      Date.now()
    );

    sendJson(res, 200, { ok: true });
    return;
  }

  if (method === 'DELETE' && pathname === '/api/timer') {
    db.prepare('DELETE FROM active_timers WHERE user_id = ?').run(currentUser.id);
    sendJson(res, 200, { ok: true });
    return;
  }

  // --- ИМПОРТ ЛОКАЛЬНЫХ ДАННЫХ / РЕЗЕРВНОЙ КОПИИ В ОБЛАКО ---
  if (method === 'POST' && pathname === '/api/import') {
    const body = await readJsonBody(req, 5 * 1024 * 1024);
    const inSites = Array.isArray(body.sites) ? body.sites : [];
    const inTags = Array.isArray(body.tags) ? body.tags : [];
    const inEntries = Array.isArray(body.entries) ? body.entries : [];
    const inWorkdays = body.workdays && typeof body.workdays === 'object' ? body.workdays : {};

    let importedSites = 0;
    let importedEntries = 0;
    let importedWorkdays = 0;

    runInTransaction(() => {
      const now = Date.now();
      const siteIdRemap = new Map();

      const findSiteByName = db.prepare('SELECT id FROM sites WHERE LOWER(name) = LOWER(?)');
      const findSiteById = db.prepare('SELECT id FROM sites WHERE id = ?');
      const insertSite = db.prepare(
        `INSERT INTO sites (id, name, address, lat, lon, note, created_by, last_used_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const s of inSites) {
        const name = String(s?.name || '').trim();
        if (!name) continue;
        const oldId = String(s?.id || '').trim();
        const byName = findSiteByName.get(name);
        if (byName) {
          if (oldId) siteIdRemap.set(oldId, byName.id);
          continue;
        }
        let targetId = oldId && !findSiteById.get(oldId) ? oldId.slice(0, 64) : generateId();
        const lat = typeof s?.lat === 'number' && Number.isFinite(s.lat) ? s.lat : null;
        const lon = typeof s?.lon === 'number' && Number.isFinite(s.lon) ? s.lon : null;
        insertSite.run(
          targetId,
          name.slice(0, 160),
          String(s?.address || '').trim(),
          lat,
          lon,
          String(s?.note || '').trim(),
          currentUser.id,
          Number(s?.lastUsedAt) || now,
          Number(s?.createdAt) || now,
          now
        );
        if (oldId) siteIdRemap.set(oldId, targetId);
        importedSites += 1;
      }

      const maxOrderRow = db.prepare('SELECT MAX(sort_order) AS m FROM tags').get();
      let sortOrder = (Number(maxOrderRow?.m) || 0) + 1;
      const insertTag = db.prepare(
        'INSERT OR IGNORE INTO tags (name, sort_order, created_by, created_at) VALUES (?, ?, ?, ?)'
      );
      for (const t of inTags) {
        const name = String(t || '').trim();
        if (!name) continue;
        insertTag.run(name.slice(0, 80), sortOrder++, currentUser.id, now);
      }

      const insertEntry = db.prepare(
        `INSERT OR IGNORE INTO entries
         (id, user_id, site_id, site_name, date, start_time, end_time, duration_mins, tags_json, note, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const e of inEntries) {
        const date = String(e?.date || '').trim();
        const durationMins = Math.round(Number(e?.durationMins) || 0);
        if (!isValidDateISO(date) || durationMins <= 0) continue;
        const rawSiteId = String(e?.siteId || '');
        const mappedSiteId = siteIdRemap.get(rawSiteId) || rawSiteId;
        const entryId =
          typeof e?.id === 'string' && e.id.trim() ? e.id.trim().slice(0, 64) : generateId();
        const entryTags = Array.isArray(e?.tags) ? e.tags.map(String) : [];
        const sortOrder = typeof e?.sortOrder === 'number' && Number.isFinite(e.sortOrder) ? Math.round(e.sortOrder) : null;
        const resInsert = insertEntry.run(
          entryId,
          currentUser.id,
          mappedSiteId,
          String(e?.siteName || '').trim(),
          date,
          String(e?.startTime || '').trim(),
          String(e?.endTime || '').trim(),
          durationMins,
          JSON.stringify(entryTags),
          String(e?.note || '').trim(),
          sortOrder,
          Number(e?.createdAt) || now,
          now
        );
        if (resInsert.changes > 0) importedEntries += 1;
      }

      const upsertWorkday = db.prepare(
        `INSERT INTO workdays (user_id, date, start_time, end_time, duration_mins, km, route_summary, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, date) DO UPDATE SET
           start_time = excluded.start_time,
           end_time = excluded.end_time,
           duration_mins = excluded.duration_mins,
           km = excluded.km,
           route_summary = excluded.route_summary,
           updated_at = excluded.updated_at`
      );
      for (const [dateISO, wd] of Object.entries(inWorkdays)) {
        if (!isValidDateISO(dateISO) || !wd || typeof wd !== 'object') continue;
        const durationMins = Math.max(0, Math.round(Number(wd.durationMins) || 0));
        const kmRaw = Number(wd.km);
        const km = Number.isFinite(kmRaw) && kmRaw > 0 ? Math.round(kmRaw * 10) / 10 : 0;
        if (durationMins <= 0 && km <= 0) continue;
        upsertWorkday.run(
          currentUser.id,
          dateISO,
          String(wd.startTime || '07:00'),
          String(wd.endTime || '15:30'),
          durationMins,
          km,
          String(wd.routeSummary || '').trim().slice(0, 1000),
          now
        );
        importedWorkdays += 1;
      }
    });

    sendJson(res, 200, {
      ok: true,
      importedSites,
      importedEntries,
      importedWorkdays,
      bootstrap: buildBootstrapPayload(currentUser)
    });
    return;
  }

  // --- УПРАВЛЕНИЕ КОМАНДОЙ (ТОЛЬКО РУКОВОДИТЕЛЬ) ---
  if (pathname.startsWith('/api/team/')) {
    if (!isAdmin) {
      sendJson(res, 403, { error: 'Доступно только руководителю.' });
      return;
    }

    if (method === 'GET' && pathname === '/api/team/users') {
      sendJson(res, 200, {
        users: buildTeamUsersList(true),
        settings: {
          allowRegistration: getSetting('allow_registration', 'true') === 'true'
        }
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/team/users') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      const email = normalizeEmail(body.email);
      const password = String(body.password || '');
      const role = body.role === 'admin' ? 'admin' : 'worker';

      if (name.length < 2 || name.length > 80) {
        sendJson(res, 400, { error: 'Укажите имя сотрудника (от 2 символов).' });
        return;
      }
      if (!isValidEmail(email)) {
        sendJson(res, 400, { error: 'Укажите корректный email.' });
        return;
      }
      if (password.length < 6 || password.length > 128) {
        sendJson(res, 400, { error: 'Пароль должен быть не короче 6 символов.' });
        return;
      }

      const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
      if (existing) {
        sendJson(res, 409, { error: 'Пользователь с таким email уже существует.' });
        return;
      }

      const now = Date.now();
      const id = generateId();
      db.prepare(
        `INSERT INTO users (id, email, name, password_hash, role, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
      ).run(id, email, name, hashPassword(password), role, now, now);

      sendJson(res, 201, { users: buildTeamUsersList(true) });
      return;
    }

    if (method === 'PATCH' && pathname === '/api/team/settings') {
      const body = await readJsonBody(req);
      if (typeof body.allowRegistration === 'boolean') {
        setSetting('allow_registration', body.allowRegistration ? 'true' : 'false');
      }
      sendJson(res, 200, {
        settings: {
          allowRegistration: getSetting('allow_registration', 'true') === 'true'
        }
      });
      return;
    }

    const userMatch = pathname.match(/^\/api\/team\/users\/([^/]+)$/);
    if (userMatch) {
      const targetId = decodeURIComponent(userMatch[1]);
      const targetUser = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
      if (!targetUser) {
        sendJson(res, 404, { error: 'Сотрудник не найден.' });
        return;
      }

      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const nextName = typeof body.name === 'string' ? body.name.trim() : targetUser.name;
        const nextRole =
          body.role === 'admin' || body.role === 'worker' ? body.role : targetUser.role;
        const nextActive =
          typeof body.isActive === 'boolean' ? (body.isActive ? 1 : 0) : targetUser.is_active;
        let nextHash = targetUser.password_hash;

        if (nextName.length < 2 || nextName.length > 80) {
          sendJson(res, 400, { error: 'Некорректное имя.' });
          return;
        }

        const wasActiveAdmin = targetUser.role === 'admin' && targetUser.is_active === 1;
        const willBeActiveAdmin = nextRole === 'admin' && nextActive === 1;
        if (wasActiveAdmin && !willBeActiveAdmin && getActiveAdminCount() <= 1) {
          sendJson(res, 400, { error: 'В системе должен оставаться хотя бы один активный руководитель.' });
          return;
        }

        if (typeof body.password === 'string' && body.password.length > 0) {
          if (body.password.length < 6 || body.password.length > 128) {
            sendJson(res, 400, { error: 'Пароль должен содержать минимум 6 символов.' });
            return;
          }
          nextHash = hashPassword(body.password);
        }

        db.prepare(
          'UPDATE users SET name = ?, role = ?, is_active = ?, password_hash = ?, updated_at = ? WHERE id = ?'
        ).run(nextName, nextRole, nextActive, nextHash, Date.now(), targetId);

        sendJson(res, 200, { users: buildTeamUsersList(true) });
        return;
      }

      if (method === 'DELETE') {
        if (targetId === currentUser.id) {
          sendJson(res, 400, { error: 'Нельзя удалить собственный аккаунт.' });
          return;
        }
        if (targetUser.role === 'admin' && targetUser.is_active === 1 && getActiveAdminCount() <= 1) {
          sendJson(res, 400, { error: 'Нельзя удалить последнего руководителя.' });
          return;
        }
        db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
        sendJson(res, 200, { users: buildTeamUsersList(true) });
        return;
      }
    }
  }

  sendJson(res, 404, { error: 'API маршрут не найден.' });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname.startsWith('/api/')) {
      await handleApi(req, res, urlObj);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    serveStatic(req, res, urlObj.pathname);
  } catch (err) {
    const status = err && err.statusCode ? err.statusCode : 500;
    const message =
      status >= 500 ? 'Внутренняя ошибка сервера.' : err.message || 'Ошибка запроса.';
    if (status >= 500) {
      console.error('[SERVER ERROR]', err);
    }
    if (!res.headersSent) {
      sendJson(res, status, { error: message });
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`ГеоЖурнал Онлайн запущен: http://${HOST}:${PORT}`);
  console.log(`База данных SQLite: ${dbPath}`);
});
