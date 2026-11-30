// Live answers in the private chat: Telegram's sendMessageDraft (Bot API 9.3+)
// shows "Thinking…" and then the text as ChatGPT writes it; the final answer is
// sent as a formatted (HTML) message.
// No setTimeout in the runtime: drafts are throttled by Date.now() and refreshed
// on the server's {"wait": true} heartbeats (a draft lives ~30 s).
import { api } from 'sdk';
import { splitMessage, TG_LIMIT } from './ask.js';

const DRAFT_INTERVAL_MS = 1_000;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

let lastDraftId = 0;

export function createDraft(chat_id) {
  // Unique per answer; Telegram animates updates of the same draft_id.
  const draft_id = Math.max(Date.now() % 2_000_000_000, lastDraftId + 1);
  lastDraftId = draft_id;
  let shown = '';
  let lastAt = 0;

  const send = (text) => api.sendMessageDraft({ chat_id, draft_id, text }).catch(() => {});

  return {
    // Empty text → Telegram shows its animated "Thinking…"
    start: () => send(''),
    // Streaming callback for askFree/askInChat.
    async onEvent(msg) {
      const now = Date.now();
      if (msg.partial != null) {
        if (now - lastAt < DRAFT_INTERVAL_MS) return;
        shown = msg.partial.length > TG_LIMIT ? `…${msg.partial.slice(-(TG_LIMIT - 1))}` : msg.partial;
        lastAt = now;
        await send(shown);
      } else if (msg.wait) {
        lastAt = now;
        await send(shown);
      }
    },
  };
}

// Final answer: Telegram HTML when the server gave it and it fits, plain text otherwise.
export async function sendRich(chat_id, r) {
  const fallback = r.engine === 'ChatGPT' ? '' : `${r.engine} (ChatGPT ishlamadi)`;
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
  let last;
  for (const part of splitMessage(plain)) {
    last = await api.sendMessage({ chat_id, text: part, link_preview_options: { is_disabled: true } });
  }
  return last;
}
