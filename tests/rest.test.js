import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from '../src/core/parser.js';
import { openDb } from '../src/db/db.js';
import { decrypt } from '../src/db/crypto.js';
import { backup } from '../src/jobs/backup.js';
import { createAi } from '../src/ai/ai.js';

const now = Date.parse('2026-12-24T12:00:00Z');

test('украинские сроки разбираются как русские', () => {
  for (const [uk, ru] of [['до пʼятниці', 'до пятницы'], ['післязавтра о 18', 'послезавтра в 18'], ['через 2 тижні', 'через 2 недели'], ['5 січня', '5 января']]) {
    const [a, b] = [uk, ru].map((s) => parse(`здати ${s}`, now));
    assert.equal(a.title, 'здати', uk);
    assert.equal(a.dueAt, b.dueAt, uk);
  }
});

test('бэкап зашифрован и восстанавливается', () => {
  for (const dbKey of ['', 'secret']) {
    const dir = mkdtempSync(join(tmpdir(), 'bk-'));
    const key = randomBytes(32);
    const db = openDb(join(dir, 'a.db'), dbKey);
    db.prepare('INSERT INTO processed_updates VALUES(5)').run();
    const file = backup(db, key, join(dir, 'b'));
    writeFileSync(join(dir, 'c.db'), decrypt(key, readFileSync(file), 'backup'));
    assert.ok(openDb(join(dir, 'c.db'), dbKey).prepare('SELECT * FROM processed_updates').get());
  }
});

test('ИИ переходит к следующему ключу Gemini', async () => {
  const used = [];
  const fetch = async (url, o) => {
    used.push(o.headers['x-goog-api-key']);
    return used.length === 1 ? { ok: false, status: 429 }
      : { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"due":"2026-12-30 10:00"}' }] } }] }) };
  };
  const now = Date.parse('2026-12-24T12:00:00Z');
  const ai = createAi({ AI_ENABLED: 'true', GEMINI_API_KEY1: 'a', GEMINI_API_KEY2: 'b' }, { fetch, now: () => now });
  assert.equal(await ai.due('после пар в среду', 'Europe/Kyiv'), Date.parse('2026-12-30T08:00:00Z'));
  assert.deepEqual(used, ['a', 'b']);
});
