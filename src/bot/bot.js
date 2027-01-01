import { Bot, GrammyError, InputFile } from 'grammy';
import { autoRetry } from '@grammyjs/auto-retry';
import { DateTime, IANAZone } from 'luxon';
import { parse, parseReminder } from '../core/parser.js';
import { btn, esc, cut, dueTag } from '../core/render.js';
import { actionKeyboard, stepsOf } from './keyboards.js';
import { exportJson, buildIcs } from '../core/export.js';
import { createChat } from './chat.js';
import { createAuth } from '../core/auth.js';
import { HELP, menuPage, applySetting, periodView, nextView, statsView, tagView } from './menu.js';

const SELECT_MS = 45000;
const INPUT_MS = 120000;
const ASK = { due: 'Напиши новый срок, например «пт 18:00»', text: 'Напиши новый текст задачи', note: 'Напиши заметку (или «-», чтобы очистить)',
  rem: 'Когда напомнить? «2ч», «за день в 18:00», «в пт в 9»', tz: 'Напиши пояс в формате IANA, например Europe/Kyiv' };

export function createBot({ token, store, allowed = [], webappUrl = '', ai = null, debounce, botInfo }) {
  const bot = new Bot(token, botInfo ? { botInfo } : {});
  bot.api.config.use(autoRetry());
  const chat = createChat(bot.api, store, { debounce });
  const q = (sql) => store.db.prepare(sql);
  const help = webappUrl ? `${HELP}\n\nАдрес приложения: ${esc(webappUrl)}` : HELP;
  const auth = createAuth(store);

  const nowIn = (uid) => DateTime.fromMillis(store.now(), { zone: store.user(uid).tz });
  const parseFor = (uid, text) => { const u = store.user(uid); return parse(text, store.now(), u.tz, u.settings); };
  const select = (uid, id, mode = 'main') => store.setUser(uid, { ui: { selected: id ? { id, mode, until: store.now() + SELECT_MS } : null } });
  const toast = (ctx, text) => ctx.answerCallbackQuery(text ? { text } : undefined).catch(() => {});
  const undoNotice = (uid, text, undoId) => chat.temp(uid, text, [[btn('Отменить', `u:${undoId}`)]], 10);

  // отправленное пользователем удаляется, иначе список надо опустить вниз
  async function consume(ctx) {
    const uid = ctx.from.id;
    if (store.user(uid).settings.deleteMsgs && await ctx.deleteMessage().then(() => true, () => false)) return chat.sync(uid);
    chat.bump(uid);
  }

  bot.use(async (ctx, next) => {
    if (!ctx.from || ctx.chat?.type !== 'private') return;
    if (allowed.length && !allowed.includes(ctx.from.id)) return;
    if (q('SELECT 1 FROM processed_updates WHERE update_id=?').get(ctx.update.update_id)) return;
    store.user(ctx.from.id);
    await next();
    q('INSERT OR IGNORE INTO processed_updates VALUES(?)').run(ctx.update.update_id);
  });

  bot.callbackQuery(/^ai:(\d+):(\d+)$/, async (ctx) => {
    const uid = ctx.from.id;
    const ok = store.update(uid, [Number(ctx.match[1])], { due_at: Number(ctx.match[2]), has_time: 1 });
    await toast(ctx, ok ? 'Срок изменен' : 'Задача уже изменена');
    await chat.drop(uid, ctx.callbackQuery.message.message_id);
    await chat.sync(uid);
  });

  // ---------- меню /ai ----------
  const AI_OPS = { prio: 'Приоритет', split: 'Разбить на шаги', due: 'Уточнить срок', week: 'Обзор недели' };
  const aiNote = (uid, text, keyboard = [[btn('Закрыть', 'm:close')]]) => chat.temp(uid, text, keyboard, 120);
  async function runAi(uid, op, id) {
    if (op === 'week') {
      const stats = statsView(store, uid);
      const note = await ai.review(stats);
      return aiNote(uid, note ? `${stats}\n\n${esc(note)}` : `${stats}\n\nИИ не ответил`);
    }
    const task = store.get(uid, id);
    if (task?.status !== 'active') return aiNote(uid, 'Задача уже изменена');
    let done = null;
    if (op === 'prio') {
      const p = await ai.priority(task.title);
      if (p) { store.update(uid, [id], { priority: p }); done = `Приоритет: ${p}`; }
    } else if (op === 'split') {
      if (stepsOf(task).length) return aiNote(uid, 'У задачи уже есть шаги');
      const steps = await ai.split(task.title);
      if (steps) {
        const note = [task.note, ...steps.map((s) => `☐ ${s.replace(/\s+/g, ' ')}`)].filter(Boolean).join('\n').slice(0, 2000);
        store.update(uid, [id], { note });
        await chat.temp(uid, `<b>${esc(cut(task.title, 200))}</b>: шаги добавлены`, actionKeyboard(store, uid, store.get(uid, id), 'steps'), 120);
        return chat.sync(uid);
      }
    } else {
      const due = await ai.due(task.title, nowIn(uid).zoneName);
      if (due) return aiNote(uid, `ИИ предлагает срок: <b>${DateTime.fromMillis(due, { zone: nowIn(uid).zoneName }).toFormat('dd.MM.yyyy HH:mm')}</b>`, [[btn('Применить', `ai:${id}:${due}`)]]);
    }
    await aiNote(uid, done ? `${done}. Отменить: /undo` : 'ИИ не смог ответить');
    return chat.sync(uid);
  }
  bot.callbackQuery(/^a:(prio|split|due|week):(\d+)$/, async (ctx) => {
    const uid = ctx.from.id;
    const [, op, id] = ctx.match;
    await toast(ctx);
    if (!aiOn(uid)) return aiNote(uid, 'ИИ выключен: /menu, настройки');
    await chat.drop(uid, ctx.callbackQuery.message.message_id);
    if (op !== 'week' && id === '0') {
      const list = store.active(uid).slice(0, 20);
      return aiNote(uid, `${AI_OPS[op]}: выберите задачу`, [...list.map((t) => [btn(cut(t.title, 40), `a:${op}:${t.id}`)]), [btn('Закрыть', 'm:close')]]);
    }
    // не ждем: ответ ИИ не должен задерживать остальные обновления
    runAi(uid, op, +id).catch((e) => console.error('ai:', e.message));
  });

  // ---------- пересланное сообщение ----------
  bot.on('message', async (ctx, next) => {
    const text = ctx.message.text ?? ctx.message.caption;
    if (!ctx.message.forward_origin || !text) return next();
    await chat.temp(ctx.from.id, 'Создать задачу из пересланного?', [[btn('Создать', 'fw', 'success'), btn('Нет', 'm:close')]], 600,
      { reply_parameters: { message_id: ctx.message.message_id } });
    chat.bump(ctx.from.id);
  });
  bot.callbackQuery('fw', async (ctx) => {
    const card = ctx.callbackQuery.message;
    const source = card.reply_to_message;
    const text = (source?.text ?? source?.caption)?.replace(/\s+/g, ' ').trim().slice(0, 1000);
    await toast(ctx, text ? undefined : 'Сообщение удалено');
    await chat.drop(ctx.from.id, card.message_id);
    if (text) await add({ from: ctx.from, message: { message_id: source.message_id }, deleteMessage: async () => {} }, [text]);
  });

  bot.on('message:pinned_message', (ctx) => ctx.deleteMessage().catch(() => {}));

  // ---------- добавление ----------
  async function add(ctx, lines) {
    const uid = ctx.from.id;
    const { settings } = store.user(uid);
    const created = [];
    const bad = [];
    for (const l of lines) {
      const p = parseFor(uid, l);
      if (!p.title || p.error) { bad.push(l); continue; }
      created.push({ id: store.create(uid, p, ctx.message.message_id), p });
    }
    if (bad.length) await chat.temp(uid, `Не записано (проверьте дату и текст):\n<code>${esc(bad.join('\n'))}</code>`, null, 30);
    if (!created.length) return;
    store.snapshot(uid, created.map((c) => c.id), true);
    if (settings.deleteMsgs && !bad.length) await ctx.deleteMessage().catch(() => {});

    const now = nowIn(uid);
    if (created.length === 1) {
      const [{ id, p }] = created;
      const task = store.get(uid, id);
      const far = p.dueAt && p.dueAt - store.now() > 60 * store.DAY;
      const year = far ? ` (${DateTime.fromMillis(p.dueAt, { zone: now.zone }).year} год)` : '';
      const kb = [[btn('Напомнить за...', `t:${id}:rem`), btn('Изменить', `t:${id}:edit`), btn('Отменить', `t:${id}:cancel`)]];
      if (p.past) kb.unshift([btn('Срок уже прошел: перенести на завтра', `t:${id}:mv:tom`)]);
      if (p.confidence < 1 && aiOn(uid)) {
        // не ждем: бот обрабатывает обновления по одному
        ai.due(p.title, now.zoneName).then((due) => due && chat.temp(uid,
          `ИИ предлагает срок: <b>${DateTime.fromMillis(due, { zone: now.zone }).toFormat('dd.MM.yyyy HH:mm')}</b>`,
          [[btn('Применить', `ai:${id}:${due}`)]], 60)).catch((e) => console.error('ai:', e.name));
      }
      await chat.temp(uid, `Записано: <b>${esc(cut(task.title, 100))}</b>${dueTag(task, now)}${year}, приоритет ${task.priority}`, kb, p.past ? 60 : 10);
    } else await chat.temp(uid, `Записано задач: ${created.length}`, null, 10);
    chat.bump(uid);
  }

  // без «+» каждая непустая строка это задача, иначе только строки с «+»
  function taskLines(uid, text) {
    const { plain } = store.user(uid).settings;
    return text.split('\n').map((l) => l.trim()).filter((l) => plain || l.startsWith('+'))
      .map((l) => l.replace(/^\+/, '').trim()).filter(Boolean);
  }

  // ---------- действия ----------
  function quickDue(uid, task, arg) {
    const now = nowIn(uid);
    const due = task.due_at ? DateTime.fromMillis(task.due_at, { zone: now.zone }) : null;
    const [h, m] = store.user(uid).settings.endOfDay.split(':').map(Number);
    const keep = (day) => day.set(task.has_time ? { hour: due.hour, minute: due.minute } : { hour: h, minute: m });
    const base = due && due > now ? due : now;
    if (arg === '1h' || arg === '3h') return [base.plus({ hours: parseInt(arg, 10) }), true];
    if (arg === 'eve') { const e = now.set({ hour: 19, minute: 0 }); return [e > now ? e : e.plus({ days: 1 }), true]; }
    if (arg === 'tom') return [keep(now.plus({ days: 1 })), !!task.has_time];
    if (arg === '2d') return [keep(base.plus({ days: 2 })), !!task.has_time];
    return [keep(now.startOf('week').plus({ weeks: 1 })), !!task.has_time];
  }

  async function finish(uid, ids, kind) {
    const names = ids.map((id) => cut(store.get(uid, id).title, 60)).join(', ');
    const undoId = kind === 'done' ? store.complete(uid, ids) : store.remove(uid, ids);
    if (!undoId) return false;
    await undoNotice(uid, `${kind === 'done' ? 'Выполнено' : 'Удалено'}: ${esc(cut(names, 200))}`, undoId);
    return true;
  }

  bot.callbackQuery(/^n:(\d+)$/, async (ctx) => {
    const uid = ctx.from.id;
    const id = +ctx.match[1];
    if (store.get(uid, id)?.status !== 'active') { await toast(ctx, 'Задача уже изменена'); return chat.sync(uid); }
    select(uid, id);
    await toast(ctx);
    await chat.sync(uid);
  });

  bot.callbackQuery(/^t:(\d+):([a-z]+)(?::(.+))?$/, async (ctx) => {
    const uid = ctx.from.id;
    const [, idStr, action, arg] = ctx.match;
    const id = +idStr;
    const mid = ctx.callbackQuery.message.message_id;
    const onMain = chat.isMain(uid, mid);
    const task = store.get(uid, id);
    if (task?.status !== 'active') {
      await toast(ctx, 'Задача уже изменена');
      if (!onMain) await chat.drop(uid, mid);
      return chat.sync(uid);
    }
    // перерисовать клавиатуру там, где нажали: на списке или на временной карточке
    const show = async (mode) => {
      await toast(ctx);
      if (onMain) { select(uid, id, mode); return chat.sync(uid); }
      await chat.sync(uid);
      chat.touch(uid, mid, 60);
      await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: actionKeyboard(store, uid, store.get(uid, id), mode) } }).catch(() => {});
    };
    const close = async (text) => {
      await toast(ctx, text);
      if (onMain) select(uid, null); else await chat.drop(uid, mid);
      await chat.sync(uid);
    };

    if (['move', 'rem', 'prio', 'edit', 'rep'].includes(action)) return show(action);
    if (action === 'back') return show('main');
    if (action === 'close') return close();
    if (action === 'done' || action === 'del') {
      await finish(uid, [id], action);
      return close(action === 'done' ? 'Выполнено' : 'Удалено');
    }
    if (action === 'cancel') { store.remove(uid, [id]); return close('Отменено'); }
    if (action === 'mv') {
      const [due, hasTime] = quickDue(uid, task, arg);
      store.update(uid, [id], { due_at: due.toMillis(), has_time: hasTime });
      return close('Срок перенесен');
    }
    if (action === 'p') { store.update(uid, [id], { priority: Math.min(10, Math.max(1, +arg)) }); return show('main'); }
    if (action === 'rp') { store.update(uid, [id], { repeat: arg === 'none' ? null : `${arg}:1` }); return show('main'); }
    if (action === 'r') { store.toggleReminder(uid, id, +arg); return show('rem'); }
    if (action === 'ra') {
      const r = parseReminder({ '1h': 'через 1 ч', eve: 'вечером', tom: 'завтра в 9:00' }[arg], null, store.now(), store.user(uid).tz);
      store.addReminder(id, r.fireAt);
      return close('Напоминание задано');
    }
    if (action === 'ics') {
      await toast(ctx);
      await ctx.replyWithDocument(new InputFile(Buffer.from(buildIcs(store, uid, id)), `task_${id}.ics`));
      return chat.bump(uid);
    }
    if (action === 'steps' || action === 'ai') return show(action);
    if (action === 'st') {
      const lines = task.note.split('\n');
      const l = lines[+arg];
      if (/^[☐☑] /.test(l ?? '')) lines[+arg] = (l[0] === '☐' ? '☑' : '☐') + l.slice(1);
      store.update(uid, [id], { note: lines.join('\n') });
      return show('steps');
    }
    if (action === 'rok') return close(`Напоминаний: ${store.reminders(id).length}`);
    if (action === 'ask') {
      await toast(ctx);
      const ask = await chat.temp(uid, ASK[arg], null, INPUT_MS / 1000);
      store.setUser(uid, { ui: { input: { type: arg, id, ask, until: store.now() + INPUT_MS } } });
      if (!onMain) await chat.drop(uid, mid);
      return chat.bump(uid);
    }
    return toast(ctx);
  });

  bot.callbackQuery('rv:move', async (ctx) => {
    const uid = ctx.from.id;
    const end = nowIn(uid).endOf('day').toMillis();
    const list = store.active(uid).filter((t) => t.due_at && t.due_at <= end);
    for (const t of list) {
      const [due, hasTime] = quickDue(uid, t, 'tom');
      store.update(uid, [t.id], { due_at: due.toMillis(), has_time: hasTime ? 1 : 0 });
    }
    await toast(ctx, `Перенесено: ${list.length}`);
    await chat.drop(uid, ctx.callbackQuery.message.message_id);
    await chat.sync(uid);
  });

  bot.callbackQuery(/^lg:([yn]):([A-F0-9]{8})$/, async (ctx) => {
    const uid = ctx.from.id;
    const [, answer, code] = ctx.match;
    const ok = answer === 'y' ? auth.approve(code, uid) : auth.deny(code);
    await toast(ctx, !ok ? 'Код устарел' : answer === 'y' ? 'Готово, вернитесь в приложение' : 'Вход отменен');
    await chat.drop(uid, ctx.callbackQuery.message.message_id);
  });

  bot.callbackQuery(/^u:(\d+)$/, async (ctx) => {
    const ok = store.undo(ctx.from.id, +ctx.match[1]);
    await toast(ctx, ok ? 'Отменено' : 'Уже нельзя отменить');
    await chat.drop(ctx.from.id, ctx.callbackQuery.message.message_id);
    await chat.sync(ctx.from.id);
  });

  // срабатывание напоминания
  bot.callbackQuery(/^s:(\d+):(done|10|60|tom)$/, async (ctx) => {
    const uid = ctx.from.id;
    const id = +ctx.match[1];
    const what = ctx.match[2];
    if (store.get(uid, id)?.status === 'active') {
      if (what === 'done') await finish(uid, [id], 'done');
      else if (what === 'tom') store.addReminder(id, nowIn(uid).plus({ days: 1 }).set({ hour: 9, minute: 0 }).toMillis());
      else store.addReminder(id, store.now() + +what * 60000);
    }
    await toast(ctx, what === 'done' ? 'Выполнено' : 'Отложено');
    await ctx.deleteMessage().catch(() => {});
    await chat.sync(uid);
  });

  // ---------- меню ----------
  async function openMenu(uid) {
    const p = menuPage(store, uid);
    await chat.temp(uid, p.text, p.keyboard, 60);
  }
  bot.callbackQuery(/^m:(.+)$/, async (ctx) => {
    const uid = ctx.from.id;
    let page = ctx.match[1];
    const mid = ctx.callbackQuery.message.message_id;
    await toast(ctx);
    chat.touch(uid, mid, 60);
    if (page.startsWith('arch:')) {
      const days = Number(page.slice(5));
      const file = new InputFile(Buffer.from(exportJson(store, uid, days ? store.now() - days * store.DAY : 0)), `archive_${nowIn(uid).toISODate()}.txt`);
      await ctx.api.sendDocument(uid, file, { reply_markup: { inline_keyboard: [[btn('Удалить из чата', 'm:close')]] } });
      await chat.drop(uid, mid);
      return chat.bump(uid);
    }
    if (page === 'close') return chat.drop(uid, mid);
    if (page === 'tasks') { await chat.drop(uid, mid); return chat.sync(uid, { bump: true }); }
    if (page === 'help') return ctx.editMessageText(help, { parse_mode: 'HTML', reply_markup: { inline_keyboard: [[btn('Назад', 'm:root')]] } });
    if (page === 'tzask') {
      const ask = await chat.temp(uid, ASK.tz, null, INPUT_MS / 1000);
      store.setUser(uid, { ui: { input: { type: 'tz', ask, until: store.now() + INPUT_MS } } });
      return chat.drop(uid, mid);
    }
    if (page === 'wipeyes') {
      for (const r of q('SELECT message_id FROM bot_messages WHERE user_id=?').all(uid)) await chat.drop(uid, r.message_id);
      store.wipe(uid);
      return ctx.reply('Все данные удалены.');
    }
    if (page.startsWith('cy:') || page.includes('=')) { page = applySetting(store, uid, page); await chat.sync(uid); }
    const p = menuPage(store, uid, page);
    await ctx.editMessageText(p.text, { parse_mode: 'HTML', reply_markup: { inline_keyboard: p.keyboard } }).catch((e) => {
      if (!(e instanceof GrammyError && /not modified/.test(e.description))) throw e;
    });
  });

  // ---------- команды и текст ----------
  async function numberCommand(ctx, nums, rest) {
    const uid = ctx.from.id;
    const ids = nums.map((n) => store.byNum(uid, n)).filter((id) => id && store.get(uid, id)?.status === 'active');
    if (!ids.length) { await chat.temp(uid, 'Нет задачи с таким номером', null, 8); return consume(ctx); }
    const [verb = '', ...tail] = rest.split(/\s+/);
    const value = tail.join(' ');
    const id = ids[0];
    const card = async (mode) => {
      const task = store.get(uid, id);
      await chat.temp(uid, `<b>${esc(cut(task.title, 300))}</b> <code>P${task.priority}</code>${dueTag(task, nowIn(uid))}${task.note ? `\n<blockquote>${esc(task.note)}</blockquote>` : ''}`,
        actionKeyboard(store, uid, task, mode), 60);
    };
    const fail = () => chat.temp(uid, 'Не понял команду, смотрите /help', null, 10);

    if (!verb) await card('main');
    else if (verb === 'edit') await card('edit');
    else if (verb === 'done' || verb === 'del') await finish(uid, ids, verb);
    else if (verb === 'p' && /^(10|[1-9])$/.test(value)) store.update(uid, ids, { priority: +value });
    else if (verb === 'text' && value) store.update(uid, [id], { title: value });
    else if (verb === 'rem') {
      const task = store.get(uid, id);
      // «1ч» без «за» считается «за 1 ч», если у задачи есть срок
      const r = parseReminder(value, task.due_at, store.now(), store.user(uid).tz);
      if (r && r.fireAt > store.now()) { store.addReminder(id, r.fireAt, r.offset); await chat.temp(uid, 'Напоминание задано', null, 8); } else await fail();
    } else {
      const p = parseFor(uid, `x ${rest}`);
      if (p.dueAt && p.title === 'x') store.update(uid, ids, { due_at: p.dueAt, has_time: p.hasTime }); else await fail();
    }
    await consume(ctx);
  }

  async function pendingInput(ctx, input, text) {
    const uid = ctx.from.id;
    store.setUser(uid, { ui: { input: null } });
    let ok = true;
    if (input.type === 'tz') {
      ok = IANAZone.isValidZone(text);
      if (ok) store.setUser(uid, { tz: text });
    } else if (store.get(uid, input.id)?.status !== 'active') ok = false;
    else if (input.type === 'text') store.update(uid, [input.id], { title: text });
    else if (input.type === 'note') store.update(uid, [input.id], { note: text === '-' ? '' : text });
    else if (input.type === 'due') {
      const p = parseFor(uid, `x ${text}`);
      ok = !!p.dueAt && p.title === 'x';
      if (ok) store.update(uid, [input.id], { due_at: p.dueAt, has_time: p.hasTime });
    } else if (input.type === 'rem') {
      const r = parseReminder(text, store.get(uid, input.id).due_at, store.now(), store.user(uid).tz);
      ok = !!r && r.fireAt > store.now();
      if (ok) store.addReminder(input.id, r.fireAt, r.offset);
    }
    await chat.temp(uid, ok ? 'Сохранено' : 'Не получилось разобрать, изменения не внесены', null, 8);
    await chat.drop(uid, input.ask);
    await consume(ctx);
  }

  // ---------- ИИ: только если включен в .env и в настройках пользователя ----------
  const aiOn = (uid) => ai && store.user(uid).settings.ai;
  bot.on('message:voice', async (ctx) => {
    const uid = ctx.from.id;
    if (!aiOn(uid) || ctx.message.voice.duration > 120) return chat.bump(uid);
    let text = null;
    try {
      const file = await ctx.getFile();
      const res = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`);
      text = await ai.transcribe(await res.arrayBuffer());
    } catch (e) { console.error('voice:', e.name); }
    if (text) return add(ctx, [text.replace(/\.$/, '')]);
    await chat.temp(uid, 'Не удалось распознать голосовое', null, 15);
    chat.bump(uid);
  });
  bot.on('message:text', async (ctx) => {
    const uid = ctx.from.id;
    const text = ctx.message.text.trim();

    const num = text.match(/^\/(\d+(?:,\d+)*)(?:@\w+)?(?:\s+([\s\S]+))?$/);
    if (num) return numberCommand(ctx, num[1].split(',').map(Number), num[2]?.trim() ?? '');

    const cmd = text.match(/^\/([a-z]+)(?:@\w+)?/)?.[1];
    if (cmd) {
      const login = text.match(/^\/start(?:@\w+)?\s+login_([A-F0-9]{8})$/)?.[1];
      if (login) {
        if (!auth.pending(login)) await chat.temp(uid, 'Ссылка входа устарела, начните вход в приложении заново', null, 15);
        else await chat.temp(uid, `<b>Вход в приложение</b>\nКод: <code>${login.slice(0, 4)}-${login.slice(4)}</code>\n\nПодтверждайте, только если вы сами нажали «Войти» и видите этот код на своем экране. Иначе чужое устройство получит доступ к вашим задачам.`,
          [[btn('Это я, войти', `lg:y:${login}`, 'success'), btn('Отмена', `lg:n:${login}`, 'danger')]], 300);
        return consume(ctx);
      }
      if (cmd === 'logout') {
        auth.logoutAll(uid);
        await chat.temp(uid, 'Все приложения отключены', null, 8);
        return consume(ctx);
      }
      if (cmd === 'start') {
        await ctx.reply(help, { parse_mode: 'HTML' });
        const p = menuPage(store, uid, 'tz');
        await chat.temp(uid, p.text, p.keyboard, 120);
        return chat.sync(uid, { bump: true });
      }
      const close = [[btn('Закрыть', 'm:close')]];
      const tag = text.match(/^\/tasks(?:@\w+)?\s+(#[\p{L}\p{N}_]+)/u)?.[1];
      if (tag) { await chat.temp(uid, tagView(store, uid, tag), close, 90); return consume(ctx); }
      if (cmd === 'ai') {
        const num = text.match(/^\/ai(?:@\w+)?\s+\/?(\d+)/)?.[1];
        const id = (num && store.byNum(uid, +num)) || 0;
        if (!aiOn(uid)) await aiNote(uid, 'ИИ выключен: проверьте /menu и .env');
        else await aiNote(uid, '<b>Функции ИИ</b>', [...Object.entries(AI_OPS).map(([op, label]) => [btn(label, `a:${op}:${id}`)]), [btn('Закрыть', 'm:close')]]);
        return consume(ctx);
      }
      if (cmd === 'next') {
        const n = nextView(store, uid);
        await chat.temp(uid, n.text, n.id ? [[btn('Выполнено', `t:${n.id}:done`, 'success'), btn('Перенести', `t:${n.id}:move`)], ...close] : close, 90);
        return consume(ctx);
      }
      if (cmd === 'stats') { await chat.temp(uid, statsView(store, uid), close, 90); return consume(ctx); }
      if (cmd === 'tasks') { await ctx.deleteMessage().catch(() => {}); return chat.sync(uid, { bump: true }); }
      if (cmd === 'today' || cmd === 'week') await chat.temp(uid, periodView(store, uid, cmd), [[btn('Закрыть', 'm:close')]], 90);
      else if (cmd === 'app') {
        if (webappUrl) await chat.temp(uid, 'Приложение', [[{ text: 'Открыть', web_app: { url: webappUrl } }]], 60);
        else await chat.temp(uid, 'Приложение не настроено (WEBAPP_URL)', null, 8);
      }
      else if (cmd === 'archive') { const a = menuPage(store, uid, 'archive'); await chat.temp(uid, a.text, a.keyboard, 60); }
      else if (cmd === 'menu') await openMenu(uid);
      else if (cmd === 'help') await chat.temp(uid, help, [[btn('Закрыть', 'm:close')]], 120);
      else if (cmd === 'undo') await chat.temp(uid, store.undo(uid) ? 'Действие отменено' : 'Нечего отменять', null, 8);
      else await chat.temp(uid, 'Неизвестная команда, смотрите /help', null, 8);
      return consume(ctx);
    }

    if (text.startsWith('+')) return add(ctx, taskLines(uid, text));

    const input = store.user(uid).ui.input;
    if (input && input.until > store.now()) return pendingInput(ctx, input, text);
    if (store.user(uid).settings.plain && !text.startsWith('/')) return add(ctx, taskLines(uid, text));
    chat.bump(uid);
  });

  bot.on('message', (ctx) => chat.bump(ctx.from.id));

  // правка исходного сообщения обновляет задачи
  bot.on('edited_message:text', async (ctx) => {
    const uid = ctx.from.id;
    const ids = store.bySource(uid, ctx.editedMessage.message_id);
    const lines = taskLines(uid, ctx.editedMessage.text);
    if (!ids.length || ids.length !== lines.length) return;
    for (const [i, id] of ids.entries()) {
      const p = parseFor(uid, lines[i]);
      if (!p.title || p.error) continue;
      store.update(uid, [id], { title: p.title, due_at: p.dueAt, has_time: p.hasTime, repeat: p.repeat, ...(p.priority && { priority: p.priority }) });
    }
    await chat.sync(uid);
  });

  bot.catch((e) => console.error('update', e.ctx.update.update_id, e.error.message));
  return { bot, chat };
}
