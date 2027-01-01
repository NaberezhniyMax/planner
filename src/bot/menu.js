// Меню и временные виды /today, /week.
import { DateTime, IANAZone } from 'luxon';
import { btn, rows, sortTasks, block, esc } from '../core/render.js';
import { DEFAULTS } from '../core/tasks.js';

export const HELP = `<b>Как добавить задачу</b>
<code>+ 10 сделать дз до пятницы (тест)</code>
<code>+ купить билеты завтра в 18</code>
<code>+ отчет !8 след пт</code>

Просто напишите задачу, «+» не обязателен (отключается в /menu, тогда нужен «+»). Число 1-10 в начале это приоритет (10 самый высокий). Каждая строка - отдельная задача.

<b>Команды</b>
/3 - задача номер 3; /3 done, /3 del, /3 p 8, /3 до пт 18:00, /3 text Новый текст, /3 rem 1ч
/1,4,5 done - несколько сразу
/undo, /tasks, /today, /week, /menu
/ai [номер] - функции ИИ
/next - самое важное сейчас, /stats - итоги недели
/tasks #тег - задачи с тегом
/logout - выйти из приложения на всех устройствах

<b>Частые вопросы</b>
ИИ: включается в /menu, потом /ai или /ai 3 (приоритет, шаги, срок, обзор).
Теги: добавьте #слово в название.
Повторы: «каждую неделю» в тексте задачи.
Из чужого сообщения: перешлите его боту.

<b>Приложение на экран «Домой»</b>
Откройте адрес приложения в обычном браузере, не внутри Telegram.
Android (Chrome): меню ⋮, затем «Установить приложение» или «Добавить на главный экран».
iPhone, iPad (Safari): кнопка «Поделиться», затем «На экран Домой» и «Добавить».
После установки откройте значок и нажмите «Войти через Telegram».`;

const CYCLE = {
  endOfDay: ['18:00', '21:00', '23:59'],
  quiet: [null, '23-08', '22-07', '00-09'],
  ai: [false, true],
  digest: [null, '07:00', '08:30', '10:00'],
  review: [null, '19:00', '21:00', '22:00'],
  weekly: [false, true],
  sort: ['date', 'priority'],
  compact: [true, false],
  deleteMsgs: [true, false],
  plain: [true, false],
};
export const ZONES = ['Europe/Kyiv', 'Europe/Warsaw', 'Europe/Berlin', 'Europe/London'];

export function menuPage(store, uid, page = 'root') {
  const { tz, settings: s } = store.user(uid);
  const b = (t, d, style) => btn(t, `m:${d}`, style);
  const back = b('Назад', 'root');
  const onOff = (v) => (v ? 'да' : 'нет');
  if (page === 'settings') {
    return { text: '<b>Настройки</b>', keyboard: [
      [b(`Пояс: ${tz}`, 'tz')],
      [b(`Конец дня: ${s.endOfDay}`, 'cy:endOfDay'), b(`Приоритет: ${s.priority}`, 'prio')],
      [b('Напоминания по умолчанию', 'rem')],
      [b(`Тихие часы: ${s.quiet ?? 'нет'}`, 'cy:quiet'), b(`Сводка: ${s.digest ?? 'нет'}`, 'cy:digest')],
      [b(`Вечерний разбор: ${s.review ?? 'выкл'}`, 'cy:review'), b(`Обзор недели: ${onOff(s.weekly)}`, 'cy:weekly')],
      [b(`Сортировка: ${s.sort === 'date' ? 'по сроку' : 'по приоритету'}`, 'cy:sort')],
      [b(`Компактно: ${onOff(s.compact)}`, 'cy:compact'), b(`Удалять мои: ${onOff(s.deleteMsgs)}`, 'cy:deleteMsgs')],
      [b(`Добавлять без «+»: ${onOff(s.plain)}`, 'cy:plain')],
      [b(`ИИ (текст уходит третьей стороне): ${onOff(s.ai)}`, 'cy:ai')],
      [b('Удалить все данные', 'wipe', 'danger')], [back]] };
  }
  if (page === 'archive') return { text: 'Выполненные задачи файлом', keyboard: [[b('Неделя', 'arch:7'), b('Месяц', 'arch:30'), b('Все', 'arch:0')], [b('Закрыть', 'close')]] };
  if (page === 'tz') return { text: 'Часовой пояс', keyboard: [...rows(ZONES.map((z) => b(z, `tz=${z}`, z === tz ? 'success' : undefined)), 2), [b('Свой', 'tzask'), b('Назад', 'settings')]] };
  if (page === 'prio') return { text: 'Приоритет по умолчанию', keyboard: [...rows(Array.from({ length: 10 }, (_, i) => b(String(i + 1), `pr=${i + 1}`, i + 1 === s.priority ? 'success' : undefined)), 5), [b('Назад', 'settings')]] };
  if (page === 'rem') return { text: 'Напоминания для новых задач со сроком', keyboard: [
    [[10, 'за 10 мин'], [60, 'за 1 ч'], [1440, 'за 1 день']].map(([v, l]) => b(l, `rm=${v}`, s.reminders.includes(v) ? 'success' : undefined)),
    [b('Назад', 'settings')]] };
  if (page === 'wipe') return { text: 'Удалить все задачи и настройки без возможности восстановления?', keyboard: [[b('Да, удалить', 'wipeyes', 'danger'), b('Нет', 'settings')]] };
  return { text: '<b>Меню</b>', keyboard: [[b('Настройки', 'settings'), b('Помощь', 'help')], [b('Архив', 'archive')], [b('Обновить список', 'tasks'), b('Закрыть', 'close')]] };
}

