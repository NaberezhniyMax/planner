// Сквозной тест: настоящий бот, поддельный Telegram API и управляемые часы.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { openDb } from '../src/db/db.js';
import { createStore } from '../src/core/tasks.js';
import { createBot } from '../src/bot/bot.js';
import { createScheduler } from '../src/jobs/scheduler.js';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'planner-'));
  const env = { clock: DateTime.fromISO('2026-12-24T15:00', { zone: 'Europe/Kyiv' }).toMillis(), msgs: new Map(), log: [], id: 1000, update: 1, path: join(dir, 'db') };
  env.db = openDb(env.path, '');
  env.store = createStore(env.db, randomBytes(32), () => env.clock);
  const { bot, chat } = createBot({ token: '1:test', store: env.store, debounce: 5,
    botInfo: { id: 1, is_bot: true, first_name: 'p', username: 'p_bot' } });
  bot.api.config.use(async (prev, method, p) => {
    env.log.push([method, p]);
    let result = true;
    if (method === 'sendMessage') {
      result = { message_id: ++env.id, date: 0, chat: { id: p.chat_id } };
      env.msgs.set(env.id, { text: p.text, markup: p.reply_markup });
    }
    if (method === 'deleteMessage') env.msgs.delete(p.message_id);
    if (method === 'editMessageText') env.msgs.set(p.message_id, { text: p.text, markup: p.reply_markup });
    return { ok: true, result };
  });
  const from = { id: 7, is_bot: false, first_name: 'u' };
  const tg = { id: 7, type: 'private' };
  env.say = async (text) => { await bot.handleUpdate({ update_id: env.update++, message: { message_id: ++env.id, date: 0, chat: tg, from, text } }); await chat.idle(); };
  env.press = async (data, mid = chat.mains(7)[0].message_id) => {
    await bot.handleUpdate({ update_id: env.update++, callback_query: { id: '1', from, chat_instance: '1', data, message: { message_id: mid, date: 0, chat: tg } } });
    await chat.idle();
  };
  env.main = () => chat.mains(7).map((m) => env.msgs.get(m.message_id));
  env.tasks = () => env.store.active(7);
  env.chat = chat;
  env.scheduler = createScheduler(env.store, chat);
  env.close = () => { env.db.close(); rmSync(dir, { recursive: true }); };
  return env;
}
const buttons = (m) => m.markup.inline_keyboard.flat();

test('добавление: одна задача, один список, текст в базе зашифрован', async () => {
  const e = setup();
  await e.say('+ 10 сделать секретное дз до пятницы');
  assert.equal(e.main().length, 1);
  assert.match(e.main()[0].text, /1: <b>сделать секретное дз<\/b>\. До: <tg-time unix="\d+">25\.12<\/tg-time>\. Приоритет 10/);
  e.db.pragma('wal_checkpoint(TRUNCATE)');
  for (const f of [e.path, `${e.path}-wal`]) if (existsSync(f)) assert.ok(!readFileSync(f).includes('секретное'));
  e.close();
});

test('10 быстрых «+» дают ровно один актуальный список', async () => {
  const e = setup();
  for (let i = 1; i <= 10; i++) await e.say(`+ задача ${i}`);
  assert.equal([...e.msgs.values()].filter((m) => m.text.startsWith('<b>Задачи</b>')).length, 1);
  e.close();
});

test('100 задач делятся на части без потерь', async () => {
  const e = setup();
  await e.say(Array.from({ length: 100 }, (_, i) => `+ задача номер ${i + 1} завтра`).join('\n'));
  const parts = e.main();
  assert.equal(parts.length, 4);
  const nums = parts.flatMap((p) => buttons(p).map((b) => +b.text));
  assert.deepEqual(nums, Array.from({ length: 100 }, (_, i) => i + 1));
  for (const p of parts) { assert.ok(p.text.replace(/<[^>]+>/g, '').length <= 4096); assert.ok(buttons(p).length <= 40); }
  e.close();
});

test('выбор номера, выполнение, отмена, команды /N', async () => {
  const e = setup();
  await e.say('+ 5 первая завтра');
  await e.say('+ 9 вторая завтра');
  const id = e.tasks().find((t) => t.title === 'вторая').id;
  await e.press(`n:${id}`);
  assert.match(e.main()[0].text, /Выбрано: <b>1\. вторая/);
  assert.equal(buttons(e.main()[0])[0].style, 'success');
  await e.press(`t:${id}:done`);
  assert.equal(e.tasks().length, 1);
  assert.match(e.main()[0].text, /<s>вторая<\/s>/);
  await e.say('/undo');
  assert.equal(e.tasks().length, 2);
  await e.say('/1 p 2');
  assert.equal(e.store.get(7, id).priority, 2);
  await e.say('/1 text <переименована>');
  assert.match(e.main()[0].text, /&lt;переименована&gt;/);
  await e.say('/1,2 del');
  assert.equal(e.tasks().length, 0);
  await e.say('/undo');
  assert.equal(e.tasks().length, 2);
  e.close();
});

