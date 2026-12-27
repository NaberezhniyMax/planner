import { DateTime } from 'luxon';
import { btn, rows } from '../core/render.js';

export const REM = [[10, '10 мин'], [30, '30 мин'], [60, '1 ч'], [180, '3 ч'], [1440, '1 день'], [2880, '2 дня'], [-1, 'Утром в день срока']];

export function actionKeyboard(store, uid, task, mode = 'main') {
  const b = (text, action, style) => btn(text, `t:${task.id}:${action}`, style);
  const back = b('Назад', 'back');
  const close = b('Назад', 'close');
  if (mode === 'move') {
    return [...rows([b('+1 ч', 'mv:1h'), b('+3 ч', 'mv:3h'), b('Вечером', 'mv:eve'), b('Завтра', 'mv:tom'),
      b('+2 дня', 'mv:2d'), b('След пн', 'mv:mon'), b('Своя дата', 'ask:due'), back], 4)];
  }
  if (mode === 'rem') {
    const set = store.reminders(task.id);
    const now = store.now();
    const { tz } = store.user(uid);
    let options;
    if (task.due_at) {
      // «утром»: 09:00 дня срока, если это еще впереди и раньше самого срока
      const morning = DateTime.fromMillis(task.due_at, { zone: tz }).set({ hour: 9, minute: 0, second: 0, millisecond: 0 }).toMillis();
      options = REM.filter(([off]) => (off === -1 ? morning > now && morning < task.due_at : task.due_at - off * 60000 > now)).map(([off, label]) => b(label, `r:${off}`, set.some((r) => r.offset_min === off) ? 'success' : undefined));
    } else options = [b('Через 1 ч', 'ra:1h'), b('Вечером', 'ra:eve'), b('Завтра утром', 'ra:tom')];
    return [...rows(options, 3), [b('Свое', 'ask:rem'), b('Готово', 'rok')]];
  }
  if (mode === 'steps') return [...stepsOf(task).map((s) => [b(`${s.done ? '☑' : '☐'} ${s.text}`.slice(0, 60), `st:${s.i}`)]), [back]];
  if (mode === 'ai') return [[btn('Приоритет', `a:prio:${task.id}`), btn('Разбить на шаги', `a:split:${task.id}`)], [btn('Уточнить срок', `a:due:${task.id}`), back]];
  if (mode === 'prio') return [...rows(Array.from({ length: 10 }, (_, i) => b(String(i + 1), `p:${i + 1}`, i + 1 === task.priority ? 'primary' : undefined)), 5), [back]];
  if (mode === 'edit') return [[b('Текст', 'ask:text'), b('Срок', 'ask:due'), b('Приоритет', 'prio')], [b('Заметка', 'ask:note'), b('Повтор', 'rep')], [...(task.due_at ? [b('В календарь', 'ics')] : []), back]];
  if (mode === 'rep') return [[b('Нет', 'rp:none'), b('День', 'rp:day'), b('Неделя', 'rp:week'), b('Месяц', 'rp:month')], [back]];
  return [[b('Выполнено', 'done', 'success')],
    [b('Перенести', 'move'), b('Напомнить', 'rem'), b('Приоритет', 'prio')],
    [b('Изменить', 'edit'), close, b('Удалить', 'del', 'danger')],
    [...(stepsOf(task).length ? [b('Шаги', 'steps')] : []), b('ИИ', 'ai')]];
}

// подзадачи хранятся строками «☐ шаг» в заметке, поэтому зашифрованы вместе с ней
export const stepsOf = (task) => (task.note || '').split('\n').flatMap((l, i) => (/^[☐☑] /.test(l) ? [{ i, done: l[0] === '☑', text: l.slice(2) }] : []));