// Возвращает страницу, которую надо показать после изменения настройки.
export function applySetting(store, uid, cmd) {
  const { settings: s } = store.user(uid);
  if (cmd.startsWith('cy:')) {
    const key = cmd.slice(3);
    if (!(key in CYCLE) || !(key in DEFAULTS)) return 'settings';
    const list = CYCLE[key];
    store.setUser(uid, { settings: { [key]: list[(list.indexOf(s[key]) + 1) % list.length] } });
    return 'settings';
  }
  const [k, v] = cmd.split('=');
  if (k === 'tz' && IANAZone.isValidZone(v)) store.setUser(uid, { tz: v });
  if (k === 'pr') store.setUser(uid, { settings: { priority: +v } });
  if (k === 'rm') {
    const n = +v;
    store.setUser(uid, { settings: { reminders: s.reminders.includes(n) ? s.reminders.filter((x) => x !== n) : [...s.reminders, n] } });
    return 'rem';
  }
  return 'settings';
}

export function periodView(store, uid, period) {
  const { tz } = store.user(uid);
  const now = DateTime.fromMillis(store.now(), { zone: tz });
  const order = store.db.prepare('SELECT num, task_id FROM render_map WHERE user_id=?').all(uid);
  const num = new Map(order.map((r) => [r.task_id, r.num]));
  const all = sortTasks(store.active(uid), now).filter((t) => t.due_at);
  const limit = now.plus({ days: period === 'today' ? 0 : 6 }).endOf('day').toMillis();
  const list = all.filter((t) => t.due_at <= limit);
  const fmt = (t) => block(t, num.get(t.id) ?? '-', now);
  const groups = new Map();
  for (const t of list) {
    const key = t.section === 'over' ? 'Просрочено' : DateTime.fromMillis(t.due_at, { zone: tz }).setLocale('ru').toFormat('cccc, dd.MM');
    groups.set(key, [...(groups.get(key) ?? []), fmt(t)]);
  }
  let text = `<b>${period === 'today' ? 'Сегодня' : 'Неделя'}</b>`;
  for (const [head, lines] of groups) {
    const block = `\n\n<b>${esc(head)}</b>\n${lines.join('\n')}`;
    if (text.length + block.length > 3900) { text += '\n\n...и другие задачи'; break; }
    text += block;
  }
  return list.length ? text : `${text}\n\nЗадач нет.`;
}

// /next: приоритет плюс надбавка за близость срока
export function nextView(store, uid) {
  const now = store.now();
  const { tz } = store.user(uid);
  const urgency = (t) => {
    if (!t.due_at) return 0;
    const left = (t.due_at - now) / store.DAY;
    return left < 0 ? 10 : left <= 1 ? 6 : left <= 3 ? 3 : left <= 7 ? 1 : 0;
  };
  const best = store.active(uid).sort((a, b) => b.priority + urgency(b) - a.priority - urgency(a) || (a.due_at ?? Infinity) - (b.due_at ?? Infinity))[0];
  if (!best) return { text: 'Задач нет.' };
  const num = store.db.prepare('SELECT num FROM render_map WHERE user_id=? AND task_id=?').get(uid, best.id)?.num;
  return { text: `<b>Сейчас важнее всего</b>\n${block(best, num ?? '-', DateTime.fromMillis(now, { zone: tz }))}`, id: best.id };
}

export function statsView(store, uid) {
  const { tz } = store.user(uid);
  const now = DateTime.fromMillis(store.now(), { zone: tz });
  const done = store.doneSince(uid, now.startOf('week').toMillis());
  const dated = done.filter((t) => t.due_at);
  const late = store.active(uid).filter((t) => t.due_at && t.due_at < store.now()).length;
  return `<b>Эта неделя</b>\nВыполнено: ${done.length}\nВовремя: ${dated.filter((t) => t.done_at <= t.due_at).length} из ${dated.length} со сроком\nСейчас просрочено: ${late}`;
}

export function tagView(store, uid, tag) {
  const { tz } = store.user(uid);
  const now = DateTime.fromMillis(store.now(), { zone: tz });
  const num = new Map(store.db.prepare('SELECT num, task_id FROM render_map WHERE user_id=?').all(uid).map((r) => [r.task_id, r.num]));
  const has = (t) => (t.title.toLowerCase().match(/#[\p{L}\p{N}_]+/gu) ?? []).includes(tag.toLowerCase());
  let text = `<b>${esc(tag)}</b>`;
  const list = sortTasks(store.active(uid).filter(has), now);
  for (const t of list) {
    const row = `\n${block(t, num.get(t.id) ?? '-', now)}`;
    if (text.length + row.length > 3900) return `${text}\n...и другие задачи`;
    text += row;
  }
  return list.length ? text : `${text}\nЗадач нет.`;
}
