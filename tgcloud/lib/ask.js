// Free-form questions: /ask, chat mode (/chat … /stop) and inline `ask …`.
// ChatGPT (gpt-bridge server) first; if it fails, the API-key provider answers.
import { chatGPT, chatGPTStream, getChatGPTConfig } from './chatgpt.js';
import { getKeyLLM, isOwnerId } from './llm.js';
import { getSetting, setSetting } from './settings.js';

export const ASK_WORDS = ['ask', 'gpt'];
export const TG_LIMIT = 4096;

const KEY_SYSTEM = 'You are a helpful assistant. Answer in the language of the question. Be concise unless asked for detail.';

// Chat memory kept by the bot: ChatGPT without login gives no conversation URL.
const HISTORY_TURNS = 6;
const HISTORY_ANSWER_CHARS = 1500;

// Returns { text, html, engine, conversation }.
// onEvent — streaming callback ({ partial } / { wait }); without it the answer comes at once.
// userId — ChatGPT (the owner's gpt-bridge) only for the owner; everyone else
// is answered with their own API key.
export async function askFree(question, { userId = null, conversation = null, keep = false, timeoutMs = 120_000, onEvent = null } = {}) {
  const cfg = (await isOwnerId(userId)) ? await getChatGPTConfig() : null;
  let failure = null;
  if (cfg) {
    try {
      const opts = { conversation, keep, timeoutMs };
      const r = onEvent
        ? await chatGPTStream(cfg, question, { ...opts, onEvent })
        : await chatGPT(cfg, question, opts);
      return { ...r, engine: 'ChatGPT' };
    } catch (e) {
      if (e?.name === 'GenerationStopped') throw e; // user pressed stop — no fallback
      failure = e;
      console.error('ChatGPT ask failed:', e.message ?? e);
    }
  }
  const base = await getKeyLLM(userId);
  if (!base) throw failure ?? new Error('Savol uchun o‘z Gemini kalitingiz kerak: /key <kalit> (aistudio.google.com, bepul).');
  return { text: (await base.ask(KEY_SYSTEM, question)).trim(), html: null, engine: base.name, conversation: null };
}

// Chat mode per user: `chat:<id>` = '1' while on, `chatconv:<id>` = ChatGPT
// conversation URL (only when logged in), `chathist:<id>` = recent turns otherwise.
export async function isChatMode(userId) {
  return (await getSetting(`chat:${userId}`)) === '1';
}

export async function setChatMode(userId, on) {
  await setSetting(`chat:${userId}`, on ? '1' : '');
  await setSetting(`chatconv:${userId}`, '');
  await setSetting(`chathist:${userId}`, '');
}

async function getHistory(userId) {
  try {
    return JSON.parse((await getSetting(`chathist:${userId}`)) || '[]');
  } catch {
    return [];
  }
}

function withHistory(history, question) {
  if (!history.length) return question;
  const lines = history.map((t) => `User: ${t.q}\nAssistant: ${t.a}`).join('\n\n');
  return `Previous conversation (context only, do not repeat it):\n\n${lines}\n\nNow answer the user's new message:\n${question}`;
}

export async function askInChat(userId, question, { onEvent } = {}) {
  const conversation = (await getSetting(`chatconv:${userId}`)) || null;
  const history = conversation ? [] : await getHistory(userId);
  const prompt = conversation ? question : withHistory(history, question);
  const r = await askFree(prompt, { userId, conversation, keep: !conversation, onEvent });

  if (r.conversation) {
    await setSetting(`chatconv:${userId}`, r.conversation);
  } else if (!conversation) {
    const a = r.text.length > HISTORY_ANSWER_CHARS ? `${r.text.slice(0, HISTORY_ANSWER_CHARS)}…` : r.text;
    const next = [...history, { q: question, a }].slice(-HISTORY_TURNS);
    await setSetting(`chathist:${userId}`, JSON.stringify(next));
  }
  return r;
}

// Telegram messages are limited to 4096 chars — split on line breaks where possible.
export function splitMessage(text, limit = TG_LIMIT) {
  const parts = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < limit / 2) cut = limit;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  if (rest) parts.push(rest);
  return parts;
}
