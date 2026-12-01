// handlers/inline_query.js — `@bot en salom` typed in any chat.
// - empty / partial code  → hint button with matching language codes, no request
// - `en matn`             → that language (+ "with original" variant)
// - `matn` (no code)      → favourite languages in ONE request; pick one to send
// - `say en matn`         → translated, voiced (TTS) and offered as a voice message
// Translations are computed here, so the picked message is final when sent.
// Debounced: only the query that survives DEBOUNCE_MS calls the LLM.
import { api } from 'sdk';
import { accessOf } from '../lib/access.js';
import { parseQuery, execute, matchCodes } from '../lib/commands.js';
import { translateMany } from '../lib/translate.js';
import { getFavLangs } from '../lib/settings.js';
import { langFor, PERSONAS, findPersona, matchPersonas } from '../lib/dialects.js';
import { VOICE_WORDS } from '../lib/commands.js';
import { voiceFileId, speechOpts, modelTag } from '../lib/voice.js';
import { findEngine, ENGINES, ttsUsage, CHAIN, modelLabel } from '../lib/tts.js';
import { getProvider, isOwnerId } from '../lib/llm.js';
import { LANGS, getLang } from '../lib/langs.js';
import { looksLikeKey } from '../lib/llm.js';
import { settle, DEBOUNCE_MS } from '../lib/debounce.js';
import { askFree, ASK_WORDS, TG_LIMIT } from '../lib/ask.js';
import { RICH_LIMIT } from '../lib/stream.js';

