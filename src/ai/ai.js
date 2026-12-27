// ИИ: только Gemini, до пяти ключей GEMINI_API_KEY1..5 по очереди.
import { DateTime } from 'luxon';
import { z } from 'zod';

const URL_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export function createAi(env, { fetch = globalThis.fetch, now = Date.now } = {}) {
  if (env.AI_ENABLED !== 'true') return null;
  const keys = [1, 2, 3, 4, 5].map((n) => ({ n, key: env[`GEMINI_API_KEY${n}`]?.trim(), off: 0 })).filter((k) => k.key);
  if (!keys.length) return null;
  const model = env.GEMINI_MODEL || 'gemini-flash-latest';
  const timeout = Number(env.AI_TIMEOUT_MS) || 8000;

  // null: ни один ключ не сработал
  async function ask(system, parts, parse) {
    for (const k of keys.filter((x) => x.off <= now())) {
      try {
        const res = await fetch(`${URL_BASE}/${model}:generateContent`, {
          method: 'POST', signal: AbortSignal.timeout(timeout),
          headers: { 'x-goog-api-key': k.key, 'content-type': 'application/json' },
          body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts }] }),
        });
        if (!res.ok) {
          if ([401, 403, 429].includes(res.status)) k.off = now() + 300000;
          throw new Error(`HTTP ${res.status}`);
        }
        const data = await res.json();
        return parse(data.candidates[0].content.parts.map((p) => p.text ?? '').join('').trim());
      } catch (e) {
        console.error(`ai key ${k.n}:`, e.message);
      }
    }
    return null;
  }
  const json = (schema) => (s) => schema.parse(JSON.parse(s.replace(/```(json)?/g, '')));
  const user = (text) => [{ text }];

  return {
    async due(text, tz) {
      const nowText = DateTime.fromMillis(now(), { zone: tz }).setLocale('ru').toFormat('yyyy-MM-dd HH:mm, cccc');
      const r = await ask(`Сейчас ${nowText}. Найди срок задачи. Ответь только JSON {"due":"YYYY-MM-DD HH:MM"}.`, user(text), json(z.object({ due: z.string() })));
      const d = r && DateTime.fromFormat(r.due, 'yyyy-MM-dd HH:mm', { zone: tz });
      return d?.isValid && d.toMillis() > now() ? d.toMillis() : null;
    },
    priority: (text) => ask('Оцени приоритет задачи от 1 до 10 (10 - самое важное). Ответь только JSON {"priority":N}.', user(text),
      json(z.object({ priority: z.number().int().min(1).max(10) }))).then((r) => r?.priority ?? null),
    split: (text) => ask('Разбей задачу на 3-7 коротких шагов на языке задачи. Ответь только JSON {"steps":["..."]}.', user(text),
      json(z.object({ steps: z.array(z.string().min(1).max(200)).min(1).max(10) }))).then((r) => r?.steps ?? null),
    review: (text) => ask('Дай короткий обзор недели по задачам и один совет. Не больше 4 предложений, по-русски, без разметки.', user(text), (s) => s.slice(0, 1000) || null),
    transcribe: (audio) => ask('Запиши речь из аудио дословно. Ответь только текстом.',
      [{ inlineData: { mimeType: 'audio/ogg', data: Buffer.from(audio).toString('base64') } }], (s) => s || null),
  };
}
