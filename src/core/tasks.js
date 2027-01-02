// Вся работа с данными. Обработчики бота и будущий REST API (этап 4) идут только через этот слой.
import { randomBytes } from 'node:crypto';
import { DateTime } from 'luxon';
import { encrypt, decrypt } from '../db/crypto.js';

export const DEFAULTS = {
  endOfDay: '23:59', priority: 5, reminders: [], quiet: null, digest: null,
  review: '21:00', weekly: true, sort: 'date', compact: true, deleteMsgs: true, ai: false, plain: true,
};
const DAY = 86400000;

export function createStore(db, masterKey, now = Date.now) {
  const q = (sql) => db.prepare(sql);

  function user(id) {
    let row = q('SELECT * FROM users WHERE id=?').get(id);
    if (!row) {
      q('INSERT INTO users(id, dek) VALUES(?,?)').run(id, encrypt(masterKey, randomBytes(32), `dek:${id}`));
      row = q('SELECT * FROM users WHERE id=?').get(id);
    }
    return { id, tz: row.tz, settings: { ...DEFAULTS, ...JSON.parse(row.settings) }, ui: JSON.parse(row.ui), dek: row.dek };
  }
  const dek = (uid) => decrypt(masterKey, user(uid).dek, `dek:${uid}`);
  const seal = (uid, id, field, text) => (text ? encrypt(dek(uid), Buffer.from(text), `${uid}:${id}:${field}`) : null);
  const open = (uid, id, field, blob) => (blob ? decrypt(dek(uid), blob, `${uid}:${id}:${field}`).toString() : '');
  const hydrate = (r) => r && { ...r, title: open(r.user_id, r.id, 'title', r.title), note: open(r.user_id, r.id, 'note', r.note) };

  const raw = (uid, id) => q('SELECT * FROM tasks WHERE id=? AND user_id=?').get(id, uid);
  const get = (uid, id) => hydrate(raw(uid, id));
  const active = (uid) => q("SELECT * FROM tasks WHERE user_id=? AND status='active'").all(uid).map(hydrate);
  const doneSince = (uid, ts) => q("SELECT * FROM tasks WHERE user_id=? AND status='done' AND done_at>=? ORDER BY done_at").all(uid, ts).map(hydrate);
  const reminders = (taskId) => q('SELECT * FROM reminders WHERE task_id=? AND sent_at IS NULL ORDER BY fire_at').all(taskId);

  const create = db.transaction((uid, p, sourceMsgId = null) => {
    const s = user(uid).settings;
    const t = now();
    const { lastInsertRowid } = q(`INSERT INTO tasks(user_id,title,priority,due_at,has_time,repeat,source_msg_id,created_at,updated_at)
      VALUES(?,x'00',?,?,?,?,?,?,?)`).run(uid, p.priority ?? s.priority, p.dueAt, +p.hasTime, p.repeat, sourceMsgId, t, t);
    const id = Number(lastInsertRowid);
    q('UPDATE tasks SET title=? WHERE id=?').run(seal(uid, id, 'title', p.title.slice(0, 1000)), id);
    if (p.dueAt) for (const off of s.reminders) if (p.dueAt - off * 60000 > t) addReminder(id, p.dueAt - off * 60000, off);
    return id;
  });

  // ---- напоминания ----
  function addReminder(taskId, fireAt, offset = null) {
    q('INSERT INTO reminders(task_id,fire_at,offset_min) VALUES(?,?,?)').run(taskId, fireAt, offset);
  }
  const morningOf = (due, tz) => DateTime.fromMillis(due, { zone: tz }).set({ hour: 9, minute: 0, second: 0, millisecond: 0 }).toMillis();
  // offset -1 означает «утром в день срока»
  const offsetFire = (due, off, tz) => (off === -1 ? morningOf(due, tz) : due - off * 60000);

  function toggleReminder(uid, taskId, off) {
    const task = raw(uid, taskId);
    if (!task?.due_at) return;
    const found = reminders(taskId).find((r) => r.offset_min === off);
    if (found) q('DELETE FROM reminders WHERE id=?').run(found.id);
    else {
      const at = offsetFire(task.due_at, off, user(uid).tz);
      if (at > now()) addReminder(taskId, at, off);
    }
  }
  function moveReminders(uid, taskId, due) {
    for (const r of reminders(taskId)) {
      if (r.offset_min === null) continue;
      const at = due ? offsetFire(due, r.offset_min, user(uid).tz) : 0;
      if (at > now()) q('UPDATE reminders SET fire_at=? WHERE id=?').run(at, r.id);
      else q('DELETE FROM reminders WHERE id=?').run(r.id);
    }
  }

  // ---- изменения с возможностью отмены ----
  function snapshot(uid, ids, created = false) {
    const items = ids.map((id) => {
      const r = raw(uid, id);
      return { id, created, title: r.title.toString('base64'), note: r.note?.toString('base64') ?? null,
        priority: r.priority, due_at: r.due_at, has_time: r.has_time, repeat: r.repeat, status: r.status, done_at: r.done_at,
        reminders: reminders(id).map((x) => [x.fire_at, x.offset_min]) };
    });
    const res = q('INSERT INTO undo(user_id,data,created_at) VALUES(?,?,?)').run(uid, JSON.stringify(items), now());
    q('DELETE FROM undo WHERE created_at<?').run(now() - 600000);
    return Number(res.lastInsertRowid);
  }

  const undo = db.transaction((uid, undoId = null) => {
    const row = undoId
      ? q('SELECT * FROM undo WHERE id=? AND user_id=?').get(undoId, uid)
      : q('SELECT * FROM undo WHERE user_id=? ORDER BY id DESC LIMIT 1').get(uid);
    if (!row || row.created_at < now() - 600000) return false;
    for (const s of JSON.parse(row.data)) {
      if (s.created) { q("UPDATE tasks SET status='deleted' WHERE id=?").run(s.id); continue; }
      q(`UPDATE tasks SET title=?,note=?,priority=?,due_at=?,has_time=?,repeat=?,status=?,done_at=?,version=version+1,updated_at=? WHERE id=? AND user_id=?`)
        .run(Buffer.from(s.title, 'base64'), s.note ? Buffer.from(s.note, 'base64') : null, s.priority, s.due_at, s.has_time, s.repeat, s.status, s.done_at, now(), s.id, uid);
      q('DELETE FROM reminders WHERE task_id=? AND sent_at IS NULL').run(s.id);
      for (const [at, off] of s.reminders) addReminder(s.id, at, off);
    }
    q('DELETE FROM undo WHERE id=?').run(row.id);
    return true;
  });

  function write(uid, id, patch) {
    const cur = raw(uid, id);
    const next = { ...cur, ...patch };
    if ('title' in patch) next.title = seal(uid, id, 'title', patch.title.slice(0, 1000));
    if ('note' in patch) next.note = seal(uid, id, 'note', patch.note.slice(0, 2000));
    q(`UPDATE tasks SET title=?,note=?,priority=?,due_at=?,has_time=?,repeat=?,status=?,done_at=?,version=version+1,updated_at=? WHERE id=?`)
      .run(next.title, next.note, next.priority, next.due_at, +next.has_time, next.repeat, next.status, next.done_at, now(), id);
    if ('due_at' in patch) moveReminders(uid, id, patch.due_at);
  }
  const isActive = (uid, id) => raw(uid, id)?.status === 'active';

  const update = db.transaction((uid, ids, patch) => {
    const list = ids.filter((id) => isActive(uid, id));
    if (!list.length) return null;
    const u = snapshot(uid, list);
    for (const id of list) write(uid, id, patch);
    return u;
  });

  const complete = db.transaction((uid, ids) => {
    const list = ids.filter((id) => isActive(uid, id));
    if (!list.length) return null;
    const u = snapshot(uid, list);
    const { tz } = user(uid);
    for (const id of list) {
      const r = raw(uid, id);
      if (r.repeat) {
        const [unit, n] = r.repeat.split(':');
        let due = DateTime.fromMillis(r.due_at ?? now(), { zone: tz });
        do due = due.plus({ [`${unit}s`]: +n }); while (due.toMillis() <= now());
        write(uid, id, { due_at: due.toMillis() });
      } else {
        write(uid, id, { status: 'done', done_at: now() });
        q('DELETE FROM reminders WHERE task_id=? AND sent_at IS NULL').run(id);
      }
    }
    return u;
  });

  return {
    db, now, user, get, active, rewrite: write, doneSince, create, update, complete, undo, snapshot,
    reminders, addReminder, toggleReminder,
    remove: (uid, ids) => update(uid, ids, { status: 'deleted' }),
    setUser(uid, { tz, settings, ui }) {
      const u = user(uid);
      q('UPDATE users SET tz=?, settings=?, ui=? WHERE id=?')
        .run(tz ?? u.tz, JSON.stringify({ ...u.settings, ...settings }), JSON.stringify({ ...u.ui, ...ui }), uid);
    },
    wipe(uid) {
      for (const t of ['bot_messages', 'render_map', 'undo', 'sessions', 'logins']) q(`DELETE FROM ${t} WHERE user_id=?`).run(uid);
      q('DELETE FROM users WHERE id=?').run(uid);
    },
    users: () => q('SELECT id FROM users').all().map((r) => r.id),
    bySource: (uid, msgId) => q("SELECT id FROM tasks WHERE user_id=? AND source_msg_id=? AND status='active' ORDER BY id").all(uid, msgId).map((r) => r.id),
    setMap(uid, ids) {
      db.transaction(() => {
        q('DELETE FROM render_map WHERE user_id=?').run(uid);
        ids.forEach((id, i) => q('INSERT INTO render_map VALUES(?,?,?)').run(uid, i + 1, id));
      })();
    },
    byNum: (uid, n) => q('SELECT task_id FROM render_map WHERE user_id=? AND num=?').get(uid, n)?.task_id,
    DAY,
  };
}
