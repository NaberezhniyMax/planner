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

test('ИИ переходит к следующему провайдеру', async () => {
  const fetch = async (url) => (url.includes('groq') ? { ok: false, status: 429 }
    : { ok: true, json: async () => ({ choices: [{ message: { content: '{"due":"2026-12-30 10:00"}' } }] }) });
  const ai = createAi({ AI_ENABLED: 'true', GROQ_API_KEY: 'k', GROQ_MODEL: 'm', GEMINI_API_KEY: 'k', GEMINI_MODEL: 'm' }, { fetch, now: () => now });
  assert.equal(await ai.due('после пар в среду', 'Europe/Kyiv'), Date.parse('2026-12-30T08:00:00Z'));
});
