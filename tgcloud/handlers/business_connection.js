// handlers/business_connection.js — the owner connected (or changed, or removed)
// this bot in Telegram Settings → Telegram Business → Chatbots.
// Only the owner's connection is accepted; anyone else gets a short notice.
import { api } from 'sdk';
import { getOwnerId } from '../lib/settings.js';
import { saveBusiness } from '../lib/business.js';

export default async function (conn) {
  const owner = await getOwnerId();
  if (conn.user?.id !== owner) {
    if (conn.is_enabled) {
      await api.sendMessage({ chat_id: conn.user_chat_id, text: 'Bu bot faqat egasining Business akkaunti uchun.' }).catch(() => {});
    }
    return;
  }
  const rights = conn.rights ?? {};
  const state = {
    id: conn.id,
    enabled: Boolean(conn.is_enabled),
    canReply: Boolean(rights.can_reply ?? conn.can_reply),
    canDelete: Boolean(rights.can_delete_all_messages),
    at: new Date().toISOString(),
  };
  await saveBusiness(state);
  const yes = (b) => (b ? '✅' : '❌');
  await api.sendMessage({
    chat_id: conn.user_chat_id,
    text: state.enabled
      ? [
        '💼 Telegram Business ulandi.',
        `${yes(state.canReply)} Xabarlarga javob berish`,
        `${yes(state.canDelete)} Xabarlarni o‘chirish (@bot yozgan xabaringizni o‘chirish uchun)`,
        '',
        'Shaxsiy chatda biror xabarga Reply qilib @real_time_tilmoch_bot yozing — javob sizning nomingizdan ketadi, buyruq xabaringiz o‘chadi.',
        !state.canReply || !state.canDelete ? '\n⚠️ Ikkala ruxsatni ham yoqing: Sozlamalar → Telegram Business → Chatbots.' : '',
      ].filter((l) => l !== '').join('\n')
      : '💼 Telegram Business uzildi. Shaxsiy chatlarda yana guest mode ishlaydi.',
  }).catch(() => {});
}
