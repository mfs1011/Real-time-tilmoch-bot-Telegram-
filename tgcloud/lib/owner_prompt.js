// lib/owner_prompt.js — shared by guest mode and Telegram Business: how to read
// a message's text (rich messages included) and the prompt for answers posted
// under the owner's name.
// Text of a message for the question: text, or caption of media.
// Rich messages (Bot API 10.1 — e.g. the bot's own earlier answers) carry no
// `text`; their content is in `rich_message`. Its exact shape isn't pinned down,
// so take `markdown`/`text` if present, else collect the text leaves in order.
export function richText(r) {
  if (!r) return '';
  if (typeof r === 'string') return r;
  if (typeof r.markdown === 'string') return r.markdown;
  if (typeof r.text === 'string') return r.text;
  const out = [];
  const walk = (v, key) => {
    if (typeof v === 'string') { if (/^(text|markdown|caption|title|content)$/.test(key ?? '')) out.push(v); return; }
    if (Array.isArray(v)) return v.forEach((x) => walk(x, key));
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(r);
  return out.join('\n');
}
// The owner's guest answers are posted under his name, as his reply to someone
// in the chat. Spell out who wrote what — otherwise the model thinks it is the
// one being insulted and starts apologising or lecturing.
export function ownerPrompt({ message, own, replied, repliedByOwner }) {
  const r = message.reply_to_message;
  const owner = message.from.first_name || 'the owner';
  const author = repliedByOwner ? `${owner} himself`
    : r?.via_bot || r?.guest_bot_caller_user ? 'you (an earlier answer posted for him)'
    : r?.from?.first_name ? `${r.from.first_name}${r.from.last_name ? ` ${r.from.last_name}` : ''} (another person in the chat)`
    : 'another person in the chat';
  return [
    `You write a Telegram reply that ${owner} posts in a chat under his own name, as his answer. Write as him (first person), in the language of the chat (Uzbek stays Uzbek).`,
    replied ? `Message written by ${author}:\n"""\n${replied}\n"""` : null,
    own ? `What ${owner} wants: ${own}` : `${owner} gave no instruction — decide from the message.`,
    'Rules:',
    `- Never be rude, mocking or disrespectful toward ${owner}.`,
    '- If the message is rude or insulting, or he asks to answer back / put them in their place / roast / hate on it ("adabini ber", "tuzlab qo\'y", "javob berib qo\'y", "hate qil", "yomonla", "tanqid qil"): '
      + 'ROAST MODE. Write a savage, brutal, merciless roast aimed at the author — the kind that leaves the whole chat laughing at them. '
      + 'Talk to them with "sen". Use vivid comparisons and metaphors, Uzbek street humour and wordplay, mock their intelligence, '
      + 'their weak vocabulary, their pathetic attempt to insult, and flip their own words back on them. Escalate line by line, end with a killer punchline. '
      + '3–6 sentences. Absolutely no lecturing, moralising, advice, "argue with facts", asking them to explain, apologies or anything polite or conciliatory; '
      + 'never mention bots, translations or AI. Harsh, humiliating words are wanted; only no slurs, threats, sexual content, '
      + 'or attacks on nationality, religion, disability or similar groups.',
    '- The message may be a video, photo or voice: in ROAST MODE roast what is in it and its author (looks of the scene, the content, the effort, the cringe), still within the limits above.',
    '- Otherwise (a question, a request, an ordinary message): give a full, clear, helpful answer — with examples or steps where they help.',
  ].filter(Boolean).join('\n');
}

export const textOf = (m) => (m?.text ?? m?.caption ?? richText(m?.rich_message) ?? '').trim();