test('напоминание из подтверждения приходит и откладывается', async () => {
  const e = setup();
  await e.say('+ созвон сегодня в 18:00');
  const [{ id }] = e.tasks();
  const confirm = [...e.msgs].find(([, m]) => m.text.startsWith('Записано'))[0];
  await e.press(`t:${id}:rem`, confirm);
  await e.press(`t:${id}:r:60`, confirm);
  assert.equal(e.store.reminders(id).length, 1);
  e.clock += 2 * 3600000;
  await e.scheduler.tick();
  await e.chat.idle();
  const [mid, m] = [...e.msgs].find(([, x]) => x.text.startsWith('Напоминание'));
  await e.press(`s:${id}:10`, mid);
  assert.equal(e.store.reminders(id).length, 1);
  assert.match(m.text, /созвон/);
  e.close();
});

test('временные сообщения удаляются, выбор снимается, настройки меняются', async () => {
  const e = setup();
  await e.say('+ дело');
  const [{ id }] = e.tasks();
  await e.say('/menu');
  const menu = [...e.msgs].find(([, m]) => m.text === '<b>Меню</b>')[0];
  await e.press('m:settings', menu);
  await e.press('m:cy:sort', menu);
  assert.equal(e.store.user(7).settings.sort, 'priority');
  await e.press(`n:${id}`);
  e.clock += 5 * 60000;
  await e.scheduler.tick();
  assert.equal(e.msgs.size, 1); // остался только список
  assert.ok(!e.main()[0].text.includes('Выбрано'));
  e.close();
});

test('повторяющаяся задача переносится после выполнения', async () => {
  const e = setup();
  await e.say('+ зарядка каждый день в 9');
  const [t] = e.tasks();
  await e.say('/1 done');
  assert.equal(e.store.get(7, t.id).status, 'active');
  assert.equal(e.store.get(7, t.id).due_at - t.due_at, 86400000);
  e.close();
});

test('/today и /week, своя дата текстом', async () => {
  const e = setup();
  await e.say('+ отчет пт');
  const [{ id }] = e.tasks();
  await e.say('/week');
  assert.ok([...e.msgs.values()].some((m) => m.text.startsWith('<b>Неделя</b>') && m.text.includes('отчет')));
  await e.press(`n:${id}`);
  await e.press(`t:${id}:ask:due`);
  await e.say('пн в 10');
  assert.equal(e.store.get(7, id).due_at, DateTime.fromISO('2026-12-28T10:00', { zone: 'Europe/Kyiv' }).toMillis());
  e.close();
});

test('карточка задачи меняет список; /undo отменяет добавление; повторный update игнорируется', async () => {
  const e = setup();
  await e.say('+ 3 дело завтра');
  const [{ id }] = e.tasks();
  await e.say('/1');
  const card = [...e.msgs].find(([, m]) => m.markup?.inline_keyboard[0][0].text === 'Выполнено')[0];
  await e.press(`t:${id}:p:9`, card);
  assert.match(e.main()[0].text, /Приоритет 9/);
  e.store.undo(7);
  e.store.undo(7);
  assert.equal(e.tasks().length, 0);
  e.update = 1;
  await e.say('+ повтор');
  assert.equal(e.tasks().length, 0);
  e.close();
});

test('/next, /stats, теги и .ics одной задачи', async () => {
  const e = setup();
  await e.say('+ 2 отчет #физика завтра');
  await e.say('+ 9 полить цветы');
  const last = () => e.log.filter(([m]) => m === 'sendMessage').at(-1)[1].text;
  await e.say('/next');
  assert.match(last(), /полить цветы/);
  await e.say('/tasks #физика');
  assert.match(last(), /отчет/);
  assert.doesNotMatch(last(), /цветы/);
  await e.say('/stats');
  assert.match(last(), /Выполнено: 0/);
  const { id } = e.tasks().find((t) => t.due_at);
  await e.press(`t:${id}:ics`);
  assert.ok(e.log.some(([m]) => m === 'sendDocument'));
  e.close();
});

test('шаги, вечерний разбор и пересланное', async () => {
  const e = setup();
  await e.say('+ отчет сегодня');
  const { id } = e.tasks()[0];
  e.store.update(7, [id], { note: '☐ план\n☐ текст' });
  await e.press(`t:${id}:st:0`);
  assert.equal(e.tasks()[0].note, '☑ план\n☐ текст');
  const due = e.tasks()[0].due_at;
  await e.press('rv:move');
  assert.equal(e.tasks()[0].due_at - due, 86400000);
  await e.press('fw', 555);
  e.close();
});

test('без «+» задача добавляется по умолчанию, настройку можно выключить', async () => {
  const e = setup();
  await e.say('насрать на пол 08.01');
  await e.say('вторая\n+ 8 третья');
  assert.deepEqual(e.tasks().map((t) => t.title).sort(), ['вторая', 'насрать на пол', 'третья']);
  assert.match(e.main()[0].text, /насрать на пол\. До: <tg-time unix="\d+">08\.01\.2027<\/tg-time>\. Приоритет 5/);
  e.store.setUser(7, { settings: { plain: false } });
  await e.say('просто текст');
  assert.equal(e.tasks().length, 3);
  e.close();
});

test('каждая задача с шагами в отдельном блоке', async () => {
  const e = setup();
  await e.say('первая');
  await e.say('вторая');
  const id = e.tasks().find((t) => t.title === 'первая').id;
  e.store.update(7, [id], { note: '☐ шаг один\n☑ шаг два' });
  await e.chat.sync(7);
  const { text } = e.main()[0];
  assert.equal(text.match(/<blockquote>/g).length, 2);
  assert.match(text, /первая\. Приоритет 5\n☐ шаг один\n☑ шаг два<\/blockquote>/);
  e.close();
});
