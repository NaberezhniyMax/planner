export function loadConfig(env = process.env) {
  const need = (k) => { if (!env[k]) throw new Error(`Не задана переменная ${k}`); return env[k]; };
  const raw = need('MASTER_KEY');
  const masterKey = Buffer.from(raw, /^[0-9a-f]{64}$/i.test(raw) ? 'hex' : 'base64');
  if (masterKey.length !== 32) throw new Error('MASTER_KEY должен быть 32 байта (hex или base64)');
  return {
    token: need('BOT_TOKEN'),
    masterKey,
    dbPath: env.DB_PATH || './data/planner.db',
    dbKey: env.DB_KEY || '',
    webappUrl: env.WEBAPP_URL || '',
    port: Number(env.PORT) || 3000,
    allowed: (env.ALLOWED_USER_IDS || '').split(',').map((s) => Number(s.trim())).filter(Boolean),
  };
}
