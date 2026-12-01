// Bot setup synced on the owner's /start or /help (idempotent): the "/" command
// menu — everyone sees COMMON, the owner's private chat also OWNER
// (BotCommandScopeChat) — and guest mode.
import { api } from 'sdk';

const COMMON = [
  ['help', 'Qo‘llanma'],
  ['ask', 'Savol berish'],
  ['chat', 'Suhbat rejimi'],
  ['new', 'Suhbatni yangidan boshlash'],
  ['stop', 'Suhbat rejimidan chiqish'],
  ['say', 'Matnni ovozli xabar qilish: /say en salom'],
  ['lang', 'Standart tilingiz: /lang en'],
  ['langs', 'Barcha tillar ro‘yxati'],
  ['fav', 'Sevimli tillar: /fav en ru tr'],
  ['dialect', 'Til dialekti (American, British …)'],
  ['voice', 'Ovoz tanlash'],
  ['persona', 'Personaj: robot, qaroqchi, bobo …'],
  ['uzovoz', 'O‘zbekcha ovoz sozlamalari'],
  ['key', 'O‘z Gemini kalitingiz'],
  ['delkey', 'Kalitni o‘chirish'],
  ['limits', 'Bugungi ovoz limitlari'],
  ['status', 'Joriy holat'],
];

const OWNER = [
  ['ttskey', 'O‘zbekcha ovoz serveri kaliti'],
  ['model', 'Gemini modelini tanlash'],
  ['engine', 'Matn dvijoki (ChatGPT / API)'],
  ['gptlogin', 'ChatGPT akkauntini ulash'],
  ['gptstatus', 'ChatGPT ulanish holati'],
  ['gptlimits', 'ChatGPT foydalanishi va limiti'],
  ['gptlogout', 'ChatGPT akkauntini uzish'],
  ['imzo', 'Business javoblarida “botim yozdi” imzosi'],
  ['users', 'Foydalanuvchilar va ruxsatlar'],
  ['allow', 'Ruxsat berish: /allow <id>'],
  ['deny', 'Ruxsatni olish: /deny <id>'],
];

const toCommands = (list) => list.map(([command, description]) => ({ command, description }));

export async function syncCommands(ownerId) {
  await api.setMyCommands({ commands: toCommands(COMMON) });
  if (ownerId) {
    await api.setMyCommands({
      commands: toCommands([...COMMON, ...OWNER]),
      scope: { type: 'chat', chat_id: ownerId },
    });
  }
  // Guest mode (reply to a message with @bot in any chat): on by default, so a
  // fresh install needs no BotFather step for it. Idempotent.
  await api.setMySettings({ supports_guest_queries: true })
    .catch((e) => console.error('setMySettings guest', e.description ?? e.message ?? e));
}
