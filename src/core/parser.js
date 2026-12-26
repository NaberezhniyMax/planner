// Разбор «[приоритет] текст [срок]». Чистые функции: время и пояс передаются снаружи.
import { DateTime } from 'luxon';
import { fromUk } from './uk.js';

const WD = [/^(пн|понедельник[ау]?)$/, /^(вт|вторник[ау]?)$/, /^(ср|сред[ауые])$/, /^(чт|четверг[ау]?)$/,
  /^(пт|пятниц[ауые])$/, /^(сб|суббот[ауые])$/, /^(вс|воскресень[еюя])$/];
const MONTHS = ['янв', 'фев', 'мар', 'апр', 'ма[йя]', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const WDR = '(пн|вт|ср|чт|пт|сб|вс|понедельник[ау]?|вторник[ау]?|сред[ауые]|четверг[ау]?|пятниц[ауые]|суббот[ауые]|воскресень[еюя])';
const NEXT = '(?:след|следующ(?:ий|ая|ее|ую|ей|ем)|некст)';
const PRE = '(?:(?:до|к|в|во|на) )?';
const re = (s) => new RegExp(`^${s}$`);
const wdIndex = (w) => WD.findIndex((r) => r.test(w)) + 1;

function unit(u) {
  if (/^(м|мин|минуту|минуты|минут)$/.test(u)) return 'minutes';
  if (/^(ч|час|часа|часов)$/.test(u)) return 'hours';
  if (/^(д|дн|день|дня|дней)$/.test(u)) return 'days';
  if (/^(нед|неделю|недели|недель)$/.test(u)) return 'weeks';
  if (/^(мес|месяц|месяца|месяцев)$/.test(u)) return 'months';
  return null;
}

// Каждый атом: [регулярка, обработчик -> {kind, ...} | null]
const ATOMS = [
  [re(`(?:каждый день|ежедневно)`), () => ({ kind: 'repeat', repeat: 'day:1' })],
  [re(`(?:каждую неделю|еженедельно)`), () => ({ kind: 'repeat', repeat: 'week:1' })],
  [re(`(?:каждый месяц|ежемесячно)`), () => ({ kind: 'repeat', repeat: 'month:1' })],
  [re(`каждые (\\d+) (дня|дней|недели|недель)`), (m) => ({ kind: 'repeat', repeat: `${unit(m[2]) === 'days' ? 'day' : 'week'}:${+m[1] || 1}` })],
  [re(`кажд(?:ый|ую|ое) ${WDR}`), (m) => ({ kind: 'repeat', repeat: 'week:1', weekday: wdIndex(m[1]) })],
  [re(`${PRE}сегодня`), () => ({ kind: 'date', offset: 0 })],
  [re(`${PRE}завтра`), () => ({ kind: 'date', offset: 1 })],
  [re(`${PRE}послезавтра`), () => ({ kind: 'date', offset: 2 })],
  [re(`на ${NEXT} (?:неделе|недели) (?:в|во) ${WDR}`), (m) => ({ kind: 'date', weekday: wdIndex(m[1]), next: true })],
  [re(`${PRE}(${NEXT} )?${WDR}`), (m) => ({ kind: 'date', weekday: wdIndex(m[2]), next: !!m[1] })],
  [re(`${PRE}(\\d{1,2})[./](\\d{1,2})(?:[./](\\d{2}|\\d{4}))?`), (m) => (+m[2] >= 1 && +m[2] <= 12
    ? { kind: 'date', day: +m[1], month: +m[2], year: m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : null } : null)],
  [re(`${PRE}(\\d{1,2}) (${MONTHS.join('|')})[а-я]*(?: (\\d{4}))?`), (m) => ({
    kind: 'date', day: +m[1], month: MONTHS.findIndex((x) => re(x).test(m[2])) + 1, year: m[3] ? +m[3] : null })],
  [re(`на выходных`), () => ({ kind: 'date', weekend: true })],
  [re(`(?:(?:до|в) )?(?:конца|конце|конец) (недели|месяца)`), (m) => ({ kind: 'date', endOf: m[1] === 'недели' ? 'week' : 'month' })],
  [re(`через полчаса`), () => ({ kind: 'rel', dur: { minutes: 30 } })],
  [re(`через (час|минуту|день|неделю|месяц)`), (m) => ({ kind: 'rel', dur: { [unit(m[1])]: 1 } })],
  [re(`через (\\d+) ?([а-я]+)`), (m) => (unit(m[2]) && +m[1] < 10000 ? { kind: 'rel', dur: { [unit(m[2])]: +m[1] } } : null)],
  [re(`(?:(?:до|к|в|на) )?(\\d{1,2}):(\\d{2})(?: (утра|вечера|дня|ночи))?`), (m) => time(+m[1], +m[2], m[3])],
  [re(`(?:до|к|в) (\\d{1,2})(?: (?:час|часа|часов))?(?: (утра|вечера|дня|ночи))?`), (m) => time(+m[1], 0, m[2])],
  [re(`(утром|днем|вечером|ночью)`), (m) => ({ kind: 'part', hour: { утром: 9, днем: 14, вечером: 19, ночью: 23 }[m[1]] })],
];

function time(h, mi, suffix) {
  if (h > 23 || mi > 59) return null;
  if ((suffix === 'вечера' || suffix === 'дня') && h < 12) h += 12;
  else if (!suffix && h >= 1 && h <= 6) h += 12;
  return { kind: 'time', hour: h, minute: mi };
}

function matchAtom(tokens, from, to) {
  const s = tokens.slice(from, to).map((t) => t.norm).join(' ');
  for (const [r, fn] of ATOMS) {
    const m = s.match(r);
    if (m) { const a = fn(m); if (a) return a; }
  }
  return null;
}

function tokenize(text) {
  return [...text.matchAll(/"[^"]*"|«[^»]*»|\S+/g)].map(([raw]) => {
    const quoted = /^["«]/.test(raw);
    return { raw: quoted ? raw.slice(1, -1) : raw, quoted,
      norm: quoted ? '\u0000' : fromUk(raw.toLowerCase().replaceAll('ё', 'е').replace(/[,;!?]+$|\.$/g, '')) };
  });
}

function extract(tokens) {
  const found = {};
  const slot = (a) => (a.kind === 'rel' || a.kind === 'date' ? 'date' : a.kind === 'part' ? 'time' : a.kind);
  const take = (from, to) => {
    const a = matchAtom(tokens, from, to);
    if (!a || found[slot(a)]) return false;
    found[slot(a)] = a;
    tokens.splice(from, to - from);
    return true;
  };
  const peel = (fromEnd) => {
    for (let again = true; again;) {
      again = false;
      for (let len = Math.min(6, tokens.length); len > 0 && !again; len--) {
        again = fromEnd ? take(tokens.length - len, tokens.length) : take(0, len);
      }
    }
  };
  peel(true);
  peel(false);
  // в середине строки срок распознается только после «до» или «к»
  for (let i = 1; i < tokens.length; i++) {
    if (tokens[i].norm !== 'до' && tokens[i].norm !== 'к') continue;
    for (let len = Math.min(5, tokens.length - i); len > 1; len--) if (take(i, i + len)) { i--; break; }
  }
  return found;
}

function resolve(found, now, endOfDay) {
  const { date, time: t, repeat } = found;
  if (!date && !t && !repeat) return { dueAt: null, hasTime: false };
  const [eh, em] = endOfDay.split(':').map(Number);
  const hm = t ? { hour: t.hour, minute: t.minute || 0 } : null;
  const at = (d) => d.set({ ...(hm || { hour: eh, minute: em }), second: 0, millisecond: 0 });
  let day;
  if (date?.kind === 'rel') {
    if (date.dur.minutes || date.dur.hours) return { dueAt: now.plus(date.dur).toMillis(), hasTime: true };
    day = now.plus(date.dur);
  } else if (date?.weekday || (!date && repeat?.weekday)) {
    const wd = date?.weekday || repeat.weekday;
    if (date?.next) day = now.startOf('week').plus({ weeks: 1, days: wd - 1 });
    else {
      let diff = (wd - now.weekday + 7) % 7;
      if (diff === 0 && !(hm && at(now) > now)) diff = 7;
      day = now.plus({ days: diff });
    }
  } else if (date?.offset !== undefined) day = now.plus({ days: date.offset });
  else if (date?.weekend) day = now.weekday >= 6 ? now : now.set({ weekday: 6 });
  else if (date?.endOf) day = now.endOf(date.endOf);
  else if (date) {
    const make = (year) => DateTime.fromObject({ year, month: date.month, day: date.day }, { zone: now.zone });
    day = make(date.year ?? now.year);
    if (!date.year && (!day.isValid || day < now.startOf('day'))) day = make(now.year + 1);
    if (!day.isValid) return { dueAt: null, hasTime: false, error: 'date' };
  } else day = hm && at(now) <= now ? now.plus({ days: 1 }) : now;
  const due = at(day);
  return { dueAt: due.toMillis(), hasTime: !!hm, past: due <= now };
}

export function parse(text, now, tz = 'Europe/Kyiv', opts = {}) {
  const local = DateTime.fromMillis(+now, { zone: tz });
  let body = text.trim();
  let priority = null;
  const lead = body.match(/^(10|[1-9])\s+(?=\S)/);
  if (lead) { priority = +lead[1]; body = body.slice(lead[0].length); }
  body = body.replace(/(^|\s)!(10|[1-9])(?=\s|$)/, (_, sp, p) => { priority = +p; return sp; });
  const tokens = tokenize(body);
  const found = extract(tokens);
  const r = resolve(found, local, opts.endOfDay || '23:59');
  const title = tokens.map((t) => t.raw).join(' ').replace(/[\s,;-]+$/, '');
  return { title, priority, repeat: found.repeat?.repeat ?? null, ...r,
    confidence: r.error ? 0 : /\b(на той неделе|после)\b/i.test(title) ? 0.4 : 1 };
}

// Напоминание: «2ч», «за день в 18:00», «в пт в 9», «через 30 мин».
export function parseReminder(text, dueAt, now, tz) {
  const s = text.trim().toLowerCase().replaceAll('ё', 'е');
  const m = s.match(/^(за )?(\d+)? ?(мин(?:ут[уы]?)?|м|ч(?:ас(?:а|ов)?)?|д(?:ень|ня|ней|н)?)(?: в (\d{1,2})(?::(\d{2}))?)?$/);
  if (m) {
    const n = +(m[2] || 1);
    const u = unit(m[3]);
    if (!dueAt && m[1]) return null;
    if (dueAt) {
      if (m[4]) {
        const d = DateTime.fromMillis(dueAt, { zone: tz }).minus({ [u]: n }).set({ hour: +m[4], minute: +(m[5] || 0) });
        return d.isValid ? { fireAt: d.toMillis(), offset: null } : null;
      }
      const offset = n * { minutes: 1, hours: 60, days: 1440 }[u];
      return { fireAt: dueAt - offset * 60000, offset };
    }
    return { fireAt: +now + DateTime.fromMillis(0).plus({ [u]: n }).toMillis(), offset: null };
  }
  const p = parse(`x ${s}`, now, tz, { endOfDay: '09:00' });
  return p.dueAt && p.title === 'x' ? { fireAt: p.dueAt, offset: null } : null;
}
