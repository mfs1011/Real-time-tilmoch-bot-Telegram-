// Live answers in the private chat via sendMessageDraft (Bot API 9.3+): empty
// text shows Telegram's animated "Thinking…" dots, then the text as ChatGPT
// writes it (the client keeps animated dots at the end until the final message),
// plus a stop button (can_stop, 10.3). Plain drafts on purpose: rich drafts
// (sendRichMessageDraft + <tg-thinking>) lose those dot animations.
// No setTimeout in the runtime: drafts are throttled by Date.now() and refreshed
// on the server's {"wait": true} heartbeats (a draft lives ~30 s).
import { api } from 'sdk';
import { splitMessage, TG_LIMIT } from './ask.js';
import { getSetting, setSetting } from './settings.js';

const DRAFT_INTERVAL_MS = 1_000;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Thrown from onEvent when the user pressed the stop button; carries what was shown.
export class GenerationStopped extends Error {
  constructor(partial) {
    super('stopped');
    this.name = 'GenerationStopped';
    this.partial = partial;
  }
}

// Set by handlers/stopped_message_generation.js.
export const stopKey = (chatId, draftId) => `genstop:${chatId}:${draftId}`;

let lastDraftId = 0;

export function createDraft(chat_id) {
  // Unique per answer; Telegram animates updates of the same draft_id.
  const draft_id = Math.max(Date.now() % 2_000_000_000, lastDraftId + 1);
  lastDraftId = draft_id;
  let shown = '';
  let lastAt = 0;
  const send = (text) => api.sendMessageDraft({ chat_id, draft_id, text, can_stop: true }).catch(() => {});

  return {
    draft_id,
    get partial() { return shown; },
    // Empty text → Telegram's animated "Thinking…".
    start: () => send(''),
    // Streaming callback for askFree/askInChat.
    async onEvent(msg) {
      const now = Date.now();
      if (msg.partial == null && !msg.wait) return;
      if (msg.partial != null && now - lastAt < DRAFT_INTERVAL_MS) return;
      if (await getSetting(stopKey(chat_id, draft_id))) {
        await setSetting(stopKey(chat_id, draft_id), '');
        throw new GenerationStopped(shown);
      }
      if (msg.partial != null) {
        shown = msg.partial.length > TG_LIMIT ? `…${msg.partial.slice(-(TG_LIMIT - 1))}` : msg.partial;
      }
      lastAt = now;
      await send(shown);
    },
  };
}

// Final answer: Telegram HTML when the server gave it and it fits, plain text otherwise.
// Rich messages (Bot API 10.1) take Markdown directly — Gemini answers in
// Markdown — and allow up to 32768 characters.
export const RICH_LIMIT = 32_768;

export async function sendRich(chat_id, r) {
  // Only mention ChatGPT when it was actually tried and failed (others never use it).
  const fallback = !r.chatgptFailed ? ''
    : r.chatgptLimit ? `${r.engine} — ChatGPT limiti tugagan (/gptlimits)` : `${r.engine} (ChatGPT ishlamadi)`;
  if (r.html) {
    const html = fallback ? `${r.html}\n\n<i>— ${esc(fallback)}</i>` : r.html;
    if (html.length <= TG_LIMIT) {
      try {
        return await api.sendMessage({
          chat_id,
          text: html,
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
        });
      } catch (e) {
        console.error('HTML rejected, sending plain text:', e.description ?? e.message ?? e);
      }
    }
  }
  const plain = fallback ? `${r.text}\n\n— ${fallback}` : r.text;
  if (!r.html && plain.length <= RICH_LIMIT) {
    try {
      return await api.sendRichMessage({ chat_id, rich_message: { markdown: fallback ? `${r.text}\n\n_— ${fallback}_` : r.text } });
    } catch (e) {
      console.error('rich markdown rejected, sending plain text:', e.description ?? e.message ?? e);
    }
  }
  let last;
  for (const part of splitMessage(plain)) {
    last = await api.sendMessage({ chat_id, text: part, link_preview_options: { is_disabled: true } });
  }
  return last;
}
