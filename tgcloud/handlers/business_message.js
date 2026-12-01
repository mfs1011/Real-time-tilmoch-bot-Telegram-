// handlers/business_message.js — every message in the owner's private chats
// arrives here once Telegram Business is connected. The bot acts ONLY on the
// owner's own messages that mention it ("@bot" / "@bot adabini ber" as a reply):
// it deletes that command message and answers as the owner, replying to the
// message he pointed at. Everything else is ignored and nothing is stored.
import { api } from 'sdk';
import { getOwnerId, getSetting, setSetting } from '../lib/settings.js';
import { getBusiness, getSignDefault, signFlag, SIGNATURE } from '../lib/business.js';
import { textOf, ownerPrompt } from '../lib/owner_prompt.js';
import { askFree, TG_LIMIT, pickAnswerFile, answerFile, fileToBridge } from '../lib/ask.js';
import { getChatGPTConfig, gptJob } from '../lib/chatgpt.js';
import { RICH_LIMIT } from '../lib/stream.js';

const fit = (s) => (s.length > TG_LIMIT ? `${s.slice(0, TG_LIMIT - 1)}…` : s);

async function trace(entry) {
  let list = [];
  try { list = JSON.parse((await getSetting('dbg:biz')) || '[]'); } catch { /* reset */ }
  list.unshift({ at: new Date().toISOString(), ...entry });
  await setSetting('dbg:biz', JSON.stringify(list.slice(0, 5)));
}

export default async function (message) {
  const text = textOf(message);
  if (!text.includes('@') || message.sender_business_bot) return; // cheap exit: no mention / our own message

  const me = await api.getMe();
  const mention = new RegExp(`@${me.username}\\b`, 'gi');
  if (!mention.test(text)) return;
  const owner = await getOwnerId();
  if (message.from?.id !== owner) return; // the other person mentioning the bot does nothing
  const conn = await getBusiness();
  if (!conn?.enabled || conn.id !== message.business_connection_id) return;

  const t0 = Date.now();
  const steps = [];
  const step = (s) => steps.push(`${Date.now() - t0}ms ${s}`);
  const biz = { business_connection_id: conn.id };
  const chatId = message.chat.id;
  const tellOwner = (t) => api.sendMessage({ chat_id: owner, text: `💼 Business: ${t}` }).catch(() => {});
  try {
    const flag = signFlag(text.replace(mention, '').trim(), await getSignDefault());
    const own = flag.own;
    const suffix = flag.sign ? `\n\n_${SIGNATURE}_` : '';
    const r = message.reply_to_message;
    const replied = textOf(r);
    const file = pickAnswerFile(r);
    if (!own && !replied && !file) return step('skip: nothing to answer');

    // The command itself disappears from the chat.
    if (conn.canDelete) {
      await api.deleteBusinessMessages({ ...biz, message_ids: [message.message_id] })
        .then(() => step('command deleted'))
        .catch((e) => step(`delete failed: ${e.code ?? ''} ${String(e.description ?? e.message ?? e).slice(0, 120)}`));
    }
    if (!conn.canReply) {
      step('no can_reply right');
      return tellOwner('javob berish ruxsati yo‘q — Sozlamalar → Telegram Business → Chatbots.');
    }
    api.sendChatAction({ ...biz, chat_id: chatId, action: 'typing' }).catch(() => {});

    const reply = r ? { reply_parameters: { message_id: r.message_id, allow_sending_without_reply: true } } : {};
    const repliedByOwner = r?.from?.id === owner;
    const prompt = ownerPrompt({ message, own, replied, repliedByOwner });

    let answer;
    if (file) {
      const instruction = [prompt, replied && `Caption: ${replied}`].filter(Boolean).join('\n');
      const target = { notify_chat_id: owner, business: { connection_id: conn.id, chat_id: chatId, reply_to: r?.message_id ?? null, suffix: suffix || undefined } };
      if (await fileToBridge(file, instruction, target)) return step(`file ${file.mime} handed to bridge`);
      answer = await answerFile(api, file, instruction, owner);
      step(`file ${file.mime} answered by ${answer.engine}`);
    } else {
      // ChatGPT on the bridge: no time limit, it sends the answer itself.
      const cfg = await getChatGPTConfig();
      if (cfg && await gptJob(cfg, { chatId, question: prompt, business: { connectionId: conn.id, replyTo: r?.message_id ?? null, notifyChatId: owner, suffix } })) {
        return step('handed to bridge');
      }
      answer = await askFree(prompt, { userId: owner, timeoutMs: 20_000 });
      step(`answered here by ${answer.engine}`);
    }
    if (suffix) answer = { ...answer, text: answer.text + suffix, html: answer.html ? `${answer.html}\n\n<i>${SIGNATURE}</i>` : null };

    const send = (params) => api.sendMessage({ ...biz, chat_id: chatId, link_preview_options: { is_disabled: true }, ...reply, ...params });
    if (!answer.html && answer.text.length <= RICH_LIMIT) {
      try {
        await api.sendRichMessage({ ...biz, chat_id: chatId, rich_message: { markdown: answer.text }, ...reply });
        return step('sent (rich)');
      } catch (e) {
        step(`rich rejected: ${e.code ?? ''} ${String(e.description ?? e.message ?? e).slice(0, 120)}`);
      }
    }
    if (answer.html && answer.html.length <= TG_LIMIT) {
      try {
        await send({ text: answer.html, parse_mode: 'HTML' });
        return step('sent (html)');
      } catch (e) {
        step(`html rejected: ${e.code ?? ''} ${String(e.description ?? e.message ?? e).slice(0, 120)}`);
      }
    }
    await send({ text: fit(answer.text) });
    step('sent (plain)');
  } catch (e) {
    step(`crash: ${String(e.message ?? e).slice(0, 160)}`);
    await tellOwner(`javob bera olmadim: ${e.message ?? e}`);
  } finally {
    if (steps.length) await trace({ text: text.slice(0, 80), steps }).catch(() => {});
  }
}
