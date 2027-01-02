// Сортировка, HTML-разметка, разбиение на части и клавиатуры списка. Без обращения к Telegram.
import { DateTime } from 'luxon';

export const LIMITS = { chars: 3500, tasks: 30, parts: 4, perRow: 8 };
export const esc = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
export const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);
export const btn = (text, data, style) => ({ text, callback_data: data, ...(style && { style }) });
export const rows = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));

const SECTIONS = [['over', '<b><u>Просрочено</u></b>'], ['today', '<b>Сегодня</b>'], ['tomorrow', '<b>Завтра</b>'],
  ['week', '<b>Эта неделя</b>'], ['later', '<b>Позже</b>'], ['none', '<b>Без срока</b>']];
const WD = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];

function sectionOf(t, now) {
  if (!t.due_at) return 'none';
  const d = DateTime.fromMillis(t.due_at, { zone: now.zone });
  if (t.due_at < now.toMillis()) return 'over';
  if (d.hasSame(now, 'day')) return 'today';
  if (d.hasSame(now.plus({ days: 1 }), 'day')) return 'tomorrow';
  return d <= now.endOf('week') ? 'week' : 'later';
}

export function sortTasks(tasks, now, mode = 'date') {
  const order = SECTIONS.map(([k]) => k);
  const day = (t) => (t.due_at ? DateTime.fromMillis(t.due_at, { zone: now.zone }).toISODate() : '9999');
  return tasks.map((t) => ({ ...t, section: sectionOf(t, now) })).sort((a, b) =>
    order.indexOf(a.section) - order.indexOf(b.section)
    || (mode === 'priority' ? b.priority - a.priority : 0)
    || day(a).localeCompare(day(b))
    || b.priority - a.priority
    || (a.due_at ?? 0) - (b.due_at ?? 0)
    || a.id - b.id);
}

export function dueTag(t, now) {
  if (!t.due_at) return '';
  const d = DateTime.fromMillis(t.due_at, { zone: now.zone });
  const sec = sectionOf(t, now);
  const clock = t.has_time ? ` ${d.toFormat('HH:mm')}` : '';
  let label;
  if (sec === 'today') label = t.has_time ? d.toFormat('HH:mm') : 'сегодня';
  else if (sec === 'tomorrow' || sec === 'week') label = WD[d.weekday - 1] + clock;
  else label = d.toFormat(d.year === now.year ? 'dd.MM' : 'dd.MM.yyyy') + clock;
  // относительный формат только там, где есть точное время или срок уже прошел
  const relative = sec === 'over' || (sec === 'today' && t.has_time);
  return ` <tg-time unix="${Math.floor(t.due_at / 1000)}"${relative ? ' format="r"' : ''}>${label}</tg-time>`;
}

export function line(t, n, now, compact = true) {
  const title = esc(cut(t.title, 200));
  const repeat = t.repeat ? ' (повтор)' : '';
  const noteLines = (t.note || '').split('\n');
  const steps = noteLines.filter((l) => /^[☐☑] /.test(l));
  const text = noteLines.filter((l) => !/^[☐☑] /.test(l)).join('\n').trim();
  const note = (!compact && text ? `\n<i>${esc(cut(text, 150))}</i>` : '')
    + steps.slice(0, 15).map((l) => `\n${esc(cut(l, 100))}`).join('')
    + (steps.length > 15 ? `\nЕще шагов: ${steps.length - 15}` : '');
  const dot = /[.!?…]$/.test(title) ? '' : '.';
  let due = '';
  if (t.due_at) {
    const d = DateTime.fromMillis(t.due_at, { zone: now.zone });
    const label = d.toFormat(d.year === now.year ? 'dd.MM' : 'dd.MM.yyyy') + (t.has_time ? d.toFormat(' HH:mm') : '');
    due = ` До: <tg-time unix="${Math.floor(t.due_at / 1000)}">${label}</tg-time>.`;
  }
  return `${n}: ${t.priority >= 8 ? `<b>${title}</b>` : title}${dot}${due} Приоритет ${t.priority}${repeat}${note}`;
}

// задача вместе с шагами в своем блоке; длинный блок сворачивается
export function block(t, n, now, compact) {
  const body = line(t, n, now, compact);
  return `<blockquote${body.split('\n').length > 5 ? ' expandable' : ''}>${body}</blockquote>`;
}

const visible = (html) => html.replace(/<[^>]+>/g, '').length;

export function renderList({ tasks, done = [], now, settings }) {
  const sorted = sortTasks(tasks, now, settings.sort);
  const items = sorted.map((t, i) => ({ id: t.id, num: i + 1, section: t.section, text: block(t, i + 1, now, settings.compact) }));
  const parts = [[]];
  let size = 0;
  for (const it of items) {
    let part = parts.at(-1);
    const len = visible(it.text) + 1;
    if (part.length && (part.length >= LIMITS.tasks || size + len > LIMITS.chars)) { parts.push(part = []); size = 0; }
    part.push(it);
    size += len;
  }
  const hidden = parts.splice(LIMITS.parts).flat().length;
  const seen = new Set();
  const out = parts.map((part, pi) => {
    const blocks = [pi === 0 ? `<b>Задачи</b> (${items.length})` : '<b>Задачи</b> (продолжение)'];
    for (const [key, head] of SECTIONS) {
      const list = part.filter((x) => x.section === key);
      if (!list.length) continue;
      const body = `${head}${seen.has(key) ? ' (продолжение)' : ''}\n${list.map((x) => x.text).join('\n')}`;
      seen.add(key);
      blocks.push(body);
    }
    return { blocks, ids: part.map((x) => x.id), nums: part.map((x) => x.num), items: part };
  });
  const last = out.at(-1);
  if (hidden) last.blocks.push(`Еще задач: ${hidden} (смотрите /week)`);
  if (done.length) {
    last.blocks.push(`<blockquote expandable><b>Выполнено сегодня: ${done.length}</b>\n${done.slice(-5).map((t) => `<s>${esc(cut(t.title, 60))}</s>`).join('\n')}</blockquote>`);
  }
  if (!items.length) out[0].blocks.push('Задач нет.');
  last.blocks.push(`<code>${settings.plain ? '' : '+ '}8 сделать дз пт</code>`);
  return {
    order: items.map((x) => x.id),
    parts: out.map((p) => ({
      ids: p.ids, items: p.items, text: p.blocks.join('\n\n'),
      keyboard: rows(p.items.map((x) => btn(String(x.num), `n:${x.id}`)), LIMITS.perRow),
    })),
  };
}
