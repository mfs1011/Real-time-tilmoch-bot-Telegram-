// handlers/message.js — private chat with the bot: setup commands, access
// management. Plain/forwarded text is translated (Uzbek → your language,
// anything else → Uzbek); voice/audio/video notes/photos are transcribed or
// read and translated (STT/OCR). Replies carry a "🔊 Ovozli" (TTS) button.
import { api } from 'sdk';
import {
  getOwnerId, setSetting, getSetting, getDefaultLang, setDefaultLang,
  getFavLangs, setFavLangs, MAX_FAVS, setDialect,
} from '../lib/settings.js';
import { getEngine, translateAuto } from '../lib/translate.js';
import { PROVIDERS, looksLikeKey, detectProviderByCall, getTextEngine, setUserKey, getProvider } from '../lib/llm.js';
import { getChatGPTConfig, gptAuth, LOOPBACK_CALLBACK, gptJob, gptJobReset } from '../lib/chatgpt.js';
import { askFree, askInChat, isChatMode, setChatMode } from '../lib/ask.js';
import { createDraft, sendRich, GenerationStopped } from '../lib/stream.js';
import { DEFAULT_GEMINI_MODEL } from '../lib/gemini.js';
import { buildModelMenu } from '../lib/models_menu.js';
import { LANGS, getLang, langsText } from '../lib/langs.js';
import { helpText, parseQuery, execute } from '../lib/commands.js';
import { accessOf, requestAccess, setStatus, removeUser, buildUsersMenu } from '../lib/access.js';
import { pickMedia, handleMedia, sendWithVoiceButton, sendSpeech, speechOpts } from '../lib/voice.js';
import { langFor } from '../lib/dialects.js';
import { syncCommands } from '../lib/bot_commands.js';
import { ttsUsage, modelLabel, FREE_MODEL } from '../lib/tts.js';
import { checkGapirKey, GAPIR_MAX_CHARS } from '../lib/gapir.js';
import { buildUzMenu } from '../lib/uzvoice.js';
import { getSignDefault, setSignDefault, SIGNATURE } from '../lib/business.js';
import { buildDialectMenu, buildVoiceMenu, buildPersonaMenu } from '../lib/prefs_menu.js';

// /key and /delkey are per user (everyone sets their own Gemini key), so not here.
const OWNER_ONLY = new Set(['/ttskey', '/model', '/engine', '/users', '/allow', '/deny', '/gptlogin', '/gptstatus', '/gptlogout', '/gptlimits', '/imzo']);

