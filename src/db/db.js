import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, tz TEXT NOT NULL DEFAULT 'Europe/Kyiv',
  settings TEXT NOT NULL DEFAULT '{}', ui TEXT NOT NULL DEFAULT '{}',
  dek BLOB NOT NULL, key_ver INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS tasks(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title BLOB NOT NULL, note BLOB,
  priority INTEGER NOT NULL DEFAULT 5 CHECK(priority BETWEEN 1 AND 10),
  due_at INTEGER, has_time INTEGER NOT NULL DEFAULT 0, repeat TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','done','deleted')),
  source_msg_id INTEGER, version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, done_at INTEGER);
CREATE TABLE IF NOT EXISTS reminders(
  id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  fire_at INTEGER NOT NULL, offset_min INTEGER, sent_at INTEGER);
CREATE TABLE IF NOT EXISTS bot_messages(
  user_id INTEGER, message_id INTEGER, kind TEXT, part INTEGER,
  hash TEXT, sent_at INTEGER, delete_at INTEGER, PRIMARY KEY(user_id, message_id));
CREATE TABLE IF NOT EXISTS render_map(user_id INTEGER, num INTEGER, task_id INTEGER, PRIMARY KEY(user_id, num));
CREATE TABLE IF NOT EXISTS undo(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, data TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS calendar_tokens(user_id INTEGER PRIMARY KEY, token_hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS processed_updates(update_id INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS logins(code TEXT PRIMARY KEY, secret_hash TEXT NOT NULL UNIQUE, user_id INTEGER, expires_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ix_tasks ON tasks(user_id, status, due_at);
CREATE INDEX IF NOT EXISTS ix_rem ON reminders(fire_at) WHERE sent_at IS NULL;
`;

export function openDb(path, dbKey) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  if (dbKey) db.pragma(`key='${dbKey.replaceAll("'", "''")}'`);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA);
  return db;
}
