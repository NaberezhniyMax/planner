import { loadConfig } from './config.js';
import { openDb } from './db/db.js';
import { createStore } from './core/tasks.js';
import { createBot } from './bot/bot.js';
import { createAi } from './ai/ai.js';
import { backup } from './jobs/backup.js';
import { createServer } from './api/server.js';
import { createScheduler } from './jobs/scheduler.js';

const cfg = loadConfig();
const db = openDb(cfg.dbPath, cfg.dbKey);
const store = createStore(db, cfg.masterKey);
const ai = createAi(process.env);
const { bot, chat } = createBot({ token: cfg.token, store, allowed: cfg.allowed, webappUrl: cfg.webappUrl, ai });
await bot.init(); // имя бота нужно для ссылки входа
const server = createServer({ store, chat, token: cfg.token, allowed: cfg.allowed, webappUrl: cfg.webappUrl, ai, botName: () => bot.botInfo.username });
const scheduler = createScheduler(store, chat, ai);

await bot.api.setMyCommands([
  { command: 'tasks', description: 'Список вниз' }, { command: 'today', description: 'Сегодня' },
  { command: 'ai', description: 'Функции ИИ' }, { command: 'next', description: 'Самое важное сейчас' }, { command: 'stats', description: 'Итоги недели' },
  { command: 'week', description: 'Неделя' }, { command: 'menu', description: 'Меню' },
  { command: 'undo', description: 'Отменить действие' }, { command: 'help', description: 'Помощь' }, { command: 'archive', description: 'Архив' }, { command: 'app', description: 'Приложение' }, { command: 'login', description: 'Код для входа' }, { command: 'logout', description: 'Выйти из приложения' },
]);
scheduler.start();
const save = () => { try { backup(db, cfg.masterKey, process.env.BACKUP_DIR || './backups'); } catch (e) { console.error('backup:', e.message); } };
save();
setInterval(save, 86400000).unref();
await server.listen({ port: cfg.port, host: '127.0.0.1' });
if (cfg.webappUrl) await bot.api.setChatMenuButton({ menu_button: { type: 'web_app', text: 'Задачи', web_app: { url: cfg.webappUrl } } });

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.once(sig, async () => {
    scheduler.stop();
    await server.close();
    await bot.stop();
    await chat.idle();
    db.close();
    process.exit(0);
  });
}
await bot.start({ onStart: (me) => console.log(`Запущен @${me.username}`) });
