'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'spice-route.db');
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS app_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    data TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS print_jobs (
    id TEXT PRIMARY KEY,
    restaurant_id TEXT NOT NULL,
    order_id TEXT,
    type TEXT NOT NULL,
    paper_width TEXT NOT NULL DEFAULT '80mm',
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    dispatch TEXT NOT NULL DEFAULT 'browser',
    printer_name TEXT,
    error TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    printed_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_print_jobs_restaurant ON print_jobs (restaurant_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    staff_id TEXT NOT NULL,
    role TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);

function nowIso() {
  return new Date().toISOString();
}

function getState() {
  const row = db.prepare('SELECT data, updated_at FROM app_state WHERE id = 1').get();
  if (!row) return null;
  try {
    return { data: JSON.parse(row.data), updatedAt: row.updated_at };
  } catch (err) {
    console.error('[db] Corrupt app_state JSON:', err.message);
    return null;
  }
}

function setState(data) {
  const updatedAt = nowIso();
  db.prepare(`
    INSERT INTO app_state (id, data, updated_at) VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
  `).run(JSON.stringify(data), updatedAt);
  return updatedAt;
}

function resetState() {
  db.prepare('DELETE FROM app_state').run();
  db.prepare('DELETE FROM sessions').run();
}

function makeId(prefix = 'ID') {
  return `${prefix}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
}

function rowToJob(row) {
  if (!row) return null;
  let payload = null;
  try { payload = JSON.parse(row.payload); } catch { payload = {}; }
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    orderId: row.order_id,
    type: row.type,
    paperWidth: row.paper_width,
    payload,
    status: row.status,
    dispatch: row.dispatch,
    printerName: row.printer_name,
    error: row.error,
    attempts: row.attempts,
    createdAt: row.created_at,
    printedAt: row.printed_at
  };
}

function createPrintJob(job) {
  const id = job.id || makeId('PRN');
  const createdAt = nowIso();
  db.prepare(`
    INSERT INTO print_jobs (id, restaurant_id, order_id, type, paper_width, payload, status, dispatch, printer_name, error, attempts, created_at, printed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    job.restaurantId,
    job.orderId || null,
    job.type || 'BILL',
    job.paperWidth || '80mm',
    JSON.stringify(job.payload || {}),
    job.status || 'queued',
    job.dispatch || 'browser',
    job.printerName || null,
    job.error || null,
    job.attempts || 0,
    createdAt,
    job.printedAt || null
  );
  return getPrintJob(id);
}

function getPrintJob(id) {
  const row = db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id);
  return rowToJob(row);
}

function listPrintJobs(restaurantId, limit = 60) {
  const safeLimit = Math.min(Math.max(Number(limit) || 60, 1), 300);
  const rows = restaurantId
    ? db.prepare('SELECT * FROM print_jobs WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT ?').all(restaurantId, safeLimit)
    : db.prepare('SELECT * FROM print_jobs ORDER BY created_at DESC LIMIT ?').all(safeLimit);
  return rows.map(rowToJob);
}

function updatePrintJob(id, patch = {}) {
  const current = getPrintJob(id);
  if (!current) return null;
  const next = {
    status: patch.status ?? current.status,
    dispatch: patch.dispatch ?? current.dispatch,
    printerName: patch.printerName ?? current.printerName,
    error: patch.error === undefined ? current.error : patch.error,
    attempts: patch.attempts ?? current.attempts,
    printedAt: patch.printedAt === undefined ? current.printedAt : patch.printedAt
  };
  db.prepare(`
    UPDATE print_jobs SET status = ?, dispatch = ?, printer_name = ?, error = ?, attempts = ?, printed_at = ? WHERE id = ?
  `).run(next.status, next.dispatch, next.printerName, next.error, next.attempts, next.printedAt, id);
  return getPrintJob(id);
}

function clearPrintJobs(restaurantId) {
  if (restaurantId) {
    db.prepare('DELETE FROM print_jobs WHERE restaurant_id = ?').run(restaurantId);
  } else {
    db.prepare('DELETE FROM print_jobs').run();
  }
}

function createSession(token, staffId, role) {
  db.prepare('INSERT INTO sessions (token, staff_id, role, created_at) VALUES (?, ?, ?, ?)').run(token, staffId, role, nowIso());
}

function deleteSession(token) {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

function getSession(token) {
  if (!token) return null;
  const row = db.prepare('SELECT token, staff_id, role, created_at FROM sessions WHERE token = ?').get(token);
  if (!row) return null;
  const created = Date.parse(row.created_at);
  const maxAgeMs = 30 * 24 * 60 * 60 * 1000;
  if (!Number.isFinite(created) || Date.now() - created > maxAgeMs) {
    deleteSession(token);
    return null;
  }
  return {
    token: row.token,
    staffId: row.staff_id,
    role: row.role,
    createdAt: row.created_at
  };
}

module.exports = {
  db,
  DB_PATH,
  getState,
  setState,
  resetState,
  createPrintJob,
  getPrintJob,
  listPrintJobs,
  updatePrintJob,
  clearPrintJobs,
  createSession,
  deleteSession,
  getSession,
  makeId
};