export default async function (message) {
  if (message.chat.type !== 'private') return;
  const media = pickMedia(message);
  if (!message.text && !media) return;

  const chat_id = message.chat.id;
  const reply = (text) => api.sendMessage({ chat_id, text });
  const msgText = message.text ?? '';
  let [cmd, ...rest] = msgText.trim().split(/\s+/);
  cmd = cmd.replace(/@\w+$/, ''); // "/help@bot" → "/help"
  let arg = rest.join(' ');

  // First person to /start becomes the owner — do it right after deploy.
  if (!(await getOwnerId()) && cmd === '/start') {
    await setSetting('owner_id', message.from.id);
    await reply('✅ Siz bot egasi sifatida saqlandingiz.');
  }

  const access = await accessOf(message.from.id);
  const isOwner = access === 'owner';

  // A bare API key is never translated. Owner: treat as /key. Others: just drop it.
  // Anyone with access can set their own key this way; strangers' keys are just deleted.
  if (msgText && looksLikeKey(msgText)) {
    if (!access) {
      await api.deleteMessage({ chat_id, message_id: message.message_id }).catch(() => {});
      return reply('Bu kalitga o‘xshaydi — tarjima qilinmadi va o‘chirildi.');
    }
    arg = msgText.trim();
    cmd = '/key';
  }

  if (!access) {
    const r = await requestAccess(message.from);
    if (r === 'denied') return reply('Kechirasiz, bu botdan foydalanishga ruxsat yo‘q.');
    if (r === 'pending') return reply('⏳ So‘rovingiz bot egasiga yuborilgan, javobni kuting.');
    return reply('🔒 Bu shaxsiy bot. Bot egasiga ruxsat so‘rovi yuborildi — ruxsat berilganda xabar olasiz.');
  }

  if (OWNER_ONLY.has(cmd) && !isOwner) return reply('Bu komanda faqat bot egasi uchun.');

  // ChatGPT sign-in, step 2: the owner pastes the callback URL the browser
  // ended on. Its code is single-use and needs the verifier kept on the bridge.
  if (isOwner && msgText.trim().startsWith(LOOPBACK_CALLBACK)) {
    await api.deleteMessage({ chat_id, message_id: message.message_id }).catch(() => {});
    const cfg = await getChatGPTConfig();
    if (!cfg) return reply('ChatGPT serveri sozlanmagan (gpt_url, gpt_token).');
    try {
      const r = await gptAuth(cfg, 'finish', { callback_url: msgText.trim() });
      return reply(`✅ ChatGPT ulandi${r.email ? ` (${r.email})` : ''}. Havolali xabaringiz o‘chirildi.\n/gptstatus — holat`);
    } catch (e) {
      return reply(`❌ ChatGPT ulanmadi: ${e.message ?? e}`);
    }
  }

  // The language Uzbek content is translated to (forwarded/media messages).
  const myLang = async () => langFor(await getDefaultLang(message.from.id), message.from.id);

  if (media) {
    try {
      return await handleMedia(chat_id, media, await myLang(), message.from.id);
    } catch (e) {
      console.error(e);
      return reply(`⚠️ ${e.message ?? e}`);
    }
  }

  // Free-form answer: live draft while ChatGPT writes, then a formatted message.
  // Owner's questions go to the bridge, which writes the full answer itself (no
  // 30 s cut). Returns true if it took the question; otherwise answer here.
  const handOff = async (question, mode) => {
    if (!isOwner) return false;
    const cfg = await getChatGPTConfig();
    return cfg ? gptJob(cfg, { chatId: chat_id, question, mode }) : false;
  };
  const resetBridgeChat = async () => {
    const cfg = isOwner ? await getChatGPTConfig() : null;
    if (cfg) await gptJobReset(cfg, chat_id);
  };

  const answerLive = async (ask) => {
    const draft = createDraft(chat_id);
    await draft.start();
    try {
      return await sendRich(chat_id, await ask(draft.onEvent));
    } catch (e) {
      // Keep what was written so far as a real message.
      if (e instanceof GenerationStopped) return reply(`${e.partial || '…'}\n\n⏹ To‘xtatildi`);
      if (e?.name === 'ChatGPTTimeout') {
        return reply(`${e.partial}\n\n⏱ ChatGPT 20 soniyada tugatmadi — javob qisqartirildi. Qisqaroq so‘rang yoki “davom et” deb yozing (/chat rejimida).`);
      }
      throw e;
    }
  };

  // Chat mode: every plain message goes to ChatGPT (with memory) until /stop.
  if (!cmd.startsWith('/') && (await isChatMode(message.from.id))) {
    try {
      if (await handOff(msgText, 'chat')) return;
      return await answerLive((onEvent) => askInChat(message.from.id, msgText, { onEvent }));
    } catch (e) {
      console.error(e);
      return reply(`⚠️ ${e.message ?? e}`);
    }
  }

  switch (cmd) {
    case '/ask': {
      if (!arg) return reply('Format: /ask <savol>\nMasalan: /ask Laravel Octane nima?');
      try {
        if (await handOff(arg, 'ask')) return;
        return await answerLive((onEvent) => askFree(arg, { userId: message.from.id, onEvent }));
      } catch (e) {
        console.error(e);
        return reply(`⚠️ ${e.message ?? e}`);
      }
    }

    case '/chat':
    case '/new':
      await setChatMode(message.from.id, true);
      await resetBridgeChat();
      return reply(cmd === '/new'
        ? '🆕 Yangi suhbat boshlandi. Savolingizni yozing.'
        : '💬 Suhbat rejimi yoqildi: endi har bir xabaringiz ChatGPT’ga boradi va u oldingi gaplarni eslab qoladi.\n/new — yangi suhbat, /stop — tarjima rejimiga qaytish.');

    case '/stop':
      await setChatMode(message.from.id, false);
      await resetBridgeChat();
      return reply('🔁 Tarjima rejimiga qaytildi.');

    case '/start':
      // Deep link from the inline hint button: t.me/bot?start=persona
      if (arg === 'persona') return api.sendMessage({ chat_id, ...(await buildPersonaMenu(message.from.id)) });
    // falls through
    case '/help': {
      // Keep Telegram's "/" menu in sync (cheap, idempotent); never block the reply on it.
      if (isOwner) await syncCommands(message.from.id).catch((e) => console.error('setMyCommands', e));
      const me = await api.getMe();
      return reply(helpText(isOwner, me.username));
    }

    case '/key': {
      // Remove the message so the key doesn't stay in chat history.
      await api.deleteMessage({ chat_id, message_id: message.message_id }).catch(() => {});
      // `/key <kalit>` — provider found by testing; `/key gemini <kalit>` — explicit.
      const parts = arg.split(/\s+/).filter(Boolean);
      const only = parts.length === 2 && PROVIDERS[parts[0].toLowerCase()] ? parts[0].toLowerCase() : null;
      const key = only ? parts[1] : parts[0];
      if (!key || parts.length > (only ? 2 : 1)) {
        return reply('Format: /key <kalit>  yoki  /key gemini <kalit>  /  /key claude <kalit>');
      }
      let provider;
      try {
        provider = await detectProviderByCall(key, only);
      } catch (e) {
        return reply(`❌ Kalit ishlamadi, saqlanmadi (xabaringiz o‘chirildi).\n${e.message ?? e}`);
      }
      await setUserKey(message.from.id, key, provider);
      const label = PROVIDERS[provider].label;
      return reply([
        `🔑 ${label} kaliti tekshirildi va saqlandi, xabaringiz o‘chirildi.`,
        isOwner
          ? `Bu botning asosiy kaliti. Endi tarjimalar ${label} orqali.`
          : `Endi tarjima, ovoz va savollaringiz shu kalit — o‘z limitingiz hisobidan ishlaydi.\n⚠️ Kalit bot bazasida saqlanadi va bot egasi uni ko‘ra oladi. Xavfsizlik uchun AI Studio’da kalitni “Gemini API only” bilan cheklang. O‘chirish: /delkey`,
      ].join('\n'));
    }

    case '/uzovoz':
      return api.sendMessage({ chat_id, ...(await buildUzMenu(message.from.id)) });

    case '/ttskey': {
      // gapir (o'zbekcha ovoz serveri) kaliti. `/ttskey off` — o'chirish.
      await api.deleteMessage({ chat_id, message_id: message.message_id }).catch(() => {});
      const key = arg.trim();
      if (!key) return reply('Format: /ttskey <kalit>   (o‘chirish: /ttskey off)');
      if (key === 'off') {
        await setSetting('gapir_key', '');
        return reply('gapir kaliti o‘chirildi. O‘zbekcha ovoz endi Gemini / Google orqali.');
      }
      const err = await checkGapirKey(key);
      if (err) return reply(`❌ gapir kaliti saqlanmadi (xabaringiz o‘chirildi): ${err}`);
      await setSetting('gapir_key', key);
      return reply(`🔑 gapir kaliti saqlandi, xabaringiz o‘chirildi. O‘zbekcha matn (${GAPIR_MAX_CHARS} belgigacha) endi Gapiring ovozida.`);
    }

    case '/delkey':
      await setUserKey(message.from.id, '', '');
      return reply('Kalitingiz o‘chirildi. Endi faqat bepul imkoniyatlar: Google Translate va bepul ovoz.');

    case '/model': {
      if (arg) {
        await setSetting('gemini_model', arg);
        return reply(`Gemini modeli: ${arg}`);
      }
      try {
        return await api.sendMessage({ chat_id, ...(await buildModelMenu()) });
      } catch (e) {
        console.error(e);
        return reply(`⚠️ ${e.message ?? e}\nQo‘lda: /model <model> (hozirgi: ${(await getSetting('gemini_model')) || DEFAULT_GEMINI_MODEL})`);
      }
    }

    case '/gptlogin': {
      // ChatGPT sign-in, step 1: the bridge makes PKCE/state and the authorize URL.
      const cfg = await getChatGPTConfig();
      if (!cfg) return reply('ChatGPT serveri sozlanmagan (gpt_url, gpt_token).');
      try {
        const { url } = await gptAuth(cfg, 'start');
        return api.sendMessage({
          chat_id,
          text: [
            '🔐 ChatGPT’ni ulash:',
            '1. Pastdagi tugmani bosing (istalgan qurilmada) va ChatGPT akkauntingiz bilan kiring, ruxsat bering.',
            `2. Brauzer «sahifa ochilmadi» deydi — bu normal. Manzil qatoridagi ${LOOPBACK_CALLBACK}?… havolani to‘liq nusxalab, shu chatga yuboring.`,
            '',
            'Bu bir marta qilinadi: keyin server tokenni o‘zi yangilab turadi.',
            '',
            'Havola 15 daqiqa amal qiladi.',
          ].join('\n'),
          reply_markup: { inline_keyboard: [[{ text: '🔐 ChatGPT’ga kirish', url }]] },
        });
      } catch (e) {
        return reply(`❌ ${e.message ?? e}`);
      }
    }

    case '/gptstatus': {
      const cfg = await getChatGPTConfig();
      if (!cfg) return reply('ChatGPT serveri sozlanmagan (gpt_url, gpt_token).');
      try {
        const s = await gptAuth(cfg, 'status');
        if (!s.loggedIn) return reply(`ChatGPT: ulanmagan (${s.error ?? '—'}). Ulash: /gptlogin`);
        return reply(`ChatGPT: ✅ ulangan\nModel: ${s.model}\nAccess token: ~${Math.max(0, Math.round(s.expiresInSec / 60))} daqiqa (o‘zi yangilanadi)\nJavoblar soni: ${s.served}`);
      } catch (e) {
        return reply(`❌ ChatGPT serveri javob bermadi: ${e.message ?? e}`);
      }
    }

    case '/imzo': {
      // Telegram Business answers go out under the owner's name; this decides
      // whether they end with a "written by my bot" note by default.
      const v = arg.trim().toLowerCase();
      if (v === 'on' || v === 'off') await setSignDefault(v === 'on');
      const on = await getSignDefault();
      return reply([
        `🤖 Imzo: ${on ? 'yoqilgan' : 'o‘chiq'} — Business javoblari oxirida “${SIGNATURE}” ${on ? 'chiqadi' : 'chiqmaydi'}.`,
        '',
        '/imzo on · /imzo off — doimiy holat',
        'Bitta xabar uchun: “@real_time_tilmoch_bot +bot …” — imzo bilan, “-bot” — imzosiz.',
      ].join('\n'));
    }

    case '/gptlimits': {
      // OpenAI gives SIWC apps no plan-usage API: remaining quota and reset time
      // live only at chatgpt.com/settings/usage. The bridge counts its own traffic.
      const cfg = await getChatGPTConfig();
      if (!cfg) return reply('ChatGPT serveri sozlanmagan (gpt_url, gpt_token).');
      const usageButton = { inline_keyboard: [[{ text: '📊 ChatGPT → Usage', url: 'https://chatgpt.com/settings/usage' }]] };
      try {
        const s = await gptAuth(cfg, 'status');
        const u = s.usage;
        const fmt = (n) => Number(n || 0).toLocaleString('ru-RU');
        const line = (label, b) => `${label}: ${b.requests} so‘rov · ${fmt(b.input + b.output)} token (${fmt(b.input)} kiruvchi, ${fmt(b.output)} chiquvchi)`;
        const limit = u?.lastLimit
          ? `⛔ Limit oxirgi marta tugagan: ${new Date(u.lastLimit.at).toLocaleString('ru-RU', { timeZone: 'Asia/Tashkent' })}`
          : '✅ Limit hali tugamagan';
        return api.sendMessage({
          chat_id,
          text: [
            `🤖 ChatGPT — ${s.model}${s.loggedIn ? '' : ' (ulanmagan: /gptlogin)'}`,
            '',
            'Shu bot orqali:',
            ...(u ? [line('  bugun', u.today), line('  7 kun', u.week), line('  shu oy', u.month)] : ['  —']),
            '',
            limit,
            '',
            'ℹ️ Qolgan limit va tiklanish vaqti faqat ChatGPT sozlamalarida ko‘rinadi (OpenAI buni API orqali bermaydi). Go tarifida bot Codex bilan umumiy oylik limitdan foydalanadi.',
          ].join('\n'),
          reply_markup: usageButton,
        });
      } catch (e) {
        return api.sendMessage({ chat_id, text: `❌ ChatGPT serveri javob bermadi: ${e.message ?? e}`, reply_markup: usageButton });
      }
    }

    case '/gptlogout': {
      const cfg = await getChatGPTConfig();
      if (!cfg) return reply('ChatGPT serveri sozlanmagan (gpt_url, gpt_token).');
      try {
        const r = await gptAuth(cfg, 'logout');
        return reply(r.revoked ? '🔒 ChatGPT uzildi: token OpenAI’da bekor qilindi va o‘chirildi.' : '🔒 Token o‘chirildi (OpenAI’da bekor qilish tasdiqlanmadi).');
      } catch (e) {
        return reply(`❌ ${e.message ?? e}`);
      }
    }

    case '/engine': {
      // `/engine chatgpt` — text via our gpt-api server; `/engine default` — via the API key.
      const want = arg.toLowerCase();
      if (want === 'chatgpt') {
        if (!(await getChatGPTConfig())) return reply('gpt-api manzili/tokeni sozlanmagan.');
        await setSetting('text_engine', 'chatgpt');
        return reply('✅ Matn tarjimalari endi ChatGPT orqali. Xato yoki sekin bo‘lsa, kalit (Gemini/Claude) ishlatiladi.');
      }
      if (want === 'default') {
        await setSetting('text_engine', '');
        return reply('✅ Matn tarjimalari kalit (Gemini/Claude) yoki Google orqali.');
      }
      return reply(`Hozirgi: ${await getTextEngine()}
/engine chatgpt — ChatGPT (gpt-api server)
/engine default — kalit / Google`);
    }

    case '/users':
      return api.sendMessage({ chat_id, ...(await buildUsersMenu()) });

    case '/allow':
    case '/deny': {
      const id = Number(arg);
      if (!Number.isInteger(id) || id <= 0) return reply(`Format: ${cmd} <user_id>`);
      if (cmd === '/allow') {
        await setStatus(id, 'allowed');
        await api.sendMessage({ chat_id: id, text: '✅ Sizga botdan foydalanishga ruxsat berildi. /help' }).catch(() => {});
        return reply(`✅ ${id} ga ruxsat berildi.`);
      }
      await removeUser(id);
      return reply(`🗑 ${id} ning ruxsati olib tashlandi.`);
    }

    case '/lang': {
      const code = arg.toLowerCase();
      const lang = getLang(code);
      if (!lang) return reply(`Noma’lum til kodi. ISO kod yozing (masalan: en, ru, pl, uk, az). Ro‘yxat: /langs`);
      await setDefaultLang(message.from.id, code);
      return reply(`Standart tilingiz: ${lang.flag} ${lang.name}`);
    }

    case '/langs':
      return reply(langsText());

    case '/fav': {
      const codes = [...new Set(arg.toLowerCase().split(/[\s,]+/).filter(Boolean))];
      if (!codes.length) {
        const cur = await getFavLangs(message.from.id);
        return reply(`Sevimli tillar: ${cur.map((c) => `${getLang(c)?.flag ?? ''} ${c}`).join(', ')}\nO‘zgartirish: /fav en ru tr de (${MAX_FAVS} tagacha)\nIstalgan ISO kod ishlaydi (en, ru, pl, uk, az …)`);
      }
      const bad = codes.filter((c) => !getLang(c));
      if (bad.length) return reply(`Noma’lum kod: ${bad.join(', ')}\nISO kod yozing (masalan: en, ru, pl, uk, az)`);
      if (codes.length > MAX_FAVS) return reply(`Ko‘pi bilan ${MAX_FAVS} ta til.`);
      await setFavLangs(message.from.id, codes);
      return reply(`Sevimli tillar: ${codes.map((c) => `${getLang(c).flag} ${c}`).join(', ')}`);
    }

    case '/say': {
      // /say <matn> — read it aloud; /say en <matn> — translate, then read aloud.
      if (!arg) return reply('Format: /say <matn>  yoki  /say en <matn> (tarjima qilib o‘qiydi)');
      try {
        // "/say qaroqchi en salom" → reuse the inline parser by prefixing "say".
        const parsed = await parseQuery(`say ${arg}`, message.from.id);
        const r = await execute(parsed);
        return await sendSpeech(chat_id, r.text, await speechOpts(message.from.id, r.accent, parsed.persona, parsed.code));
      } catch (e) {
        console.error(e);
        return reply(`⚠️ ${e.message ?? e}`);
      }
    }

    case '/dialect': {
      // /dialect — overview; /dialect en — presets as buttons;
      // /dialect en British — free text; /dialect en - — reset.
      const [code, ...words] = arg.split(/\s+/).filter(Boolean);
      if (!code) return api.sendMessage({ chat_id, ...(await buildDialectMenu(message.from.id, null)) });
      if (!getLang(code)) return reply('Noma’lum til kodi. Ro‘yxat: /langs');
      const value = words.join(' ');
      if (!value) return api.sendMessage({ chat_id, ...(await buildDialectMenu(message.from.id, code.toLowerCase())) });
      await setDialect(message.from.id, code.toLowerCase(), value === '-' ? '' : value);
      return reply(value === '-' ? `${code}: dialekt o‘chirildi.` : `${getLang(code).flag} ${code}: ${value}`);
    }

    case '/voice':
      return api.sendMessage({ chat_id, ...(await buildVoiceMenu(message.from.id)) });

    case '/persona':
      return api.sendMessage({ chat_id, ...(await buildPersonaMenu(message.from.id)) });

    case '/limits': {
      const own = await getProvider(message.from.id);
      if (!own && !isOwner) return reply('Sizda kalit yo‘q — ovozlar bepul Google ovozida. O‘z Gemini kalitingiz: /key <kalit>');
      const rows = await ttsUsage(own?.provider === 'gemini' ? own.key : null, isOwner);
      const now = Date.now();
      const lines = rows.map(({ model, used, downUntil }) => {
        const down = downUntil > now ? ` — ⛔ limit tugagan, ~${Math.ceil((downUntil - now) / 60000)} daq.` : '';
        return `${model === FREE_MODEL ? '🤖' : '🔊'} ${modelLabel(model)}: ${used} ta${down}`;
      });
      return reply([
        'Bugungi ovozlar (Tinch okeani vaqti bilan yarim tunda yangilanadi):',
        '',
        ...lines,
        '',
        'Tartib: yuqoridan pastga, limiti tugaganlar o‘tkazib yuboriladi.',
        'Keshdan qayta yuborilgan ovozlar sanalmaydi.',
        'Rasmiy limitlar: https://aistudio.google.com/rate-limit',
      ].join('\n'));
    }

    case '/status': {
      const lang = await getDefaultLang(message.from.id);
      const engine = await getEngine(message.from.id);
      const keyLine = isOwner ? '' : `\nKalit: ${(await getProvider(message.from.id)) ? 'o‘zingizniki ✅' : 'yo‘q — /key <kalit>'}`;
      return reply(`Dvijok: ${engine === 'google' ? 'Google Translate (bepul)' : engine}\nStandart til: ${lang}${keyLine}`);
    }

    default: {
      if (cmd.startsWith('/')) return reply(helpText(isOwner, (await api.getMe()).username));
      try {
        const parsed = await parseQuery(msgText, message.from.id);
        // "en matn" → that language; plain/forwarded text → auto direction.
        if (parsed.explicit) {
          const { title, text, accent } = await execute(parsed);
          if (parsed.kind === 'voice') return await sendSpeech(chat_id, text, await speechOpts(message.from.id, accent, parsed.persona, parsed.code));
          return await sendWithVoiceButton(chat_id, `${title}\n\n${text}`, parsed.kind === 'lang' ? text : null, accent, parsed.code);
        }
        const other = await myLang();
        const r = await translateAuto(msgText, other, message.from.id);
        const flag = (c) => getLang(c)?.flag ?? '🌐';
        return await sendWithVoiceButton(chat_id, `${flag(r.from)} ${r.from} → ${flag(r.to)} ${r.to}\n\n${r.translation}`,
          r.translation, r.to === other.code ? other.dialect : null, r.to);
      } catch (e) {
        console.error(e);
        return reply(`⚠️ ${e.message ?? e}`);
      }
    }
  }
}
