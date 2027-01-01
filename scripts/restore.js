// node --env-file=.env scripts/restore.js backups/planner-ДАТА.enc data/restored.db
import { readFileSync, writeFileSync } from 'node:fs';
import { loadConfig } from '../src/config.js';
import { decrypt } from '../src/db/crypto.js';

const [from, to] = process.argv.slice(2);
writeFileSync(to, decrypt(loadConfig().masterKey, readFileSync(from), 'backup'), { flag: 'wx', mode: 0o600 });
console.log(`Восстановлено в ${to}`);
