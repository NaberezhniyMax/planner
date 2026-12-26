import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { openDb } from '../src/db/db.js';
import { createStore } from '../src/core/tasks.js';
import { createServer } from '../src/api/server.js';

function initData(uid, token = '1:test') {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: uid }) });
  const key = createHmac('sha256', 'WebAppData').update(token).digest();
  p.set('hash', createHmac('sha256', key).update([...p].map(([k, v]) => `${k}=${v}`).sort().join('\n')).digest('hex'));
  return p.toString();
}

test('API: подпись, создание, 409 и чужие задачи', async () => {
  const db = openDb(':memory:', '');
  const app = createServer({ store: createStore(db, randomBytes(32)), chat: { sync: async () => {} }, token: '1:test' });
  const call = (method, url, payload, data = initData(7)) => app.inject({ method, url, payload, headers: { authorization: `tma ${data}` } });
  assert.equal((await call('GET', '/api/tasks', undefined, initData(7, '2:bad'))).statusCode, 401);
  const t = (await call('POST', '/api/tasks', { text: '8 купить хлеб завтра' })).json();
  assert.equal(t.title, 'купить хлеб');
  const url = `/api/tasks/${t.id}`;
  assert.equal((await call('PATCH', url, { version: t.version, title: 'x' }, initData(8))).statusCode, 404);
  const next = (await call('PATCH', url, { version: t.version, due: 'через неделю' })).json();
  assert.ok(next.dueAt > t.dueAt);
  assert.equal((await call('DELETE', url, { version: t.version })).statusCode, 409);
  assert.equal((await call('POST', `${url}/done`, { version: next.version })).statusCode, 200);
  assert.equal((await call('GET', '/api/tasks?view=all')).json().tasks.length, 0);
  await app.close();
  db.close();
});

test('экспорт, импорт без дублей и отзыв подписки', async () => {
  const db = openDb(':memory:', '');
  const sent = [];
  const chat = { sync: async () => {}, bump() {}, temp: async (u, text) => sent.push(text), api: { sendDocument: async () => {} } };
  const app = createServer({ store: createStore(db, randomBytes(32)), chat, token: '1:test', webappUrl: 'https://x.test' });
  const call = (method, url, payload) => app.inject({ method, url, payload, headers: { authorization: `tma ${initData(7)}` } });
  const file = { активные: [{ задача: 'сдать, лабу', приоритет: 9, срок: '2030-01-02 10:00' }] };
  assert.equal((await call('POST', '/api/import', file)).json().added, 1);
  assert.equal((await call('POST', '/api/import', file)).json().added, 0);
  assert.equal((await call('POST', '/api/export', { format: 'json' })).statusCode, 200);
  await call('POST', '/api/calendar/link');
  const path = sent[0].match(/webcal:\/\/x\.test(\/cal\/[\w-]+\.ics)/)[1];
  assert.match((await app.inject(path)).body, /SUMMARY:сдать\\, лабу/);
  await call('DELETE', '/api/calendar/link');
  assert.equal((await app.inject(path)).statusCode, 404);
  await app.close();
  db.close();
});
