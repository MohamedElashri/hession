import { storageKey } from './brand.js';

const LIMIT = 20;
const KEY = storageKey('reading-positions');

export function isTranscriptView(value) {
  return ['conversation', 'prompts', 'log'].includes(value);
}

function scopeOf(readToken) {
  const fields = readToken?.split(':', 6);
  // Keep the library and session identity, without the changing history revision.
  return fields?.length === 6 && fields[0] === 's1' ? fields.slice(1).join(':') : null;
}

export function createReadingPositions() {
  let storage;
  const positions = new Map();
  try {
    storage = globalThis.localStorage;
    const raw = storage?.getItem(KEY);
    const saved = raw && raw.length < 32768 ? JSON.parse(raw) : [];
    if (Array.isArray(saved)) {
      for (const [id, position] of saved.filter(Array.isArray).slice(-LIMIT)) {
        if (typeof id === 'string' && /^\d+$/.test(id) &&
          Number.isSafeInteger(position?.page) && position.page > 0 &&
          (position.entryId === null || Number.isSafeInteger(position.entryId)) &&
          (position.scope === null || typeof position.scope === 'string') &&
          Number.isFinite(position.top) && isTranscriptView(position.view)) {
          positions.set(id, position);
        }
      }
    }
  } catch { /* Keep reading positions in memory if storage is unavailable. */ }

  return {
    get(sessionId) { return positions.get(sessionId) || null; },
    remember(sessionId, position) {
      positions.delete(sessionId);
      positions.set(sessionId, position);
      if (positions.size > LIMIT) positions.delete(positions.keys().next().value);
      try { storage?.setItem(KEY, JSON.stringify([...positions])); } catch { /* In-memory position still applies. */ }
    },
  };
}

export function captureReadingPosition(transcript, page, view, readToken) {
  const viewport = transcript.getBoundingClientRect();
  if (!viewport.height) return null;
  const position = { page, view, scope: scopeOf(readToken), entryId: null, top: 0 };
  for (const node of transcript.querySelectorAll('[data-reading-entry]')) {
    const rect = node.getBoundingClientRect();
    if (!rect.height) continue;
    position.entryId = Number(node.dataset.readingEntry);
    position.top = Math.max(1 - rect.height, rect.top - viewport.top);
    if (rect.bottom > viewport.top) break;
  }
  return position;
}

export function restoreReadingPosition(transcript, position, page, view, readToken) {
  transcript.scrollTop = 0;
  if (position.page !== page || position.scope !== scopeOf(readToken) || position.entryId === null) return;
  const entry = transcript.querySelector(`[data-reading-entry="${position.entryId}"]`);
  if (!entry) return;
  const rect = entry.getBoundingClientRect();
  const top = view === position.view ? Math.max(1 - rect.height, position.top) : 0;
  transcript.scrollTop = Math.max(0, rect.top - transcript.getBoundingClientRect().top - top);
}
