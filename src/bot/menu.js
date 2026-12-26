// Меню и временные виды /today, /week.
import { DateTime, IANAZone } from 'luxon';
import { btn, rows, sortTasks, line, esc } from '../core/render.js';
import { DEFAULTS } from '../core/tasks.js';

export const HELP = `<b>Как добавить задачу</b>
<code>+ 10 сделать дз до пятницы</code>
<code>+ купить билеты завтра в 18</code>
<code>+ отчет !8 след пт</code>

Число 1-10 после «+» это приоритет (10 самый высокий). Несколько строк с «+» создают несколько задач.

<b>Команды</b>
/3 - задача номер 3; /3 done, /3 del, /3 p 8, /3 до пт 18:00, /3 text Новый текст, /3 rem 1ч
/1,4,5 done - несколько сразу
/undo, /tasks, /today, /week, /menu`;

const CYCLE = {
  endOfDay: ['18:00', '21:00', '23:59'],
  quiet: [null, '23-08', '22-07', '00-09'],
  ai: [false, true],
  digest: [null, '07:00', '08:30', '10:00'],
  sort: ['date', 'priority'],
  compact: [true, false],
  deleteMsgs: [true, false],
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
      [b(`Сортировка: ${s.sort === 'date' ? 'по сроку' : 'по приоритету'}`, 'cy:sort')],
      [b(`Компактно: ${onOff(s.compact)}`, 'cy:compact'), b(`Удалять мои: ${onOff(s.deleteMsgs)}`, 'cy:deleteMsgs')],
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
  const fmt = (t) => line(t, num.get(t.id) ?? '-', now);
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
