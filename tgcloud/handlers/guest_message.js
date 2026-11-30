// handlers/guest_message.js — guest mode (Bot API 10.0): the bot is mentioned
// in a chat it isn't a member of. Reply to someone's message with
// "@bot" (optionally "@bot qisqa javob ber") and the bot answers that message
// once, in that chat, via answerGuestQuery.
// Only the owner and allow-listed users can summon it (public mode doesn't
// count here) — anyone else is ignored without a reply.
import { api } from 'sdk';
import { getOwnerId } from '../lib/settings.js';
import { getUser } from '../lib/access.js';
import { askFree, TG_LIMIT } from '../lib/ask.js';

const GUEST_TIMEOUT_MS = 30_000;
const fit = (s) => (s.length > TG_LIMIT ? `${s.slice(0, TG_LIMIT - 1)}…` : s);

async function mayUse(userId) {
  if (userId === (await getOwnerId())) return true;
  return (await getUser(userId))?.status === 'allowed';
}

// Text of a message for the question: text, or caption of media.
const textOf = (m) => (m?.text ?? m?.caption ?? '').trim();

export default async function (message) {
  if (!message.guest_query_id || !message.from || !(await mayUse(message.from.id))) return;

  const me = await api.getMe();
  const mention = new RegExp(`@${me.username}\\b`, 'gi');
  const own = textOf(message).replace(mention, '').trim(); // what the owner added after @bot
  const replied = textOf(message.reply_to_message);

  let prompt;
  if (replied && own) prompt = `${own}\n\n"""\n${replied}\n"""`; // instruction + the replied message
  else if (replied) prompt = replied; // just answer the replied message
  else if (own) prompt = own; // "@bot savol" without a reply
  else return; // nothing to answer

  let r;
  try {
    r = await askFree(prompt, { userId: message.from.id, timeoutMs: GUEST_TIMEOUT_MS });
  } catch (e) {
    console.error('guest ask failed:', e.message ?? e);
    return;
  }

  const answer = (content) => api.answerGuestQuery({
    guest_query_id: message.guest_query_id,
    result: { type: 'article', id: 'answer', title: 'Javob', input_message_content: content },
  });

  // Formatted when the server gave HTML and it fits; plain text otherwise.
  if (r.html && r.html.length <= TG_LIMIT) {
    try {
      return await answer({ message_text: r.html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
    } catch (e) {
      console.error('guest HTML rejected, sending plain:', e.description ?? e.message ?? e);
    }
  }
  return answer({ message_text: fit(r.text), link_preview_options: { is_disabled: true } });
}
