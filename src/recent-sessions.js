import { storageKey } from './brand.js';

const RECENT_SESSION_LIMIT = 12;

const KEY = storageKey('opened-sessions');
const MAX_SAVED_BYTES = 4096;

function isRecentSession(value) {
  return Number.isSafeInteger(value?.id) && value.id > 0
    && typeof value.libraryIdentity === 'string' && /^[a-z0-9_.%-]{1,128}$/i.test(value.libraryIdentity)
    && typeof value.nonce === 'string' && /^[a-f0-9]{32}$/.test(value.nonce);
}

function read(storage) {
  const raw = storage.getItem(KEY);
  if (!raw || raw.length > MAX_SAVED_BYTES) return [];
  const values = JSON.parse(raw);
  if (!Array.isArray(values)) return [];
  const sessions = new Map();
  for (const value of values) {
    if (isRecentSession(value) && !sessions.has(value.id)) {
      sessions.set(value.id, { id: value.id, libraryIdentity: value.libraryIdentity, nonce: value.nonce });
      if (sessions.size === RECENT_SESSION_LIMIT) break;
    }
  }
  return [...sessions.values()];
}

export function readRecentlyOpenedSessions() {
  try { return read(localStorage); }
  catch { return []; }
}

export function rememberOpenedSession(sessionId, readToken) {
  const id = Number(sessionId);
  if (typeof readToken !== 'string' || readToken.length > 512) return;
  const [version, libraryIdentity, , , tokenId, nonce] = readToken.split(':', 6);
  const session = { id, libraryIdentity, nonce };
  // The nonce distinguishes a new session that reuses a deleted row's ID.
  if (version !== 's1' || tokenId !== String(id) || !isRecentSession(session)) return;
  const earlier = readRecentlyOpenedSessions()
    .filter(item => item.libraryIdentity === libraryIdentity && item.id !== id);
  try { localStorage.setItem(KEY, JSON.stringify([session, ...earlier].slice(0, RECENT_SESSION_LIMIT))); }
  catch { /* The palette can still search the library when storage is unavailable. */ }
}
