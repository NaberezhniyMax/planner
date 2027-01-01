// Вход в приложение вне Telegram: код подтверждается в боте, в базе лежат только хеши.
import { createHash, randomBytes } from 'node:crypto';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const TTL = 5 * 60000;
const SESSION = 90 * 86400000;

export function createAuth(store) {
  const q = (sql) => store.db.prepare(sql);
  const pending = (code) => !!q('SELECT 1 FROM logins WHERE code=? AND user_id IS NULL AND expires_at>?').get(code, store.now());
  return {
    pending,
    start() {
      q('DELETE FROM logins WHERE expires_at<=?').run(store.now());
      if (q('SELECT COUNT(*) c FROM logins').get().c >= 500) return null;
      const code = randomBytes(4).toString('hex').toUpperCase();
      const secret = randomBytes(32).toString('base64url');
      q('INSERT INTO logins VALUES(?,?,NULL,?)').run(code, sha(secret), store.now() + TTL);
      return { code, secret };
    },
    approve: (code, uid) => q('UPDATE logins SET user_id=? WHERE code=? AND user_id IS NULL AND expires_at>?').run(uid, code, store.now()).changes > 0,
    deny: (code) => q('DELETE FROM logins WHERE code=? AND user_id IS NULL').run(code).changes > 0,
    // токен выдается один раз
    poll(secret) {
      const row = q('SELECT * FROM logins WHERE secret_hash=? AND expires_at>?').get(sha(secret), store.now());
      if (!row) return { expired: true };
      if (!row.user_id) return {};
      const token = randomBytes(32).toString('base64url');
      q('DELETE FROM logins WHERE code=?').run(row.code);
      q('INSERT INTO sessions VALUES(?,?,?)').run(sha(token), row.user_id, store.now() + SESSION);
      return { token };
    },
    verify(token) {
      const row = q('SELECT user_id, expires_at FROM sessions WHERE token_hash=?').get(sha(token));
      if (!row || row.expires_at <= store.now()) return null;
      // продлеваем не чаще раза в сутки
      if (row.expires_at - store.now() < SESSION - 86400000) q('UPDATE sessions SET expires_at=? WHERE token_hash=?').run(store.now() + SESSION, sha(token));
      return row.user_id;
    },
    logout: (token) => q('DELETE FROM sessions WHERE token_hash=?').run(sha(token)),
    logoutAll: (uid) => q('DELETE FROM sessions WHERE user_id=?').run(uid),
  };
}