const preview = (s, n = 120) => (s.length > n ? `${s.slice(0, n)}…` : s);
const clip = (s, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const article = (id, title, text) => ({
  type: 'article',
  id,
  title,
  description: preview(text),
  input_message_content: { message_text: text },
});

export default async function (query) {
  const answer = (results, extra = {}) => api.answerInlineQuery({
    inline_query_id: query.id,
    results,
    is_personal: true,
    cache_time: 300,
    ...extra,
  });
  const hint = (text, start = 'help') => answer([], { button: { text: clip(text), start_parameter: start } });

  if (!(await accessOf(query.from.id))) {
    // Deep link → private chat → /start access → owner gets a request with buttons.
    return answer([], { cache_time: 0, button: { text: '🔒 Ruxsat so‘rash', start_parameter: 'access' } });
  }

  const q = query.query.trim();
  if (!q) return hint(`Til kodi + matn: ${Object.keys(LANGS).slice(0, 8).join(' ')} …`);
  if (looksLikeKey(q)) return answer([], { cache_time: 0 });

  // `ask <savol>` → free-form answer from ChatGPT (falls back to the API key).
  const askMatch = q.match(/^(\S+)(?:\s+([\s\S]+))?$/);
  if (askMatch && ASK_WORDS.includes(askMatch[1].toLowerCase())) {
    const question = askMatch[2]?.trim();
    if (!question) return hint('🤖 ChatGPT — savolingizni yozing');
    // Wait longer than for translations: each request is a slow browser chat.
    if (!(await settle(query.from.id, query.id, 1500))) return;
    try {
      const r = await askFree(question, { userId: query.from.id, timeoutMs: 15_000 }); // 30 s platform limit
      const by = r.engine === 'ChatGPT' ? '🤖 ChatGPT' : `🤖 ${r.engine}`;
      const fit = (s) => (s.length > TG_LIMIT ? `${s.slice(0, TG_LIMIT - 1)}…` : s);
      const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      // ChatGPT gives Telegram HTML; other engines (Gemini) answer in Markdown,
      // sent as a rich message (Bot API 10.1). Plain text if Telegram refuses.
      const rich = (id, title, html, md) => {
        if (html && html.length <= TG_LIMIT) {
          return { ...article(id, title, md), input_message_content: { message_text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } } };
        }
        if (!html && md.length <= RICH_LIMIT) {
          return { ...article(id, title, md), input_message_content: { rich_message: { markdown: md } } };
        }
        return article(id, title, fit(md));
      };
      const plainOnly = [article('ask', by, fit(r.text)), article('ask_q', `${by} + savol`, fit(`❓ ${question}\n\n${r.text}`))];
      return answer([
        rich('ask', by, r.html, r.text),
        rich('ask_q', `${by} + savol`, r.html && `❓ <b>${esc(question)}</b>\n\n${r.html}`, `❓ **${question}**\n\n${r.text}`),
      ], { cache_time: 60 }).catch((e) => {
        console.error('rich inline answer rejected, sending plain:', e.description ?? e.message ?? e);
        return answer(plainOnly, { cache_time: 60 });
      });
    } catch (e) {
      console.error(e);
      return answer([], { cache_time: 0, button: { text: `⚠️ ${clip(String(e.message ?? e))}`, start_parameter: 'help' } });
    }
  }

  // Voice queries before there is text to speak → hints, never a TTS request.
  //   "say"            → all characters (button opens the /persona menu)
  //   "say q"          → characters starting with "q"
  //   "say qaroqchi"   → chosen; "say qaroqchi en" → language chosen too
  let words = q.split(/\s+/);
  // "say model" → which voice engines are left today (per the user's own key).
  if (VOICE_WORDS.includes(words[0].toLowerCase()) && /^(model|modellar|engine)$/i.test(words[1] ?? '') && words.length === 2) {
    const p = await getProvider(query.from.id);
    const key = p?.provider === 'gemini' ? p.key : null;
    const owner = await isOwnerId(query.from.id);
    const rows = await ttsUsage(key, owner);
    const alias = Object.fromEntries(Object.entries(ENGINES).filter(([a]) => a !== 'bepul').map(([a, m]) => [m, a]));
    const DAILY = 10; // free-tier TTS quota per model (approx.)
    const parts = rows.map((r) => {
      const a = alias[r.model] ?? r.model;
      if (r.model === 'google-translate' || r.model === 'gapir') return `${a} ∞`;
      return r.downUntil > Date.now() ? `${a} ⛔` : `${a} ${Math.max(0, DAILY - r.used)}`;
    });
    // Not clipped: the whole list matters more than the 60-char hint rule.
    return answer([], { cache_time: 0, button: { text: `🎛 ${parts.join(' · ')}`, start_parameter: 'persona' } });
  }
  // "say pro …" — an engine picked by hand; the hints below ignore it.
  const pickedEngine = VOICE_WORDS.includes(words[0].toLowerCase()) && findEngine(words[1]);
  if (pickedEngine) {
    if (words.length === 2) return hint(`🎛 ${pickedEngine} (${modelLabel(ENGINES[pickedEngine])}) — til + matn`, 'persona');
    words = [words[0], ...words.slice(2)];
  }
  if (VOICE_WORDS.includes(words[0].toLowerCase()) && words.length <= 3) {
    const [, w1, w2] = words;
    const p = w1 && findPersona(w1);
    if (!w1) return hint(`🎭 Personajlar: ${PERSONAS.map((x) => x.label.toLowerCase()).join(', ')}`, 'persona');
    if (p && !w2) return hint(`${p.emoji} ${p.label} — endi til + matn (en salom)`, 'persona');
    if (p && words.length === 3 && getLang(w2)) {
      return hint(`${p.emoji} ${p.label} · ${getLang(w2).flag} ${getLang(w2).name} — matn yozing`, 'persona');
    }
    if (p && words.length === 3 && w2.length <= 2 && matchCodes(w2).length) {
      return hint(`${p.emoji} ${p.label} · ${matchCodes(w2).join(' · ')} — til kodi`, 'persona');
    }
    if (!p && words.length === 2 && !getLang(w1)) {
      const m = matchPersonas(w1);
      if (m.length) return hint(`🎭 ${m.map((x) => `${x.emoji} ${x.label.toLowerCase()}`).join(' · ')}`, 'persona');
    }
    if (!p && getLang(w1) && words.length === 2) {
      return hint(`🔊 ${getLang(w1).flag} ${getLang(w1).name} — matn yozing`, 'persona');
    }
  }

  // Only a (partial) code typed so far → show what it can become.
  if (!/\s/.test(q)) {
    const exact = getLang(q);
    if (exact) return hint(`${exact.flag} ${exact.name} — endi matn yozing`);
    const matches = matchCodes(q);
    if (matches.length) return hint(`${matches.join(' · ')} — kod + matn`);
  }

  const parsed = await parseQuery(q, query.from.id);
  if (!parsed.text) return answer([]);

  // A newer keystroke arrived — drop this query without spending a request.
  // Voice waits longer: TTS has a small daily quota, don't voice half-typed words.
  if (!(await settle(query.from.id, query.id, parsed.kind === 'voice' ? 1200 : DEBOUNCE_MS))) return;

  try {
    if (!parsed.explicit) {
      const langs = await Promise.all((await getFavLangs(query.from.id))
        .filter((c) => getLang(c))
        .map((c) => langFor(c, query.from.id)));
      const out = await translateMany(parsed.text, langs, query.from.id);
      return answer(langs.map(({ code, name }) => article(`fav_${code}`, `${getLang(code).flag} ${name}`, out[code])));
    }

    const { title, text, accent } = await execute(parsed);

    if (parsed.kind === 'voice') {
      // Upload to the user's own chat with the bot to get a file_id (needs /start there).
      const opts = { ...(await speechOpts(query.from.id, accent, parsed.persona, parsed.code)), engine: parsed.engine };
      const v = await voiceFileId(query.from.id, text, opts)
        .catch((e) => {
          if (/chat not found|blocked|forbidden/i.test(String(e.description ?? e.message))) {
            throw new Error('Avval botning o‘ziga /start yozing — ovoz u yerda tayyorlanadi.');
          }
          throw e;
        });
      return answer([
        { type: 'voice', id: 'voice', voice_file_id: v.fileId, title: `${title} · ${modelTag(v.model, v.cached)} — ${clip(text, 30)}` },
        article('voice_text', `${title.replace('🔊 ', '')} (matn)`, text),
      ]);
    }

    return answer([
      article('result', title, text),
      article('with_original', `${title} + asl matn`, `${text}\n\n— ${parsed.text}`),
    ]);
  } catch (e) {
    console.error(e);
    return answer([], {
      cache_time: 0,
      button: { text: `⚠️ ${clip(String(e.message ?? e))}`, start_parameter: 'help' },
    });
  }
}
