// Отправка в Telegram: главное сообщение (одна или несколько частей), временные сообщения, очередь на пользователя.
import { createHash } from 'node:crypto';
import { DateTime } from 'luxon';
import { renderList, esc, cut } from '../core/render.js';
import { actionKeyboard } from './keyboards.js';

const SILENT = { parse_mode: 'HTML', disable_notification: true, link_preview_options: { is_disabled: true } };

export function createChat(api, store, { debounce = 2000 } = {}) {
  const q = (sql) => store.db.prepare(sql);
  const queues = new Map();
  const pending = new Map();

  const lock = (uid, fn) => {
    const run = (queues.get(uid) ?? Promise.resolve()).then(fn);
    queues.set(uid, run.catch(() => {}));
    return run;
  };
  const mains = (uid) => q("SELECT * FROM bot_messages WHERE user_id=? AND kind='main' ORDER BY part").all(uid);
  const forget = (uid, mid) => q('DELETE FROM bot_messages WHERE user_id=? AND message_id=?').run(uid, mid);
  const del = (uid, mid) => api.deleteMessage(uid, mid).then(() => true, () => false);

  function view(uid) {
    const u = store.user(uid);
    const now = DateTime.fromMillis(store.now(), { zone: u.tz });
    const list = renderList({ tasks: store.active(uid), done: store.doneSince(uid, now.startOf('day').toMillis()), now, settings: u.settings });
    store.setMap(uid, list.order);
    const sel = u.ui.selected && u.ui.selected.until > store.now() ? u.ui.selected : null;
    return list.parts.map((p) => {
      let { text, keyboard } = p;
      const item = sel && p.items.find((x) => x.id === sel.id);
      if (item) {
        const task = store.get(uid, sel.id);
        text += `\n\n<blockquote>Выбрано: <b>${item.num}. ${esc(cut(task.title, 100))}</b></blockquote>`;
        keyboard = actionKeyboard(store, uid, task, sel.mode);
      }
      const hash = createHash('sha1').update(text + JSON.stringify(keyboard)).digest('hex');
      return { text, hash, reply_markup: { inline_keyboard: keyboard } };
    });
  }

  async function resend(uid, parts, old) {
    const sent = [];
    for (const p of parts) {
      const m = await api.sendMessage(uid, p.text, { ...SILENT, reply_markup: p.reply_markup });
      sent.push({ mid: m.message_id, hash: p.hash });
    }
    q("DELETE FROM bot_messages WHERE user_id=? AND kind='main'").run(uid);
    sent.forEach((s, i) => q("INSERT INTO bot_messages(user_id,message_id,kind,part,hash,sent_at) VALUES(?,?,'main',?,?,?)")
      .run(uid, s.mid, i, s.hash, store.now()));
    await api.pinChatMessage(uid, sent[0].mid, { disable_notification: true }).catch(() => {});
    for (const o of old) {
      if (await del(uid, o.message_id)) continue;
      // старше 48 часов: удалить нельзя
      await api.unpinChatMessage(uid, o.message_id).catch(() => {});
      await api.editMessageText(uid, o.message_id, 'Список ниже').catch(() => {});
    }
  }

  function sync(uid, { bump = false } = {}) {
    return lock(uid, async () => {
      const parts = view(uid);
      const old = mains(uid);
      if (bump || old.length !== parts.length) return resend(uid, parts, old);
      for (let i = 0; i < parts.length; i++) {
        if (old[i].hash === parts[i].hash) continue;
        try {
          await api.editMessageText(uid, old[i].message_id, parts[i].text, { ...SILENT, reply_markup: parts[i].reply_markup });
        } catch (e) {
          if (!/not modified/i.test(e.description ?? e.message)) return resend(uid, parts, old);
        }
        q('UPDATE bot_messages SET hash=? WHERE user_id=? AND message_id=?').run(parts[i].hash, uid, old[i].message_id);
      }
    });
  }

  // Переотправка вниз с задержкой: серия сообщений дает одну переотправку.
  function bump(uid) {
    clearTimeout(pending.get(uid)?.timer);
    const prev = pending.get(uid);
    const entry = {};
    entry.done = new Promise((resolve) => {
      entry.resolve = () => { prev?.resolve(); resolve(); };
      entry.timer = setTimeout(() => {
        pending.delete(uid);
        sync(uid, { bump: true }).catch((e) => console.error('sync:', e.message)).finally(entry.resolve);
      }, debounce);
    });
    pending.set(uid, entry);
  }

  async function temp(uid, text, keyboard, ttl, extra = {}) {
    const m = await api.sendMessage(uid, text, { ...SILENT, ...extra, ...(keyboard && { reply_markup: { inline_keyboard: keyboard } }) });
    q("INSERT OR REPLACE INTO bot_messages(user_id,message_id,kind,sent_at,delete_at) VALUES(?,?,'temp',?,?)")
      .run(uid, m.message_id, store.now(), store.now() + ttl * 1000);
    return m.message_id;
  }
  const touch = (uid, mid, ttl) => q("UPDATE bot_messages SET delete_at=? WHERE user_id=? AND message_id=? AND kind='temp'").run(store.now() + ttl * 1000, uid, mid);
  async function drop(uid, mid) { forget(uid, mid); await del(uid, mid); }

  async function sweep() {
    for (const r of q('SELECT * FROM bot_messages WHERE delete_at<=?').all(store.now())) await drop(r.user_id, r.message_id);
  }

  return {
    api, sync, bump, temp, touch, drop, sweep, mains,
    isMain: (uid, mid) => mains(uid).some((m) => m.message_id === mid),
    idle: async () => { while (pending.size) await [...pending.values()][0].done; await Promise.all(queues.values()); },
  };
}
