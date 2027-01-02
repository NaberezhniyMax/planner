import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openDb } from '../src/db/db.js';
import { createStore } from '../src/core/tasks.js';
import { createServer } from '../src/api/server.js';
import { createAi } from '../src/ai/ai.js';
import { createAuth } from '../src/core/auth.js';

test('вход через бота, одноразовый токен, команды и выход', async () => {
  const db = openDb(':memory:', '');
  const store = createStore(db, randomBytes(32));
  const app = createServer({ store, chat: { sync: async () => {} }, token: '1:test', botName: () => 'p_bot' });
  const post = (url, payload, token) => app.inject({ method: 'POST', url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} });

  const code = createAuth(store).issue(7);
  assert.equal((await post('/api/auth/code', { code: '00000000' })).statusCode, 400);
  const { token } = (await post('/api/auth/code', { code: `${code.slice(0, 4)}-${code.slice(4).toLowerCase()}` })).json();
  assert.ok(token);
  assert.equal((await post('/api/auth/code', { code })).statusCode, 400);
  assert.equal((await app.inject({ url: '/%61pi/tasks' })).statusCode, 401);

  assert.equal((await post('/api/tasks', { text: '+ 8 купить хлеб' }, token)).json().title, 'купить хлеб');
  const id = store.active(7)[0].id;
  store.setMap(7, [id]);
  assert.equal((await post('/api/command', { text: '/1 p 3' }, token)).statusCode, 200);
  assert.equal(store.get(7, id).priority, 3);
  assert.equal((await post('/api/command', { text: '/1 done' }, token)).statusCode, 200);
  assert.equal(store.active(7).length, 0);
  assert.equal((await post('/api/command', { text: '/undo' }, token)).statusCode, 200);
  assert.equal(store.active(7).length, 1);

  await post(`/api/tasks/${id}/done`, { version: store.get(7, id).version }, token);
  await post(`/api/tasks/${id}/restore`, {}, token);
  assert.equal(store.get(7, id).status, 'active');

  await post('/api/auth/logout', {}, token);
  assert.equal((await post('/api/command', { text: '/undo' }, token)).statusCode, 401);
  await app.close();
  db.close();
});

test('лимит ИИ: пауза и потолок в час', () => {
  let t = 0;
  const ai = createAi({ AI_ENABLED: 'true', GEMINI_API_KEY1: 'k', AI_PER_HOUR: '2' }, { now: () => t });
  assert.equal(ai.limit(1), null);
  t = 5000; assert.match(ai.limit(1), /Подождите 5 с/);
  assert.equal(ai.limit(2), null);
  t = 10000; assert.equal(ai.limit(1), null);
  t = 30000; assert.match(ai.limit(1), /2 в час/);
  t = 3600001; assert.equal(ai.limit(1), null);
});
