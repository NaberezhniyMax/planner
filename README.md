# Telegram-планировщик (0.5.0, этапы 1-3 из 6)

```
npm install
cp .env.example .env    # заполнить BOT_TOKEN и MASTER_KEY
npm test
npm start
```

Нужен Node.js 22 или новее. MASTER_KEY храните отдельно от базы: без него задачи не восстановить.

В чате: `+ 10 сделать дз до пятницы`, `/help`, `/menu`.

## Mini App
Сервер слушает 127.0.0.1:PORT, снаружи нужен nginx с HTTPS; адрес - в WEBAPP_URL.

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
