import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openDb } from '../src/db/db.js';
import { createStore } from '../src/core/tasks.js';
import { createServer } from '../src/api/server.js';
import { createAuth } from '../src/core/auth.js';

test('вход через бота, одноразовый токен, команды и выход', async () => {
  const db = openDb(':memory:', '');
  const store = createStore(db, randomBytes(32));
  const app = createServer({ store, chat: { sync: async () => {} }, token: '1:test', botName: () => 'p_bot' });
  const post = (url, payload, token) => app.inject({ method: 'POST', url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} });

  const login = (await post('/api/auth/start', {})).json();
  assert.match(login.link, /p_bot\?start=login_[A-F0-9]{8}$/);
  assert.deepEqual((await post('/api/auth/poll', { secret: login.secret })).json(), {});
  assert.ok(createAuth(store).approve(login.code, 7));
  const { token } = (await post('/api/auth/poll', { secret: login.secret })).json();
  assert.ok(token);
  assert.ok((await post('/api/auth/poll', { secret: login.secret })).json().expired);

  assert.equal((await post('/api/tasks', { text: '+ 8 купить хлеб' }, token)).json().title, 'купить хлеб');
  const id = store.active(7)[0].id;
  store.setMap(7, [id]);
  assert.equal((await post('/api/command', { text: '/1 p 3' }, token)).statusCode, 200);
  assert.equal(store.get(7, id).priority, 3);
  assert.equal((await post('/api/command', { text: '/1 done' }, token)).statusCode, 200);
  assert.equal(store.active(7).length, 0);
  assert.equal((await post('/api/command', { text: '/undo' }, token)).statusCode, 200);
  assert.equal(store.active(7).length, 1);

  await post('/api/auth/logout', {}, token);
  assert.equal((await post('/api/command', { text: '/undo' }, token)).statusCode, 401);
  await app.close();
  db.close();
});
