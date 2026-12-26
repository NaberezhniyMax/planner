// Ежедневный зашифрованный бэкап; хранится 7 последних.
import { mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { encrypt } from '../db/crypto.js';

export function backup(db, masterKey, dir, date = new Date()) {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, 'tmp.db');
  rmSync(tmp, { force: true });
  db.prepare('VACUUM INTO ?').run(tmp);
  const file = join(dir, `planner-${date.toISOString().slice(0, 10)}.enc`);
  writeFileSync(file, encrypt(masterKey, readFileSync(tmp), 'backup'), { mode: 0o600 });
  rmSync(tmp);
  for (const old of readdirSync(dir).filter((f) => /^planner-.*\.enc$/.test(f)).sort().slice(0, -7)) rmSync(join(dir, old));
  return file;
}
