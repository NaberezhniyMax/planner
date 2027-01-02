// Вход в приложение вне Telegram: код подтверждается в боте, в базе лежат только хеши.
import { createHash, randomBytes } from 'node:crypto';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const TTL = 5 * 60000;
const SESSION = 90 * 86400000;

export function createAuth(store) {
  const q = (sql) => store.db.prepare(sql);
  return {
    // код получает только сам пользователь в своем чате, в базе лежит хеш
    issue(uid) {
      q('DELETE FROM logins WHERE expires_at<=? OR user_id=?').run(store.now(), uid);
      const code = randomBytes(4).toString('hex').toUpperCase();
      q('INSERT INTO logins VALUES(?,?,?,?)').run(sha(code), randomBytes(16).toString('hex'), uid, store.now() + TTL);
      return code;
    },
    // код одноразовый
    login(code) {
      const row = q('SELECT user_id FROM logins WHERE code=? AND expires_at>?').get(sha(code), store.now());
      if (!row) return null;
      q('DELETE FROM logins WHERE code=?').run(sha(code));
      const token = randomBytes(32).toString('base64url');
      q('INSERT INTO sessions VALUES(?,?,?)').run(sha(token), row.user_id, store.now() + SESSION);
      return token;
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
