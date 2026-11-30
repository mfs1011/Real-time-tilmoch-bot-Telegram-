// handlers/guest_message.js — guest mode (Bot API 10.0): the bot is mentioned
// in a chat it isn't a member of. Reply to someone's message with
// "@bot" (optionally "@bot qisqa javob ber") and the bot answers that message
// once, in that chat, via answerGuestQuery.
// Only the owner and allow-listed users can summon it (public mode doesn't
// count here) — anyone else is ignored without a reply.
// Every call leaves a short trace in settings `dbg:guest` (last 5) — the
// platform has no log viewer, and guest mode can only be exercised from a real chat.
import { api } from 'sdk';
import { getOwnerId, getSetting, setSetting } from '../lib/settings.js';
import { getUser } from '../lib/access.js';
import { askFree, TG_LIMIT, pickAnswerFile, answerFile } from '../lib/ask.js';
import { RICH_LIMIT } from '../lib/stream.js';

// The platform kills an invocation at 30 s: ChatGPT gets 15 s, Gemini answers if it's late.
const GUEST_TIMEOUT_MS = 15_000;
const fit = (s) => (s.length > TG_LIMIT ? `${s.slice(0, TG_LIMIT - 1)}…` : s);

async function mayUse(userId) {
  if (userId === (await getOwnerId())) return true;
  return (await getUser(userId))?.status === 'allowed';
}

// Text of a message for the question: text, or caption of media.
const textOf = (m) => (m?.text ?? m?.caption ?? '').trim();

async function trace(entry) {
  let list = [];
  try { list = JSON.parse((await getSetting('dbg:guest')) || '[]'); } catch { /* reset */ }
  list.unshift({ at: new Date().toISOString(), ...entry });
  await setSetting('dbg:guest', JSON.stringify(list.slice(0, 5)));
}

export default async function (message, ctx) {
  const t0 = Date.now();
  const steps = [];
  const step = (s) => steps.push(`${Date.now() - t0}ms ${s}`);
  const info = {
    keys: Object.keys(message).join(','),
    from: message.from?.id ?? null,
    hasQueryId: Boolean(message.guest_query_id),
    chatType: message.chat?.type ?? null,
    text: textOf(message).slice(0, 80),
    replied: textOf(message.reply_to_message).slice(0, 80),
    replyKeys: message.reply_to_message ? Object.keys(message.reply_to_message).join(',') : null,
    updateKeys: ctx?.update ? Object.keys(ctx.update).join(',') : null,
  };
  try {
    if (!message.guest_query_id || !message.from) return step('skip: no guest_query_id/from');
    if (!(await mayUse(message.from.id))) return step('skip: not allowed');

    // Problems go to the caller privately (bot chat), never into the other chat.
    const tellCaller = (text) => api.sendMessage({ chat_id: message.from.id, text: `👻 Guest mode: ${text}` }).catch(() => {});

    const me = await api.getMe();
    const mention = new RegExp(`@${me.username}\\b`, 'gi');
    const own = textOf(message).replace(mention, '').trim(); // what the owner added after @bot
    const replied = textOf(message.reply_to_message);
    const file = pickAnswerFile(message.reply_to_message);

    let r;
    if (file) {
      // A PDF/photo/voice… — read it with the caller's own Gemini key; its caption is extra context.
      const instruction = [own, replied && `Caption: ${replied}`].filter(Boolean).join('\n') || null;
      try {
        r = await answerFile(api, file, instruction, message.from.id);
        step(`file ${file.mime} answered by ${r.engine}`);
      } catch (e) {
        step(`file failed: ${String(e.message ?? e).slice(0, 160)}`);
        return tellCaller(`${file.label} — javob bera olmadim: ${e.message ?? e}`);
      }
    } else {
      let prompt;
      if (replied && own) prompt = `${own}\n\n"""\n${replied}\n"""`; // instruction + the replied message
      else if (replied) prompt = replied; // just answer the replied message
      else if (own) prompt = own; // "@bot savol" without a reply
      else {
        step('skip: nothing to answer');
        return tellCaller('javob beradigan matn topilmadi. Xabarga Reply qilib @bot yozing yoki @bot dan keyin savolni yozing.');
      }
      try {
        r = await askFree(prompt, { userId: message.from.id, timeoutMs: GUEST_TIMEOUT_MS });
        step(`answered by ${r.engine}`);
      } catch (e) {
        step(`ask failed: ${String(e.message ?? e).slice(0, 160)}`);
        return tellCaller(`javob bera olmadim: ${e.message ?? e}`);
      }
    }

    const answer = (content) => api.answerGuestQuery({
      guest_query_id: message.guest_query_id,
      result: { type: 'article', id: 'answer', title: 'Javob', input_message_content: content },
    });

    // Gemini (and file answers) reply in Markdown → rich message (Bot API 10.1,
    // allowed in guest results), up to 32768 chars.
    if (!r.html && r.text.length <= RICH_LIMIT) {
      try {
        await answer({ rich_message: { markdown: r.text } });
        return step('sent (rich markdown)');
      } catch (e) {
        step(`rich rejected: ${e.code ?? ''} ${String(e.description ?? e.message ?? e).slice(0, 120)}`);
      }
    }
    // ChatGPT gives Telegram HTML; plain text as the last resort.
    if (r.html && r.html.length <= TG_LIMIT) {
      try {
        await answer({ message_text: r.html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
        return step('sent (html)');
      } catch (e) {
        step(`html rejected: ${e.code ?? ''} ${String(e.description ?? e.message ?? e).slice(0, 120)}`);
      }
    }
    try {
      await answer({ message_text: fit(r.text), link_preview_options: { is_disabled: true } });
      step('sent (plain)');
    } catch (e) {
      step(`answerGuestQuery failed: ${e.code ?? ''} ${String(e.description ?? e.message ?? e).slice(0, 160)}`);
      await tellCaller(`javob tayyor edi, lekin Telegram qabul qilmadi (${e.description ?? e.message ?? e}). Javob:\n\n${fit(r.text).slice(0, 3500)}`);
    }
  } catch (e) {
    step(`crash: ${String(e.message ?? e).slice(0, 160)}`);
  } finally {
    await trace({ ...info, steps }).catch(() => {});
  }
}
