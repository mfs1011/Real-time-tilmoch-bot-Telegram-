// LLM provider selection. The provider is stored explicitly next to the key
// (settings: llm_provider, llm_key) — decided once, by testing the key against
// each provider's API, so new key formats need no code changes.
import { askClaude } from './claude.js';
import { askGemini, listGeminiModels, DEFAULT_GEMINI_MODEL } from './gemini.js';
import { getSetting, setSetting, getOwnerId } from './settings.js';
import { askChatGPT, getChatGPTConfig } from './chatgpt.js';

export const PROVIDERS = {
  gemini: { label: 'Gemini', validate: (key) => listGeminiModels(key) },
  claude: { label: 'Claude', validate: (key) => askClaude(key, 'Reply with: ok', 'ping') },
};

// Format-agnostic: one long token with letters and digits, no spaces → treat as a secret.
// Used only to keep secrets out of translation, never to pick a provider.
export function looksLikeKey(text) {
  const t = text.trim();
  return t.length >= 30 && /^[\w.\-]+$/.test(t) && /\d/.test(t) && /[A-Za-z]/.test(t);
}

// Tries the key against providers (the named one only, if given). Returns the
// provider id that accepted it, or throws with each provider's error.
export async function detectProviderByCall(key, only) {
  // A known prefix only decides which provider is tried FIRST, so the key
  // normally reaches just its own vendor. Unknown formats still work.
  const hint = key.startsWith('sk-ant-') ? 'claude' : 'gemini';
  const order = only ? [only] : [hint, ...Object.keys(PROVIDERS).filter((id) => id !== hint)];
  const errors = [];
  for (const id of order) {
    try {
      await PROVIDERS[id].validate(key);
      return id;
    } catch (e) {
      errors.push(`${PROVIDERS[id].label}: ${e.message ?? e}`);
    }
  }
  throw new Error(errors.join('\n'));
}

// Whose key: the owner (and system tasks, userId null) use the bot-wide key
// (`llm_key`/`llm_provider`); everyone else only their own (`ukey:<id>`/`uprov:<id>`)
// — so other users never spend the owner's quota.
export async function isOwnerId(userId) {
  return !userId || userId === (await getOwnerId());
}

const keyNames = async (userId) => ((await isOwnerId(userId))
  ? { key: 'llm_key', provider: 'llm_provider' }
  : { key: `ukey:${userId}`, provider: `uprov:${userId}` });

export async function setUserKey(userId, key, provider) {
  const n = await keyNames(userId);
  await setSetting(n.key, key ?? '');
  await setSetting(n.provider, provider ?? '');
}

export async function getProvider(userId = null) {
  const n = await keyNames(userId);
  const key = await getSetting(n.key);
  if (!key) return null;
  let provider = await getSetting(n.provider);
  if (!PROVIDERS[provider]) {
    // Key saved before the provider was stored — detect once and remember.
    try {
      provider = await detectProviderByCall(key);
      await setSetting(n.provider, provider);
    } catch {
      return null;
    }
  }
  return { provider, key };
}

// The API-key provider (Gemini/Claude) for this user, or null when they have no key.
export async function getKeyLLM(userId = null) {
  const p = await getProvider(userId);
  if (!p) return null;
  if (p.provider === 'gemini') {
    const model = (await getSetting('gemini_model')) || DEFAULT_GEMINI_MODEL;
    return { name: `gemini:${model}`, ask: (system, text) => askGemini(p.key, system, text, model) };
  }
  return { name: 'claude', ask: (system, text) => askClaude(p.key, system, text) };
}

// Text engine: `text_engine` = 'chatgpt' (gpt-bridge) or '' (API key).
// ChatGPT is the owner's own server — only the owner uses it.
export async function getTextEngine(userId = null) {
  if (!(await isOwnerId(userId))) return 'default';
  return (await getSetting('text_engine')) === 'chatgpt' && (await getChatGPTConfig()) ? 'chatgpt' : 'default';
}

// Returns null when no engine is available (caller falls back to Google Translate).
export async function getLLM(userId = null) {
  const base = await getKeyLLM(userId);
  if ((await getTextEngine(userId)) !== 'chatgpt') return base;
  const cfg = await getChatGPTConfig();
  return {
    name: 'chatgpt',
    ask: async (system, text) => {
      try {
        return await askChatGPT(cfg, system, text);
      } catch (e) {
        if (!base) throw e;
        console.error('ChatGPT failed, fallback to', base.name, e.message ?? e);
        return base.ask(system, text);
      }
    },
  };
}
