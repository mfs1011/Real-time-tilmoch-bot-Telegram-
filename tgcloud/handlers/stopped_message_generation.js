// handlers/stopped_message_generation.js — the user pressed the stop button on
// a streamed draft (Bot API 10.3, can_stop). The streaming loop in lib/stream.js
// checks this flag on its next update and ends the answer there.
import { setSetting } from '../lib/settings.js';
import { stopKey } from '../lib/stream.js';

export default async function (stopped) {
  const draftId = stopped.draft_id ?? stopped.message?.draft_id;
  const chatId = stopped.chat?.id ?? stopped.from?.id ?? stopped.user?.id;
  if (!draftId || !chatId) {
    console.warn('stopped_message_generation without chat/draft id', JSON.stringify(stopped).slice(0, 300));
    return;
  }
  await setSetting(stopKey(chatId, draftId), '1');
}
