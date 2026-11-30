// ChatGPT through our gpt-bridge server (Playwright + chatgpt.com), see
// ~/Projects/experiment/gpt-bridge. The web UI has no system prompt, so
// instructions and text go in one message.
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
