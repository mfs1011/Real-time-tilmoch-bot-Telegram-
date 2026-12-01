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
import { askFree, TG_LIMIT, pickAnswerFile, answerFile, fileToBridge } from '../lib/ask.js';
import { getChatGPTConfig, gptJob } from '../lib/chatgpt.js';
import { RICH_LIMIT } from '../lib/stream.js';
import { textOf, ownerPrompt } from '../lib/owner_prompt.js';
import { businessActive } from '../lib/business.js';

// The platform kills an invocation at 30 s: ChatGPT gets 15 s, Gemini answers if it's late.
const GUEST_TIMEOUT_MS = 10_000; // guest queries expire after ~15 s
const fit = (s) => (s.length > TG_LIMIT ? `${s.slice(0, TG_LIMIT - 1)}…` : s);

async function mayUse(userId) {
  if (userId === (await getOwnerId())) return true;
  return (await getUser(userId))?.status === 'allowed';
}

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
    richShape: message.reply_to_message?.rich_message ? JSON.stringify(message.reply_to_message.rich_message).slice(0, 300) : undefined,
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
    // Owner only: answers appear in chats under the owner's name, so they must
    // never contain anything that would embarrass them.
    const isOwnerCaller = message.from.id === (await getOwnerId());
    // With Telegram Business connected, the owner's private chats are answered
    // by handlers/business_message.js (as his own message) — not twice.
    if (isOwnerCaller && message.chat?.type === 'private' && await businessActive()) {
      return step('skip: Telegram Business answers private chats');
    }
    // Who wrote the replied message — the owner himself or someone else.
    const repliedByOwner = isOwnerCaller && message.reply_to_message?.from?.id === message.from.id;
    const POLITE = isOwnerCaller
      ? 'The user who mentioned you is your owner; the answer is posted under his name. '
        + 'Never be rude, mocking or disrespectful toward him. '
        + (repliedByOwner ? 'The message you are answering was written by him. ' : '')
        + 'Toward other people: if he asks you to put someone in their place (e.g. "adabini berib qo\'y") '
        + 'or the message is an insult against him, answer that person firmly and sharply — confident, witty, cutting words '
        + 'that defend him well. No slurs, threats, sexual content or attacks on nationality, religion or similar groups.'
      : '';
    const file = pickAnswerFile(message.reply_to_message);

    let r;
    if (file && isOwnerCaller && await getChatGPTConfig()) {
      // Owner's media: answer the guest query at once, the bridge edits it later
      // (Gemini Files API — no size limit here, no 15 s guest deadline).
      const prompt = ownerPrompt({ message, own, replied, repliedByOwner });
      let sent;
      try {
        sent = await api.answerGuestQuery({
          guest_query_id: message.guest_query_id,
          result: { type: 'article', id: 'answer', title: 'Javob', input_message_content: { message_text: `⏳ ${file.label}ni ko‘ryapman…` } },
        });
        step('file placeholder sent');
      } catch (e) {
        step(`file placeholder failed: ${e.code ?? ''} ${String(e.description ?? e.message ?? e).slice(0, 120)}`);
        return tellCaller(`javob bera olmadim: ${e.description ?? e.message ?? e}`);
      }
      const inlineId = sent?.inline_message_id;
      try {
        if (inlineId && await fileToBridge(file, prompt, { inline_message_id: inlineId, notify_chat_id: message.from.id })) {
          return step(`file ${file.mime} handed to bridge`);
        }
      } catch (e) {
        if (inlineId) await api.editMessageText({ inline_message_id: inlineId, text: `⚠️ ${e.message ?? e}` }).catch(() => {});
        return step(`file refused: ${String(e.message ?? e).slice(0, 120)}`);
      }
      if (inlineId) await api.editMessageText({ inline_message_id: inlineId, text: '⚠️ Faylni o‘qib bo‘lmadi (server javob bermadi).' }).catch(() => {});
      return step('file: bridge refused');
    }
    if (file) {
      // A PDF/photo/voice… — read it with the caller's own Gemini key; its caption is extra context.
      const instruction = [POLITE, own, replied && `Caption: ${replied}`].filter(Boolean).join('\n') || null;
      try {
        r = await answerFile(api, file, instruction, message.from.id);
        step(`file ${file.mime} answered by ${r.engine}`);
      } catch (e) {
        step(`file failed: ${String(e.message ?? e).slice(0, 160)}`);
        return tellCaller(`${file.label} — javob bera olmadim: ${e.message ?? e}`);
      }
    } else {
      // SIWC/ChatGPT has no system role, so the guidance goes into the prompt.
      const GUIDE = 'You answer in a Telegram chat on behalf of the user who mentioned you. '
        + 'Give a full, clear and helpful answer — explain properly, with examples or steps where they help; '
        + 'do not stop at one or two sentences. Reply in the language of the message (Uzbek stays Uzbek). '
        + POLITE;
      let prompt;
      if (isOwnerCaller && replied) prompt = ownerPrompt({ message, own, replied, repliedByOwner });
      else if (replied && own) prompt = `${GUIDE}\n\nInstruction from the user: ${own}\n\nMessage from the chat:\n"""\n${replied}\n"""`;
      else if (replied) prompt = `${GUIDE}\n\nAnswer this message from the chat:\n"""\n${replied}\n"""`;
      else if (own) prompt = `${GUIDE}\n\nQuestion: ${own}`;
      else {
        step('skip: nothing to answer');
        return tellCaller('javob beradigan matn topilmadi. Xabarga Reply qilib @bot yozing yoki @bot dan keyin savolni yozing.');
      }
      // Owner: a guest query expires after ~15 s (seen: "query is too old" at
      // 17.6 s), so answer at once with a placeholder and let the bridge (no time
      // limit) edit it with the full ChatGPT answer.
      if (isOwnerCaller) {
        const cfg = await getChatGPTConfig();
        if (cfg) {
          let sent;
          try {
            sent = await api.answerGuestQuery({
              guest_query_id: message.guest_query_id,
              result: { type: 'article', id: 'answer', title: 'Javob', input_message_content: { message_text: '⏳ ChatGPT yozmoqda…' } },
            });
            step('placeholder sent');
          } catch (e) {
            step(`placeholder failed: ${e.code ?? ''} ${String(e.description ?? e.message ?? e).slice(0, 120)}`);
            return tellCaller(`javob bera olmadim: ${e.description ?? e.message ?? e}`);
          }
          const inlineId = sent?.inline_message_id;
          if (inlineId && await gptJob(cfg, { inlineMessageId: inlineId, question: prompt })) return step('handed to bridge');
          step(`bridge refused (inline id ${inlineId ? 'yes' : 'no'}) — answering here`);
          try {
            r = await askFree(prompt, { userId: message.from.id, timeoutMs: 8_000 });
            const edit = (params) => api.editMessageText({ inline_message_id: inlineId, link_preview_options: { is_disabled: true }, ...params });
            if (r.html && r.html.length <= TG_LIMIT) await edit({ text: r.html, parse_mode: 'HTML' }).catch(() => edit({ text: fit(r.text) }));
            else await edit({ rich_message: { markdown: r.text } }).catch(() => edit({ text: fit(r.text) }));
            return step(`placeholder edited (${r.engine})`);
          } catch (e) {
            step(`fallback failed: ${String(e.message ?? e).slice(0, 160)}`);
            if (inlineId) await api.editMessageText({ inline_message_id: inlineId, text: '⚠️ Javob bera olmadim.' }).catch(() => {});
            return tellCaller(`javob bera olmadim: ${e.message ?? e}`);
          }
        }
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
