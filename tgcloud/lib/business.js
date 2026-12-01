// lib/business.js — Telegram Business connection of the owner's account
// (Bot API 7.2+, rights since 9.0). Stored in settings `biz:conn`; only the
// owner's own connection is ever kept.
import { getSetting, setSetting } from './settings.js';

export async function getBusiness() {
  try {
    return JSON.parse((await getSetting('biz:conn')) || 'null');
  } catch {
    return null;
  }
}

export const saveBusiness = (conn) => setSetting('biz:conn', JSON.stringify(conn));

// Signature that tells the other person the answer was written by the bot.
// Default from `/imzo on|off`; per message "+bot" forces it, "-bot" drops it.
export const SIGNATURE = '🤖 Bu javobni botim yozdi';
export const getSignDefault = async () => (await getSetting('biz:sign')) === 'on';
export const setSignDefault = (on) => setSetting('biz:sign', on ? 'on' : 'off');

// Returns the instruction without the marker and whether to sign.
export function signFlag(own, byDefault) {
  const plus = /(^|\s)\+bot\b/i.test(own);
  const minus = /(^|\s)-bot\b/i.test(own);
  const clean = own.replace(/(^|\s)[+-]bot\b/gi, ' ').replace(/\s+/g, ' ').trim();
  return { own: clean, sign: plus || (byDefault && !minus) };
}

// Business answers in private chats replace guest answers there.
export async function businessActive() {
  const c = await getBusiness();
  return Boolean(c?.enabled && c.canReply);
}
