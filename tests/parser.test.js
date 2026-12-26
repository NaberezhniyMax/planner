import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { parse, parseReminder } from '../src/core/parser.js';

const tz = 'Europe/Kyiv';
const now = DateTime.fromISO('2026-12-24T15:00', { zone: tz }).toMillis();
const f = (ms) => (ms === null ? null : DateTime.fromMillis(ms, { zone: tz }).toFormat('dd.MM.yyyy HH:mm'));

const cases = {
  'сегодня вечером': '24.12.2026 19:00', 'завтра': '25.12.2026 23:59', 'послезавтра': '26.12.2026 23:59',
  'пт': '25.12.2026 23:59', 'в пятницу': '25.12.2026 23:59', 'до пт': '25.12.2026 23:59', 'к пятнице': '25.12.2026 23:59',
  'след пт': '01.01.2027 23:59', 'некст пт': '01.01.2027 23:59', 'на след неделе в пт': '01.01.2027 23:59',
  '29.09': '29.09.2027 23:59', '29/09': '29.09.2027 23:59', '29 сентября': '29.09.2027 23:59', '29.09.27': '29.09.2027 23:59',
  'до 11:00': '25.12.2026 11:00', 'в 11': '25.12.2026 11:00', 'в 5': '24.12.2026 17:00',
  'утром': '25.12.2026 09:00', 'вечером': '24.12.2026 19:00',
  'через полчаса': '24.12.2026 15:30', 'через 2 ч': '24.12.2026 17:00', 'через 3 дня': '27.12.2026 23:59',
  'на выходных': '26.12.2026 23:59', 'до конца недели': '27.12.2026 23:59', 'до конца месяца': '31.12.2026 23:59',
  'каждый пн в 9': '28.12.2026 09:00', 'каждый день': '24.12.2026 23:59',
  'до пятницы в 18:00': '25.12.2026 18:00', 'завтра в 18': '25.12.2026 18:00',
};
for (const [phrase, want] of Object.entries(cases)) {
  test(phrase, () => {
    const r = parse(`сделать дз ${phrase}`, now, tz);
    assert.equal(f(r.dueAt), want);
    assert.equal(r.title, 'сделать дз');
  });
}

test('приоритет, кавычки, середина строки, ошибки', () => {
  assert.equal(parse('10 сделать дз', now, tz).priority, 10);
  assert.equal(parse('отчет !8 след пт', now, tz).priority, 8);
  assert.deepEqual([parse('"10 яиц купить"', now, tz).title, parse('"10 яиц купить"', now, tz).priority], ['10 яиц купить', null]);
  const r = parse('позвонить про встречу 29.09 до пт', now, tz);
  assert.equal(f(r.dueAt), '25.12.2026 23:59');
  assert.equal(parse('сдать до пт отчет', now, tz).title, 'сдать отчет');
  assert.equal(parse('обсудить завтра план', now, tz).dueAt, null);
  assert.equal(parse('x 31.02', now, tz).error, 'date');
  assert.equal(parse('x сегодня в 9', now, tz).past, true);
});

test('летнее время: локальный час сохраняется', () => {
  const t = DateTime.fromISO('2027-03-27T15:00', { zone: tz }).toMillis();
  assert.equal(f(parse('x завтра в 9', t, tz).dueAt), '28.03.2027 09:00');
});

test('напоминания', () => {
  const due = parse('x пт в 18:00', now, tz).dueAt;
  assert.equal(f(parseReminder('2ч', due, now, tz).fireAt), '25.12.2026 16:00');
  assert.equal(f(parseReminder('за день в 18:00', due, now, tz).fireAt), '24.12.2026 18:00');
  assert.equal(f(parseReminder('в пт в 9', due, now, tz).fireAt), '25.12.2026 09:00');
  assert.equal(f(parseReminder('через 30 мин', null, now, tz).fireAt), '24.12.2026 15:30');
});
