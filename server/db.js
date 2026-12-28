'use strict';

const fs = require('node:fs');
const path = require('node:path');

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

function openSqlite(dbPath) {
  try {
    const { DatabaseSync } = require('node:sqlite');
    return new DatabaseSync(dbPath);
  } catch (nativeErr) {
    try {
      const BetterSqlite3 = require('better-sqlite3');
      return new BetterSqlite3(dbPath);
    } catch {
      console.error(
        '[DB] Не удалось загрузить SQLite. Используйте Node.js >= 22.5 (встроенный node:sqlite) или установите better-sqlite3.'
      );
      throw nativeErr;
    }
  }
}

function createDatabase(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = process.env.DB_PATH || path.join(dataDir, 'geojournal.db');
  const db = openSqlite(dbPath);

  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'worker' CHECK (role IN ('admin', 'worker')),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sites (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      address TEXT NOT NULL DEFAULT '',
      lat REAL,
      lon REAL,
      note TEXT NOT NULL DEFAULT '',
      created_by TEXT,
      last_used_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tags (
      name TEXT PRIMARY KEY,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_by TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS entries (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      site_id TEXT NOT NULL DEFAULT '',
      site_name TEXT NOT NULL DEFAULT '',
      date TEXT NOT NULL,
      start_time TEXT NOT NULL DEFAULT '',
      end_time TEXT NOT NULL DEFAULT '',
      duration_mins INTEGER NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      note TEXT NOT NULL DEFAULT '',
      sort_order INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS workdays (
      user_id TEXT NOT NULL,
      date TEXT NOT NULL,
      start_time TEXT NOT NULL DEFAULT '',
      end_time TEXT NOT NULL DEFAULT '',
      duration_mins INTEGER NOT NULL DEFAULT 0,
      km REAL NOT NULL DEFAULT 0,
      route_summary TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, date),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS active_timers (
      user_id TEXT PRIMARY KEY,
      is_running INTEGER NOT NULL DEFAULT 0,
      start_timestamp INTEGER,
      selected_site_id TEXT NOT NULL DEFAULT '',
      selected_tags_json TEXT NOT NULL DEFAULT '[]',
      note TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_entries_user_date ON entries(user_id, date DESC, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_entries_date ON entries(date DESC, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_entries_site ON entries(site_id);
  `);

  // Безопасная авто-миграция существующей БД, если она была создана до добавления километров
  function ensureColumn(table, column, definition) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  ensureColumn('sites', 'address', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('sites', 'lat', 'REAL');
  ensureColumn('sites', 'lon', 'REAL');
  ensureColumn('entries', 'sort_order', 'INTEGER');
  ensureColumn('workdays', 'km', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('workdays', 'route_summary', "TEXT NOT NULL DEFAULT ''");

  function getSetting(key, fallback = '') {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? row.value : fallback;
  }

  function setSetting(key, value) {
    db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(key, String(value));
  }

  function runInTransaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  }

  // Настройки по умолчанию
  if (!getSetting('allow_registration')) {
    const envDefault = process.env.ALLOW_PUBLIC_REGISTRATION === 'false' ? 'false' : 'true';
    setSetting('allow_registration', envDefault);
  }

  // Начальные шаблоны видов работ (один раз при первом запуске)
  if (!getSetting('tags_seeded')) {
    const now = Date.now();
    runInTransaction(() => {
      const insertTag = db.prepare(
        'INSERT OR IGNORE INTO tags (name, sort_order, created_by, created_at) VALUES (?, ?, NULL, ?)'
      );
      DEFAULT_TAGS.forEach((tag, idx) => {
        insertTag.run(tag, idx, now);
      });
      setSetting('tags_seeded', '1');
    });
  }

  return {
    db,
    dbPath,
    DEFAULT_TAGS,
    getSetting,
    setSetting,
    runInTransaction
  };
}

module.exports = {
  createDatabase,
  DEFAULT_TAGS
};
