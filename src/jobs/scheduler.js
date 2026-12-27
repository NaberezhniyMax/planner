// Периодические дела: напоминания, удаление временных сообщений, смена дня, сводка, лимит 48 часов.
import { DateTime } from 'luxon';
import { esc, cut, btn, dueTag } from '../core/render.js';
import { statsView } from '../bot/menu.js';

export function quietEnd(quiet, now) {
  if (!quiet) return null;
  const [from, to] = quiet.split('-').map(Number);
  const h = now.hour;
  const inside = from < to ? h >= from && h < to : h >= from || h < to;
  if (!inside) return null;
  const end = now.set({ hour: to, minute: 0, second: 0, millisecond: 0 });
  return end > now ? end : end.plus({ days: 1 });
}

export function createScheduler(store, chat, ai = null) {
  const q = (sql) => store.db.prepare(sql);

  async function reminders() {
    const due = q(`SELECT r.id, r.task_id, r.fire_at, t.user_id FROM reminders r JOIN tasks t ON t.id=r.task_id
      WHERE r.sent_at IS NULL AND r.fire_at<=? AND t.status='active'`).all(store.now());
    for (const r of due) {
      const u = store.user(r.user_id);
      const now = DateTime.fromMillis(store.now(), { zone: u.tz });
      const wait = quietEnd(u.settings.quiet, now);
      if (wait) { q('UPDATE reminders SET fire_at=? WHERE id=?').run(wait.toMillis(), r.id); continue; }
      const t = store.get(r.user_id, r.task_id);
      const late = store.now() - r.fire_at > 300000 ? ' (с опозданием)' : '';
      const sent = await chat.api.sendMessage(r.user_id, `Напоминание${late}: <b>${esc(cut(t.title, 500))}</b>${dueTag(t, now)}`, {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[btn('Выполнено', `s:${t.id}:done`, 'success'), btn('+10 мин', `s:${t.id}:10`), btn('+1 ч', `s:${t.id}:60`), btn('Завтра', `s:${t.id}:tom`)]] },
      }).then(() => true, (e) => { if (e.error_code !== 403) console.error('reminder:', e.message); return e.error_code === 403; });
      if (!sent) continue;
      q('UPDATE reminders SET sent_at=? WHERE id=?').run(store.now(), r.id);
      chat.bump(r.user_id);
    }
  }

  async function daily(uid) {
    const u = store.user(uid);
    const now = DateTime.fromMillis(store.now(), { zone: u.tz });
    const today = now.toISODate();
    const main = chat.mains(uid)[0];
    if (!main) return;
    const patch = {};
    let bump = store.now() - main.sent_at > 47 * 3600000;
    if (u.ui.day !== today) { patch.day = today; bump ||= !!u.ui.day; }
    if (u.settings.digest && u.ui.digest !== today && now.toFormat('HH:mm') >= u.settings.digest) {
      patch.digest = today;
      const end = now.endOf('day').toMillis();
      const tasks = store.active(uid).filter((t) => t.due_at && t.due_at <= end);
      const over = tasks.filter((t) => t.due_at < store.now()).length;
      await chat.temp(uid, `Доброе утро. На сегодня задач: ${tasks.length - over}, просрочено: ${over}.`, null, 12 * 3600, { disable_notification: false });
      bump = true;
    }
    const time = now.toFormat('HH:mm');
    const quiet = quietEnd(u.settings.quiet, now);
    if (!quiet && u.settings.review && u.ui.review !== today && time >= u.settings.review) {
      patch.review = today;
      const left = store.active(uid).filter((t) => t.due_at && t.due_at <= now.endOf('day').toMillis()).length;
      if (left) await chat.temp(uid, `Не выполнено задач: ${left}. Перенести на завтра?`, [[btn('Перенести', 'rv:move', 'success'), btn('Оставить', 'm:close')]], 3 * 3600, { disable_notification: false });
    }
    if (!quiet && u.settings.weekly && now.weekday === 7 && u.ui.weekly !== today && time >= '19:00') {
      patch.weekly = today;
      const stats = statsView(store, uid);
      // не ждем ИИ, чтобы не задерживать напоминания
      const send = (note) => chat.temp(uid, note ? `${stats}\n\n${esc(note)}` : stats, [[btn('Закрыть', 'm:close')]], 12 * 3600);
      if (ai && u.settings.ai) ai.review(stats).then(send).catch((e) => console.error('weekly:', e.message));
      else await send();
    }
    if (Object.keys(patch).length) store.setUser(uid, { ui: patch });
    if (bump) return chat.sync(uid, { bump: true });
    // снять устаревший выбор задачи и обновить разделы (срок мог пройти)
    if (u.ui.selected && u.ui.selected.until <= store.now()) store.setUser(uid, { ui: { selected: null } });
    await chat.sync(uid);
  }

  async function tick() {
    const step = (p) => p.catch((e) => console.error('scheduler:', e.message));
    await step(chat.sweep());
    await step(reminders());
    for (const uid of store.users()) await step(daily(uid));
    q('DELETE FROM processed_updates WHERE update_id < (SELECT MAX(update_id) FROM processed_updates) - 10000').run();
  }

  let timer;
  return {
    tick,
    start(ms = 2000) { const loop = async () => { await tick(); timer = setTimeout(loop, ms); }; loop(); },
    stop() { clearTimeout(timer); },
  };
}
