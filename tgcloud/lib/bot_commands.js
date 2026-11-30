// The "/" command menu in Telegram. Everyone sees COMMON; the owner's private
// chat additionally gets OWNER (BotCommandScopeChat). Synced on the owner's
// /start or /help — setMyCommands is idempotent.
import { api } from 'sdk';

const COMMON = [
  ['help', 'Qo‘llanma'],
  ['ask', 'ChatGPT’dan so‘rash'],
  ['chat', 'ChatGPT bilan suhbat rejimi'],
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
  ['limits', 'Bugungi ovoz limitlari'],
  ['status', 'Joriy holat'],
];

const OWNER = [
  ['key', 'Gemini/Claude API kaliti'],
  ['delkey', 'API kalitini o‘chirish'],
  ['ttskey', 'O‘zbekcha ovoz serveri kaliti'],
  ['model', 'Gemini modelini tanlash'],
  ['engine', 'Matn dvijoki (ChatGPT / API)'],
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
}
