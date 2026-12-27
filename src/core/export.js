// Экспорт, импорт и .ics (разделы 12 и 13 ТЗ).
import { DateTime } from 'luxon';
import { z } from 'zod';

const DT = 'yyyy-MM-dd HH:mm';
const at = (ms, tz) => DateTime.fromMillis(ms, { zone: tz });

export function exportJson(store, uid, since = null) {
  const { tz } = store.user(uid);
  const item = (t) => ({ задача: t.title, приоритет: t.priority, ...(t.note && { заметка: t.note }), ...(t.repeat && { повтор: t.repeat }),
    ...(t.due_at && { срок: at(t.due_at, tz).toFormat(t.has_time ? DT : 'yyyy-MM-dd') }),
    ...(t.done_at && { выполнено: at(t.done_at, tz).toFormat(DT), ...(t.due_at && { вовремя: t.done_at <= t.due_at }) }) });
  const done = store.doneSince(uid, since ?? 0);
  const days = {};
  for (const t of done) (days[at(t.done_at, tz).toISODate()] ??= []).push(item(t));
  const active = since === null ? store.active(uid) : [];
  return JSON.stringify({ выгружено: at(store.now(), tz).toFormat(DT), всего: active.length + done.length, активные: active.map(item), дни: days }, null, 2);
}

const Item = z.object({
  задача: z.string().min(1).max(1000), приоритет: z.number().int().min(1).max(10), заметка: z.string().max(2000).optional(),
  повтор: z.string().regex(/^(day|week|month|year):[1-9]\d{0,2}$/).optional(), срок: z.string().optional(), выполнено: z.string().optional(),
});
const File = z.object({ активные: z.array(Item).max(2000).default([]), дни: z.record(z.string(), z.array(Item)).default({}) });

export function importJson(store, uid, data) {
  const file = File.parse(data);
  const { tz } = store.user(uid);
  const read = (s) => {
    if (!s) return null;
    const d = DateTime.fromFormat(s, s.length > 10 ? DT : 'yyyy-MM-dd', { zone: tz });
    if (!d.isValid) throw Object.assign(new Error(`Неверная дата: ${s.slice(0, 20)}`), { statusCode: 400 });
    return (s.length > 10 ? d : d.endOf('day').startOf('minute')).toMillis();
  };
  const key = (title, due, done) => JSON.stringify([title, due, !!done]);
  const seen = new Set([...store.active(uid), ...store.doneSince(uid, 0)].map((t) => key(t.title, t.due_at, t.done_at)));
  return store.db.transaction(() => {
    let added = 0;
    for (const x of [...file.активные, ...Object.values(file.дни).flat()]) {
      const due = read(x.срок);
      const done = read(x.выполнено);
      if (seen.has(key(x.задача, due, done))) continue;
      seen.add(key(x.задача, due, done));
      const id = store.create(uid, { title: x.задача, priority: x.приоритет, dueAt: due, hasTime: x.срок?.length > 10, repeat: x.повтор ?? null });
      if (x.заметка) store.update(uid, [id], { note: x.заметка });
      if (done) {
        store.update(uid, [id], { status: 'done', done_at: done });
        store.db.prepare('DELETE FROM reminders WHERE task_id=?').run(id);
      }
      added++;
    }
    return added;
  })();
}

const text = (s) => s.replaceAll('\\', '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, '\\$&');
const utc = (ms) => at(ms, 'utc').toFormat("yyyyMMdd'T'HHmmss'Z'");
// строка .ics не длиннее 75 байт, продолжение начинается с пробела
function fold(line) {
  let out = '';
  let size = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (size + n > 75) { out += '\r\n '; size = 1; }
    out += ch;
    size += n;
  }
  return out;
}

export function buildIcs(store, uid, only = null) {
  const { tz } = store.user(uid);
  const freq = { day: 'DAILY', week: 'WEEKLY', month: 'MONTHLY', year: 'YEARLY' };
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//planner//RU', 'X-WR-CALNAME:Планировщик'];
  for (const t of store.active(uid).filter((x) => x.due_at && (only === null || x.id === only))) {
    const day = at(t.due_at, tz);
    lines.push('BEGIN:VEVENT', `UID:task-${t.id}@planner`, `SEQUENCE:${t.version}`, `DTSTAMP:${utc(t.updated_at)}`, `SUMMARY:${text(t.title)}`);
    if (t.note) lines.push(`DESCRIPTION:${text(t.note)}`);
    if (t.has_time) lines.push(`DTSTART:${utc(t.due_at)}`, `DTEND:${utc(t.due_at + 1800000)}`);
    else lines.push(`DTSTART;VALUE=DATE:${day.toFormat('yyyyMMdd')}`, `DTEND;VALUE=DATE:${day.plus({ days: 1 }).toFormat('yyyyMMdd')}`);
    if (t.repeat) {
      const [unit, n] = t.repeat.split(':');
      lines.push(`RRULE:FREQ=${freq[unit]};INTERVAL=${n}`);
    }
    for (const r of store.reminders(t.id)) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${text(t.title)}`, `TRIGGER;VALUE=DATE-TIME:${utc(r.fire_at)}`, 'END:VALARM');
    lines.push('END:VEVENT');
  }
  return [...lines, 'END:VCALENDAR'].map(fold).join('\r\n') + '\r\n';
}
