// ИИ с запасными провайдерами (раздел 14). Модели задаются в .env, они часто меняются.
import { DateTime } from 'luxon';
import { z } from 'zod';

const BASE = { groq: 'https://api.groq.com/openai/v1', gemini: 'https://generativelanguage.googleapis.com/v1beta/openai', openrouter: 'https://openrouter.ai/api/v1' };
const Answer = z.object({ due: z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d$/) });

export function createAi(env, { fetch = globalThis.fetch, now = Date.now } = {}) {
  if (env.AI_ENABLED !== 'true') return null;
  const providers = (env.AI_PROVIDERS || 'groq,gemini,openrouter').split(',').map((s) => s.trim())
    .map((name) => ({ name, url: BASE[name], key: env[`${name.toUpperCase()}_API_KEY`], model: env[`${name.toUpperCase()}_MODEL`], fails: 0, off: 0 }))
    .filter((p) => p.url && p.key && p.model);
  const timeout = Number(env.AI_TIMEOUT_MS) || 5000;

  async function ask(p, path, body, json) {
    const res = await fetch(p.url + path, { method: 'POST', signal: AbortSignal.timeout(timeout),
      headers: { authorization: `Bearer ${p.key}`, ...(json && { 'content-type': 'application/json' }) }, body });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  return {
    // null: никто не ответил, остается обычный парсер
    async due(text, tz) {
      const nowText = DateTime.fromMillis(now(), { zone: tz }).setLocale('ru').toFormat('yyyy-MM-dd HH:mm, cccc');
      for (const p of providers.filter((x) => x.off <= now())) {
        try {
          const data = await ask(p, '/chat/completions', JSON.stringify({ model: p.model, messages: [
            { role: 'system', content: `Сейчас ${nowText}. Найди срок задачи. Ответь только JSON {"due":"YYYY-MM-DD HH:MM"}.` },
            { role: 'user', content: text }] }), true);
          const { due } = Answer.parse(JSON.parse(data.choices[0].message.content.replace(/```(json)?/g, '')));
          p.fails = 0;
          const d = DateTime.fromFormat(due, 'yyyy-MM-dd HH:mm', { zone: tz });
          return d.isValid && d.toMillis() > now() ? d.toMillis() : null;
        } catch (e) {
          console.error(`ai ${p.name}:`, e.name);
          if (++p.fails >= 3) Object.assign(p, { fails: 0, off: now() + 300000 });
        }
      }
      return null;
    },
    async transcribe(audio) {
      const groq = providers.find((p) => p.name === 'groq');
      if (!groq) return null;
      const form = new FormData();
      form.set('model', env.WHISPER_MODEL || 'whisper-large-v3-turbo');
      form.set('file', new Blob([audio], { type: 'audio/ogg' }), 'voice.ogg');
      return (await ask(groq, '/audio/transcriptions', form)).text?.trim() || null;
    },
  };
}
