// ChatGPT through our bridge server: siwc-bridge (official Sign in with ChatGPT +
// Responses API, ~/Projects/experiment/siwc-bridge) or the older gpt-bridge
// (Playwright). Same /v1/chat API. No system prompt, so instructions and text
// go in one message.
// The runtime has no setTimeout: time limits are enforced by the server (timeout_ms).
import { fetch } from 'sdk';
import { getSetting } from './settings.js';

// Inline answers can't wait long; on timeout the caller falls back.
// The platform kills an invocation at 30 s; leave room for the Gemini fallback.
export const TRANSLATE_TIMEOUT_MS = 15_000;

export async function getChatGPTConfig() {
  const url = await getSetting('gpt_url');
  const token = await getSetting('gpt_token');
  return url && token ? { url, token } : null;
}

function request({ url, token }, body) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

function errorFor(status, error) {
  // siwc-bridge answers 429 with "ChatGPT limiti tugadi: …" when the plan limit is hit.
  if (status === 429 && /limit/i.test(error ?? '')) return Object.assign(new Error(error), { limit: true });
  if (status === 429) return new Error('ChatGPT band, birozdan keyin urinib ko‘ring.');
  if (status === 504) return new Error('ChatGPT javob bermadi (timeout).');
  return new Error(`ChatGPT ${status}: ${error ?? 'xato'}`);
}

const bodyFor = (prompt, { conversation, keep, timeoutMs }) => ({
  prompt,
  ...(conversation ? { conversation } : {}),
  ...(keep ? { keep: true } : {}),
  timeout_ms: timeoutMs,
});

// Returns { text, html, conversation }.
export async function chatGPT(cfg, prompt, { conversation = null, keep = false, timeoutMs = TRANSLATE_TIMEOUT_MS } = {}) {
  const res = await request(cfg, bodyFor(prompt, { conversation, keep, timeoutMs }));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw errorFor(res.status, data.error);
  const text = String(data.text ?? '').trim();
  if (!text) throw new Error('ChatGPT bo‘sh javob qaytardi.');
  return { text, html: data.html || null, conversation: data.conversation ?? null };
}

// Same, streamed: onEvent({ partial }) while ChatGPT writes, onEvent({ wait: true })
// every few seconds of silence. Returns { text, html, conversation }.
export async function chatGPTStream(cfg, prompt, { conversation = null, keep = false, timeoutMs = 20_000, onEvent } = {}) {
  const res = await request(cfg, { ...bodyFor(prompt, { conversation, keep, timeoutMs }), stream: true });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw errorFor(res.status, data.error);
  }
  const decoder = new TextDecoder();
  let buf = '';
  let final = null;
  const handle = async (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.done) final = msg;
    else if (msg.error) throw errorFor(msg.status ?? 502, msg.error);
    else if (onEvent) await onEvent(msg);
  };
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      await handle(line);
    }
  }
  await handle(buf + decoder.decode());
  const text = String(final?.text ?? '').trim();
  if (!text) throw new Error('ChatGPT bo‘sh javob qaytardi.');
  return { text, html: final.html || null, conversation: final.conversation ?? null };
}

export async function askChatGPT(cfg, system, userText) {
  return (await chatGPT(cfg, `${system}\n\n${userText}`)).text;
}

// ---- ChatGPT sign-in through siwc-bridge (owner only) ----
// The bridge serves POST /v1/auth/{start,finish,logout,status} next to /v1/chat.
export const LOOPBACK_CALLBACK = 'http://127.0.0.1:1455/auth/callback';

export async function gptAuth(cfg, action, body = {}) {
  const url = cfg.url.replace(/\/v1\/chat\/?$/, `/v1/auth/${action}`);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.token}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `bridge ${res.status}`);
  return data;
}

// ---- long answers written by the bridge (no 30 s Serverless limit) ----
async function bridgePost(cfg, path, body) {
  const res = await fetch(cfg.url.replace(/\/v1\/chat\/?$/, path), {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.token}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

// Hands a question to the bridge, which streams the answer into the chat itself.
// true → the bridge took it; false → answer here (bridge down, not signed in,
// ChatGPT limit hit recently, no BOT_TOKEN on the bridge).
// inlineMessageId: a guest answer (placeholder already sent) for the bridge to edit.
// business: { connectionId, replyTo, notifyChatId } — answer as the owner (Telegram Business).
export async function gptJob(cfg, { chatId, question, mode, inlineMessageId, business }) {
  try {
    const body = inlineMessageId ? { inline_message_id: inlineMessageId, question }
      : business ? { business_connection_id: business.connectionId, chat_id: chatId, reply_to: business.replyTo, notify_chat_id: business.notifyChatId, suffix: business.suffix || undefined, question }
      : { chat_id: chatId, question, mode };
    const r = await bridgePost(cfg, '/v1/jobs', body);
    if (r.status !== 202) console.warn('bridge job refused:', r.status, r.data?.error);
    return r.status === 202;
  } catch (e) {
    console.warn('bridge job failed:', e.message ?? e);
    return false;
  }
}

// Media answers on the bridge (Gemini Files API): the bot can't send big files
// out itself ("Max serialized size reached"). geminiKey is the owner's own key,
// sent to his own bridge per request and not stored there.
export async function fileJob(cfg, body) {
  try {
    const r = await bridgePost(cfg, '/v1/jobs/file', body);
    if (r.status !== 202) console.warn('bridge file job refused:', r.status, r.data?.error);
    return r.status === 202;
  } catch (e) {
    console.warn('bridge file job failed:', e.message ?? e);
    return false;
  }
}

export const gptJobStop = (cfg, chatId, draftId) => bridgePost(cfg, '/v1/jobs/stop', { chat_id: chatId, draft_id: draftId }).catch(() => null);
export const gptJobReset = (cfg, chatId) => bridgePost(cfg, '/v1/jobs/reset', { chat_id: chatId }).catch(() => null);
