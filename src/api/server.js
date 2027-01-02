import { statsView } from '../bot/menu.js';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { InputFile } from 'grammy';
import Fastify from 'fastify';
import { DateTime, IANAZone } from 'luxon';
import { z } from 'zod';
import { parse, parseReminder } from '../core/parser.js';
import { createAuth } from '../core/auth.js';
import { exportJson, importJson, buildIcs } from '../core/export.js';

export function verifyInitData(initData, token, now = Date.now()) {
  const p = new URLSearchParams(initData);
  const hash = Buffer.from(p.get('hash') ?? '', 'hex');
  p.delete('hash');
  const check = [...p].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  const sign = createHmac('sha256', secret).update(check).digest();
  if (hash.length !== 32 || !timingSafeEqual(hash, sign)) return null;
  if (!(now - Number(p.get('auth_date')) * 1000 < 86400000)) return null;
  try { return JSON.parse(p.get('user')).id || null; } catch { return null; }
}

const id = z.coerce.number().int().positive();
const version = z.number().int();
const Patch = z.object({
  repeat: z.string().regex(/^(day|week|month):[1-9]\d?$/).nullable().optional(),
  version, title: z.string().trim().min(1).max(1000).optional(), note: z.string().max(2000).optional(),
  priority: z.number().int().min(1).max(10).optional(), due: z.string().max(100).optional(),
  dueAt: z.number().int().positive().nullable().optional(), hasTime: z.boolean().optional(),
});
const New = Patch.omit({
  repeat: z.string().regex(/^(day|week|month):[1-9]\d?$/).nullable().optional(), version: true, due: true }).required({ title: true });
const Settings = z.object({
  tz: z.string().refine((v) => IANAZone.isValidZone(v)).optional(),
  priority: z.number().int().min(1).max(10).optional(),
  endOfDay: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  sort: z.enum(['date', 'priority']).optional(), compact: z.boolean().optional(), ai: z.boolean().optional(), deleteMsgs: z.boolean().optional(),
  plain: z.boolean().optional(), reminders: z.array(z.union([z.literal(10), z.literal(60), z.literal(1440)])).max(3).optional(),
  quiet: z.string().regex(/^\d\d-\d\d$/).nullable().optional(),
  review: z.string().regex(/^\d\d:\d\d$/).nullable().optional(), weekly: z.boolean().optional(),
  digest: z.string().regex(/^\d\d:\d\d$/).nullable().optional(),
}).strict();
const FILES = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css', '/sw.js': 'sw.js', '/manifest.webmanifest': 'manifest.webmanifest',
  '/icons/icon-192.png': 'icons/icon-192.png', '/icons/icon-512.png': 'icons/icon-512.png', '/icons/maskable-512.png': 'icons/maskable-512.png',
  '/icons/apple-touch-icon.png': 'icons/apple-touch-icon.png' };
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  webmanifest: 'application/manifest+json; charset=utf-8', png: 'image/png' };

export function createServer({ store, chat, token, allowed = [], webappUrl = '', ai = null, botName = () => '' }) {
  const app = Fastify({ bodyLimit: 16384, trustProxy: 'loopback' });
  const auth = createAuth(store);
  const bearer = (req) => (req.headers.authorization ?? '').match(/^Bearer (.+)$/)?.[1];

  for (const [url, file] of Object.entries(FILES)) {
    const body = readFileSync(new URL(`../../webapp/${file}`, import.meta.url));
    app.get(url, (req, reply) => reply.type(TYPES[file.split('.').pop()]).header('cache-control', 'no-cache').send(body));
  }

  app.addHook('onRequest', async (req, reply) => {
    const route = req.routeOptions.url ?? '';
    if (!route.startsWith('/api/') || route.startsWith('/api/auth/')) return;
    const uid = bearer(req) ? auth.verify(bearer(req))
      : verifyInitData((req.headers.authorization ?? '').replace(/^tma /, ''), token, store.now());
    if (!uid || (allowed.length && !allowed.includes(uid))) return reply.code(401).send({ error: 'Нет доступа' });
    req.uid = uid;
    store.user(uid);
  });
  app.setErrorHandler((e, req, reply) => {
    if (e instanceof z.ZodError) return reply.code(400).send({ error: 'Неверный запрос' });
    if (!e.statusCode) console.error('api:', e.message);
    reply.code(e.statusCode ?? 500).send({ error: e.statusCode ? e.message : 'Ошибка сервера' });
  });

  const fail = (code, message) => { throw Object.assign(new Error(message), { statusCode: code }); };
  const sync = (uid) => chat.sync(uid).catch((e) => console.error('sync:', e.message));
  const parseFor = (uid, text) => { const u = store.user(uid); return parse(text.trim().replace(/^\+\s*/, ''), store.now(), u.tz, u.settings); };
  const dto = (t) => ({ id: t.id, title: t.title, note: t.note, priority: t.priority, dueAt: t.due_at, hasTime: !!t.has_time,
    repeat: t.repeat, version: t.version, doneAt: t.done_at,
    reminders: store.reminders(t.id).map((r) => ({ at: r.fire_at, offset: r.offset_min })) });
  const dueFields = (dueAt, hasTime) => ({ due_at: dueAt, has_time: +!!(dueAt && hasTime), ...(!dueAt && { repeat: null }) });
  // проверка и запись идут без await между ними, поэтому атомарны
  const current = (req, ver) => {
    const t = store.get(req.uid, id.parse(req.params.id));
    if (t?.status !== 'active') fail(404, 'Задача не найдена');
    if (t.version !== ver) fail(409, 'Задача уже изменена');
    return t;
  };

  // не больше 10 попыток в минуту с адреса и 200 всего
  let tries = { at: 0, all: 0, ip: new Map() };
  app.get('/api/auth/bot', () => ({ link: `https://t.me/${botName()}?start=login` }));
  app.post('/api/auth/code', (req) => {
    if (store.now() - tries.at > 60000) tries = { at: store.now(), all: 0, ip: new Map() };
    const n = (tries.ip.get(req.ip) ?? 0) + 1;
    tries.ip.set(req.ip, n);
    if (n > 10 || ++tries.all > 200) fail(429, 'Слишком много попыток, подождите минуту');
    const code = z.object({ code: z.string().max(20) }).parse(req.body).code.replace(/[\s-]/g, '').toUpperCase();
    const token = auth.login(code);
    if (!token) fail(400, 'Код неверный или устарел');
    return { token };
  });
  app.post('/api/auth/logout', (req) => {
    if (bearer(req)) auth.logout(bearer(req));
    return {};
  });

  // команды чата из строки ввода приложения
  app.post('/api/command', async (req) => {
    const { text } = z.object({ text: z.string().max(1100) }).parse(req.body);
    if (text === '/undo') {
      if (!store.undo(req.uid)) fail(400, 'Нечего отменять');
      await sync(req.uid);
      return { message: 'Действие отменено' };
    }
    const m = text.match(/^\/(\d+(?:,\d+)*)\s+([\s\S]+)$/);
    if (!m) fail(400, 'Не понял команду');
    const ids = m[1].split(',').map((n) => store.byNum(req.uid, +n)).filter((x) => x && store.get(req.uid, x)?.status === 'active');
    if (!ids.length) fail(404, 'Нет задачи с таким номером');
    const [verb, ...tail] = m[2].trim().split(/\s+/);
    const value = tail.join(' ');
    let undoId = null;
    if (verb === 'done') undoId = store.complete(req.uid, ids);
    else if (verb === 'del') undoId = store.remove(req.uid, ids);
    else if (verb === 'p' && /^(10|[1-9])$/.test(value)) undoId = store.update(req.uid, ids, { priority: +value });
    else if (verb === 'text' && value) undoId = store.update(req.uid, [ids[0]], { title: value });
    else if (verb === 'rem') {
      const r = parseReminder(value, store.get(req.uid, ids[0]).due_at, store.now(), store.user(req.uid).tz);
      if (!r || r.fireAt <= store.now()) fail(400, 'Не понял время напоминания');
      store.addReminder(ids[0], r.fireAt, r.offset);
    } else {
      const p = parseFor(req.uid, `x ${m[2].trim()}`);
      if (!p.dueAt || p.title !== 'x') fail(400, 'Не понял команду');
      undoId = store.update(req.uid, ids, { due_at: p.dueAt, has_time: +p.hasTime });
    }
    await sync(req.uid);
    return { message: 'Готово', undoId };
  });

  app.post('/api/wipe', async (req) => {
    z.object({ confirm: z.literal(true) }).parse(req.body);
    for (const r of store.db.prepare('SELECT message_id FROM bot_messages WHERE user_id=?').all(req.uid)) await chat.drop(req.uid, r.message_id);
    store.db.prepare('DELETE FROM calendar_tokens WHERE user_id=?').run(req.uid);
    store.wipe(req.uid);
    return {};
  });

  app.get('/api/tasks', (req) => {
    const view = z.enum(['today', 'week', 'all']).catch('all').parse(req.query.view);
    const u = store.user(req.uid);
    const day = DateTime.fromMillis(store.now(), { zone: u.tz }).startOf('day');
    const end = view === 'all' ? null : day.plus({ days: view === 'today' ? 1 : 7 }).toMillis();
    const tasks = store.active(req.uid).filter((t) => !end || (t.due_at && t.due_at < end))
      .sort((a, b) => (a.due_at ?? Infinity) - (b.due_at ?? Infinity) || b.priority - a.priority);
    // те же номера /N, что и в чате
    const num = (t) => store.db.prepare('SELECT num FROM render_map WHERE user_id=? AND task_id=?').get(req.uid, t.id)?.num;
    return { tz: u.tz, tasks: tasks.map((t) => ({ ...dto(t), num: num(t) })) };
  });
  app.post('/api/parse', (req) => parseFor(req.uid, z.object({ text: z.string().max(1000) }).parse(req.body).text));
  app.post('/api/tasks', async (req) => {
    let p;
    let note = '';
    if (typeof req.body?.text === 'string') {
      p = parseFor(req.uid, z.string().max(1000).parse(req.body.text));
      if (!p.title || p.error) fail(400, 'Проверьте дату и текст');
    } else {
      const b = New.parse(req.body);
      p = { title: b.title, priority: b.priority, dueAt: b.dueAt ?? null, hasTime: !!(b.dueAt && b.hasTime), repeat: (b.dueAt && b.repeat) || null };
      note = b.note ?? '';
    }
    const taskId = store.create(req.uid, p);
    if (note) store.update(req.uid, [taskId], { note });
    store.snapshot(req.uid, [taskId], true);
    await sync(req.uid);
    return dto(store.get(req.uid, taskId));
  });
  app.patch('/api/tasks/:id', async (req) => {
    const { version: ver, due, dueAt, hasTime, ...patch } = Patch.parse(req.body);
    const t = current(req, ver);
    if (dueAt !== undefined) Object.assign(patch, dueFields(dueAt, hasTime));
    if (due !== undefined) {
      if (!due.trim()) Object.assign(patch, { due_at: null, has_time: 0, repeat: null });
      else {
        const p = parseFor(req.uid, `x ${due}`);
        if (!p.dueAt || p.error || p.title !== 'x') fail(400, 'Не понял срок');
        Object.assign(patch, { due_at: p.dueAt, has_time: +p.hasTime, ...(p.repeat && { repeat: p.repeat }) });
      }
    }
    if (patch.repeat && !(patch.due_at === undefined ? t.due_at : patch.due_at)) fail(400, 'Для повтора нужен срок');
    if (Object.keys(patch).length) store.update(req.uid, [t.id], patch);
    await sync(req.uid);
    return dto(store.get(req.uid, t.id));
  });
  app.post('/api/tasks/:id/restore', async (req) => {
    const t = store.get(req.uid, id.parse(req.params.id));
    if (t?.status !== 'done') fail(404, 'Задача не найдена');
    store.rewrite(req.uid, t.id, { status: 'active', done_at: null });
    await sync(req.uid);
    return {};
  });
  app.post('/api/tasks/:id/purge', async (req) => {
    const t = store.get(req.uid, id.parse(req.params.id));
    if (t?.status !== 'done') fail(404, 'Задача не найдена');
    store.rewrite(req.uid, t.id, { status: 'deleted' });
    return {};
  });
  app.post('/api/review', async (req) => {
    if (!ai || !store.user(req.uid).settings.ai) fail(400, 'ИИ выключен в настройках или на сервере');
    const wait = ai.limit?.(req.uid);
    if (wait) fail(429, wait);
    const text = await ai.review(statsView(store, req.uid));
    if (!text) fail(502, 'ИИ не смог ответить');
    return { text };
  });
  app.post('/api/tasks/:id/ai', async (req) => {
    const b = z.object({ version, op: z.enum(['prio', 'split', 'due']) }).parse(req.body);
    const u = store.user(req.uid);
    if (!ai || !u.settings.ai) fail(400, 'ИИ выключен в настройках или на сервере');
    const t = current(req, b.version);
    const wait = ai.limit?.(req.uid);
    if (wait) fail(429, wait);
    const res = b.op === 'prio' ? await ai.priority(t.title) : b.op === 'split' ? await ai.split(t.title) : await ai.due(t.title, u.tz);
    if (!res) fail(502, 'ИИ не смог ответить');
    if (b.op === 'due') return { due: res };
    current(req, b.version); // пока ждали ИИ, задачу могли изменить
    const patch = b.op === 'prio' ? { priority: res }
      : { note: [t.note, ...res.map((s) => `☐ ${s.replace(/\s+/g, ' ')}`)].filter(Boolean).join('\n').slice(0, 2000) };
    store.update(req.uid, [t.id], patch);
    await sync(req.uid);
    return {};
  });
  for (const [method, url, action] of [['delete', '/api/tasks/:id', 'remove'], ['post', '/api/tasks/:id/done', 'complete']]) {
    app[method](url, async (req) => {
      const t = current(req, z.object({ version }).parse(req.body).version);
      const undoId = store[action](req.uid, [t.id]);
      await sync(req.uid);
      return { undoId };
    });
  }
  app.put('/api/tasks/:id/reminders', (req) => {
    const item = z.object({ at: z.number().int().positive(), offset: z.number().int().min(-1).max(525600).nullable() });
    const body = z.object({ version, list: z.array(item).max(10) }).parse(req.body);
    const t = current(req, body.version);
    store.db.transaction(() => {
      store.db.prepare('DELETE FROM reminders WHERE task_id=? AND sent_at IS NULL').run(t.id);
      for (const r of body.list) if (r.at > store.now()) store.addReminder(t.id, r.at, r.offset);
    })();
    return dto(store.get(req.uid, t.id));
  });
  app.post('/api/undo', async (req) => {
    store.undo(req.uid, z.object({ undoId: id }).parse(req.body).undoId);
    await sync(req.uid);
    return {};
  });
  app.get('/api/settings', (req) => { const u = store.user(req.uid); return { tz: u.tz, ...u.settings }; });
  app.patch('/api/settings', async (req) => {
    const { tz, ...settings } = Settings.parse(req.body);
    store.setUser(req.uid, { tz, settings });
    await sync(req.uid);
    const u = store.user(req.uid);
    return { tz: u.tz, ...u.settings };
  });
  app.get('/api/archive', (req) => ({ tasks: store.doneSince(req.uid, store.now() - 30 * store.DAY).map(dto) }));

  const sha = (s) => createHash('sha256').update(s).digest('hex');
  app.post('/api/export', async (req) => {
    const { format, taskId, days } = z.object({ format: z.enum(['json', 'ics']), taskId: id.optional(), days: z.union([z.literal(7), z.literal(30)]).optional() }).parse(req.body);
    const day = DateTime.fromMillis(store.now(), { zone: store.user(req.uid).tz }).toISODate();
    const body = format === 'ics' ? buildIcs(store, req.uid, taskId ?? null) : exportJson(store, req.uid, days ? store.now() - days * store.DAY : null);
    await chat.api.sendDocument(req.uid, new InputFile(Buffer.from(body), format === 'ics' ? 'planner.ics' : `archive_${day}.txt`),
      { reply_markup: { inline_keyboard: [[{ text: 'Удалить из чата', callback_data: 'm:close' }]] } });
    chat.bump(req.uid);
    return {};
  });
  app.post('/api/import', { bodyLimit: 2 ** 21 }, async (req) => {
    const added = importJson(store, req.uid, req.body);
    await sync(req.uid);
    return { added };
  });
  app.post('/api/calendar/link', async (req) => {
    if (!webappUrl) fail(400, 'Не настроен WEBAPP_URL');
    const token = randomBytes(32).toString('base64url');
    store.db.prepare('INSERT OR REPLACE INTO calendar_tokens VALUES(?,?)').run(req.uid, sha(token));
    const link = `${webappUrl.replace(/^https?:/, 'webcal:').replace(/\/$/, '')}/cal/${token}.ics`;
    await chat.temp(req.uid, `Подписка на календарь (видна всем, у кого есть ссылка):\n<code>${link}</code>`, null, 300);
    chat.bump(req.uid);
    return {};
  });
  app.delete('/api/calendar/link', (req) => {
    store.db.prepare('DELETE FROM calendar_tokens WHERE user_id=?').run(req.uid);
    return {};
  });
  app.get('/cal/:file', (req, reply) => {
    const token = req.params.file.replace(/\.ics$/, '');
    const uid = store.db.prepare('SELECT user_id FROM calendar_tokens WHERE token_hash=?').get(sha(token))?.user_id;
    if (!uid || (allowed.length && !allowed.includes(uid))) return reply.code(404).send();
    return reply.type('text/calendar; charset=utf-8').send(buildIcs(store, uid));
  });

  // SSE: раз в 2 с сверяем отпечаток задач, так видны и изменения из чата
  const streams = new Set();
  app.get('/api/events', (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
    const stamp = () => JSON.stringify(store.db.prepare('SELECT COUNT(*) c, SUM(version) v, MAX(updated_at) u FROM tasks WHERE user_id=?').get(req.uid));
    let last = stamp();
    res.write(': ok\n\n');
    const session = bearer(req);
    const timer = setInterval(() => {
      if (session && !auth.verify(session)) return res.end();
      const next = stamp();
      res.write(next === last ? ': ping\n\n' : 'data: changed\n\n');
      last = next;
    }, 2000);
    streams.add(res);
    res.on('close', () => { clearInterval(timer); streams.delete(res); });
  });
  app.addHook('preClose', async () => { for (const s of streams) s.end(); });
  return app;
}
