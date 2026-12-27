// Browser preview: stands in for the Tauri runtime so the UI runs in a normal
// browser with realistic data (`make preview`, or `npm run dev`, opened in a browser).
// Responses come from fixtures.json, which the real backend generates
// (`make preview-fixtures`), or from your own library via
// `make preview-fixtures FROM=~/.hession/sessions.sqlite` (fixtures.local.json,
// git-ignored), which is preferred when present. Loaded only in development builds.
import sample from './fixtures.json';
import appPackage from '../../package.json' with { type: 'json' };
import { liveEntrySummary } from '../live-state.js';
import { storageKey } from '../brand.js';
import { normalizeWorkLink } from '../session-review.js';
import { downloadSampleHtml } from './preview-transcript.js';

// Fetched rather than imported: a real library can be tens of megabytes, more
// than Vite will transform into a module.
const local = await fetch(new URL('./fixtures.local.json', import.meta.url))
  .then((response) => (response.ok ? response.json() : null))
  .catch(() => null);
const fixtures = local ?? sample;
const transcriptExports = new Map();

const VISIBLE_CONVERSATION_KINDS = new Set([
  'message', 'text', 'user', 'assistant', 'user_message', 'agent_message',
  'task', 'user_feedback', 'user_feedback_diff', 'completion_result',
  'followup', 'plan_mode_respond', 'USER_INPUT',
]);

function quickLook({ id }) {
  const detail = fixtures.details[id];
  if (!detail) throw 'Session not found';
  const preview = (role, fromEnd) => {
    const visible = entry => entry.role === role && VISIBLE_CONVERSATION_KINDS.has(entry.kind)
      && entry.parts?.some(part => part.kind === 'text' && part.text?.trim());
    const position = fromEnd ? detail.entries.findLastIndex(visible) : detail.entries.findIndex(visible);
    if (position < 0) return null;
    const entry = detail.entries[position];
    const target = { entryId: entry.id, position };
    const parts = entry.parts.filter(part => part.kind === 'text' && part.text?.trim());
    let text = '', length = 0;
    for (const character of parts.slice(0, 16).map(part => part.text.trim()).join('\n\n')) {
      if (length === 1200) return { text, truncated: true, ...target };
      text += character;
      length++;
    }
    return { text, truncated: parts.length > 16, ...target };
  };
  return { title: detail.session.title, firstPrompt: preview('user', false), latestReply: preview('assistant', true) };
}

function branchSessions({ id, includeSubagents }) {
  const source = state.sessions.find(session => String(session.id) === String(id));
  if (!source) throw 'Session not found';
  const workspaceId = fixtures.details[id]?.session?.workspace_id;
  if (!source.branch?.trim() || workspaceId == null) return { branch: null, sessions: [], hasMore: false };
  const matches = state.sessions.filter(session => String(session.id) !== String(id)
    && fixtures.details[session.id]?.session?.workspace_id === workspaceId && session.host === source.host
    && session.branch === source.branch && (includeSubagents || !session.is_subagent) && (source.archived || !session.archived))
    .sort((a, b) => new Date(b.last_event_at || b.started_at) - new Date(a.last_event_at || a.started_at) || b.id - a.id);
  return { branch: source.branch, sessions: matches.slice(0, 12), hasMore: matches.length > 12 };
}

function recentLocal({ agent = '', project = '', since = '', limit = 50, offset = 0 }) {
  const rows = fixtures.sessions.filter(session => !session.host && !String(session.source_uri || '').startsWith('hession-sync://')
    && (!agent || session.agent === agent) && (!project || (session.project || session.cwd) === project)
    && (!since || new Date(session.last_event_at || session.started_at) >= new Date(since)))
    .sort((a, b) => new Date(b.last_event_at || b.started_at) - new Date(a.last_event_at || a.started_at) || b.id - a.id);
  const selected = rows.slice(offset, offset + limit).map(session => {
    const entries = fixtures.details[session.id]?.entries || [], latest = entries.at(-1);
    return { id: session.id, title: session.title, agent: session.agent, product: session.product,
      project: session.project || session.cwd, workspaceId: null, lastEventAt: session.last_event_at || session.started_at,
      status: 'stale', latestEvent: latest ? { id: latest.id, ordinal: latest.ordinal, position: entries.length - 1,
        kind: latest.kind, role: latest.role, summary: liveEntrySummary(latest).slice(0, 240), occurredAt: latest.occurred_at } : null };
  });
  const hasMore = offset + selected.length < rows.length;
  return { sessions: selected, hasMore, nextOffset: hasMore ? offset + limit : null, revision: { identity: 'browser-preview', revision: 0 } };
}

function sessionDelta({ sessionId, cursor, limit = 100 }) {
  const detail = fixtures.details[sessionId];
  const rows = (detail?.entries || []).map((entry, position) => ({ ...entry, position }));
  const current = { identity: 'browser-preview', epoch: 0, seq: rows.length, sessionId };
  const reset = !cursor || JSON.stringify(cursor) !== JSON.stringify(current);
  return { revision: { identity: 'browser-preview', revision: 0 }, cursor: current, reset, deleted: !detail,
    entries: reset ? rows.slice(-Math.min(100, limit)) : [], hasMore: false };
}

// Project preview uses only recorded fixture metadata and structured path arguments.
// It never inspects the browser host's filesystem or invents verified Git changes.
const recordedWorkspaceId = session => fixtures.details[session.id]?.session?.workspace_id;
function previewProjects() {
  return fixtures.projects.flatMap(project => {
    const groups = new Map();
    for (const session of fixtures.sessions) {
      if (session.project !== project.path) continue;
      const workspaceId = recordedWorkspaceId(session);
      if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0) continue;
      if (!groups.has(workspaceId)) groups.set(workspaceId, []);
      groups.get(workspaceId).push(session);
    }
    return Array.from(groups, ([workspaceId, sessions]) => ({
      workspace_id: workspaceId, project_key: `preview:${workspaceId}:${project.path}`, recorded_path: project.path,
      display_name: project.display_name, host: sessions.find(session => session.host)?.host || null,
      ambiguous_host: new Set(sessions.map(session => session.host || '')).size > 1,
      session_count: sessions.length, local_session_count: sessions.filter(session => !session.host).length,
      remote_session_count: sessions.filter(session => session.host).length, synced_session_count: 0,
    }));
  });
}
function previewProject(workspaceId) {
  const project = previewProjects().find(project => project.workspace_id === workspaceId);
  if (!project) throw 'Recorded workspace unavailable';
  return project;
}
function previewReferences(workspaceId) {
  const project = previewProject(workspaceId);
  const evidence = [], entry_positions = {};
  for (const session of fixtures.sessions.filter(session => recordedWorkspaceId(session) === workspaceId)) {
    for (const [position, entry] of (fixtures.details[session.id]?.entries || []).entries()) {
      entry_positions[entry.id] = position;
      for (const tool of entry.tools || []) {
        let args; try { args = JSON.parse(tool.arguments_json || '{}'); } catch { continue; }
        for (const key of ['file_path', 'filepath', 'path', 'target_file', 'filename']) {
          if (typeof args[key] !== 'string') continue;
          const category = /write|edit|patch|delete/i.test(tool.tool_name) ? 'reported_write_intent' : /read|view|open_file/i.test(tool.tool_name) ? 'reported_read' : 'reported_reference';
          evidence.push({ id: `${tool.id}:${key}`, reported_path: args[key], category,
            source: { session_id: session.id, entry_id: entry.id, entry_ordinal: entry.ordinal, tool_invocation_id: tool.id },
            candidate_workspace_relative_path: null, occurred_at: entry.occurred_at, agent_family: session.agent, tool_name: tool.tool_name });
        }
      }
    }
  }
  return { project, evidence, entry_positions, revision: { identity: 'browser-preview', revision: 0 } };
}
function previewPage(rows, page = { limit: 20, offset: 0 }) {
  return { rows: rows.slice(page.offset, page.offset + page.limit), has_more: rows.length > page.offset + page.limit,
    next_offset: rows.length > page.offset + page.limit ? page.offset + page.limit : null };
}
function previewActivity({ workspaceId, reportedPath, page }) {
  const result = previewReferences(workspaceId);
  const selected = result.evidence.filter(item => reportedPath == null || item.reported_path === reportedPath);
  const paged = previewPage(selected, page);
  return { ...result, evidence: paged.rows, has_more: paged.has_more, next_offset: paged.next_offset };
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const reviewStorageKey = storageKey(`preview-session-review-${fixtures.generatedAt || 'fixtures'}`);
const previewLibraryIdentity = `preview-${encodeURIComponent(fixtures.generatedAt || 'fixtures')}`;
const previewSessionNonce = id => Number(id).toString(16).padStart(32, '0');
const reviews = (() => {
  try { return new Map(JSON.parse(localStorage.getItem(reviewStorageKey) || '[]')); }
  catch { return new Map(); }
})();
const state = {
  sessions: fixtures.sessions.map((s) => ({ ...s, archived: reviews.get(String(s.id))?.archived || false })),
  hosts: (fixtures.facets.hosts || []).map((h) => ({ name: h.value, enabled: true, lastSync: fixtures.generatedAt, agents: ['claude', 'codex'] })),
  terminal: 'default',
  customPath: null,
  customArgs: null,
  optionalFeatures: { continuationEnabled: false },
};
let callbacks = 0;

function search(args) {
  const q = (args.q || '').toLowerCase();
  const workLink = normalizeWorkLink(args.q || '');
  const models = (args.model || '').split(',').filter(Boolean);
  const tools = (args.tool || '').split(',').filter(Boolean);
  let rows = state.sessions.filter((s) => {
    if (!args.includeSubagents && s.is_subagent) return false;
    const archiveScope = args.archiveScope || 'active';
    if (archiveScope === 'active' && s.archived || archiveScope === 'archived' && !s.archived) return false;
    const detail = fixtures.details[s.id];
    if (args.host === '@local' ? s.host : args.host && s.host !== args.host) return false;
    if (args.agent && s.agent !== args.agent) return false;
    if (args.project && s.project !== args.project) return false;
    if (args.branch && !String(s.branch || '').includes(args.branch)) return false;
    if (models.length && !models.includes(s.model)) return false;
    if (tools.length && !detail?.entries.some((e) => (e.tools || []).some((t) => tools.includes(t.tool_name)))) return false;
    if (args.starred === 'true' && !s.starred) return false;
    if ((args.tags || []).some((t) => !(s.tags || []).includes(t))) return false;
    if (args.since && new Date(s.last_event_at) < new Date(args.since)) return false;
    if (workLink) return Boolean(reviews.get(String(s.id))?.links.includes(workLink));
    if (q && !`${s.title} ${s.cwd} ${detail?.entries.map((e) => e.parts?.map((p) => p.text).join(' ')).join(' ')}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const time = (s) => new Date(s.last_event_at || s.started_at).getTime();
  const order = { oldest: (a, b) => time(a) - time(b), messages: (a, b) => b.entry_count - a.entry_count, longest: (a, b) => b.duration_days - a.duration_days };
  rows = rows.sort(order[args.sort] || ((a, b) => time(b) - time(a)));
  const offset = Number(args.offset || 0);
  return { sessions: rows.slice(offset, offset + Number(args.limit || 20)), total: rows.length };
}

function readReview({ id }) {
  if (!state.sessions.some(session => String(session.id) === String(id))) throw 'Session no longer available.';
  return reviews.get(String(id)) || { note: '', archived: false, links: [], token: 'preview-0' };
}

function editReview({ id, token, edit }) {
  const previous = readReview({ id });
  if (previous.token !== token) throw 'Session details changed. Reload them before saving.';
  const updated = { ...previous, token: `preview-${crypto.randomUUID()}` };
  switch (edit.action) {
    case 'note': updated.note = edit.note.trim(); break;
    case 'archive': updated.archived = edit.archived; break;
    case 'add_link': {
      const link = normalizeWorkLink(edit.url);
      if (!link) throw 'Paste a supported work link.';
      if (updated.links.includes(link)) return previous;
      if (updated.links.length >= 20) throw 'A session can have up to 20 work links. Remove one before adding another.';
      updated.links = [...updated.links, link].sort();
      break;
    }
    case 'remove_link': updated.links = updated.links.filter(link => link !== edit.url); break;
    default: throw 'Unknown session edit.';
  }
  const next = new Map(reviews).set(String(id), updated);
  localStorage.setItem(reviewStorageKey, JSON.stringify([...next]));
  reviews.set(String(id), updated);
  state.sessions.find(session => String(session.id) === String(id)).archived = updated.archived;
  return updated;
}

function searchLinkedSessions({ request }) {
  const { filters, limit, cursor } = request;
  if (!filters.workLink) throw { kind: 'preview', message: 'Developer search uses the desktop SQLite service. Choose Search options > Legacy search in this browser preview.' };
  const offset = Number(cursor || 0);
  const { sessions, total } = search({ includeSubagents: !filters.excludeSubagents, q: filters.workLink, agent: filters.agent,
    project: filters.project, host: filters.host, branch: filters.branch, since: filters.since, tags: filters.tags,
    model: (filters.models || []).join(','), tool: (filters.tools || []).join(','), starred: String(filters.starred),
    archiveScope: filters.archiveScope, offset, limit });
  return { results: sessions.map(session => ({ sessionId: session.id, title: session.title, agent: session.agent,
    project: session.project, host: session.host, activityAt: session.last_event_at, starred: session.starred,
    tags: session.tags, archived: session.archived, matchingLocations: ['work link'] })), countLowerBound: Math.min(total, offset + limit + 1),
    nextCursor: offset + limit < total ? String(offset + limit) : null };
}

function annotate({ id, starred, tags }) {
  const session = state.sessions.find((s) => String(s.id) === String(id));
  if (starred !== undefined) session.starred = starred;
  if (tags) session.tags = tags;
  fixtures.details[session.id].session = { ...fixtures.details[session.id].session, starred: session.starred, tags: session.tags };
  return { starred: session.starred, tags: session.tags };
}

function resumeInfo({ id, terminal }) {
  const chosen = terminal || state.terminal;
  const resolved = chosen === 'default' ? 'gnome-terminal' : chosen;
  const s = fixtures.details[id].session;
  const cmd = s.agent === 'codex' ? `codex resume ${s.external_id}` : `claude --resume ${s.external_id}`;
  return {
    ok: true, family: s.agent, host: s.host || null, terminal: resolved === 'custom' ? 'Custom terminal' : 'GNOME Terminal', terminalId: resolved,
    cwd: s.host ? '/home/dev' : s.cwd, cwdExists: true, cliFound: true, sourceExists: true, warnings: [],
    displayCommand: s.host ? `ssh -t ${s.host} 'cd ${s.cwd} && ${cmd}'` : `cd ${s.cwd} && ${cmd}`,
  };
}

const bookmarkStorage = storageKey(`preview-message-bookmarks:${fixtures.generatedAt}`);
function readPreviewBookmarks() {
  try { return JSON.parse(localStorage.getItem(bookmarkStorage) || '[]'); }
  catch { return []; }
}
function previewBookmarkEntry(sessionId, entryId) {
  const session = state.sessions.find(item => item.id === sessionId);
  const entries = fixtures.details[sessionId]?.entries || [];
  const position = entries.findIndex(item => item.id === entryId);
  if (!session || position < 0) throw 'The original message could not be located in the current transcript.';
  return { session, entry: entries[position], position };
}
function inspectPreviewBookmark({ sessionId, entryId }) {
  const { entry } = previewBookmarkEntry(sessionId, entryId);
  return { bookmark: readPreviewBookmarks().find(item => item.sessionId === sessionId && item.entryId === entryId) || null,
    fingerprint: `${sessionId}:${entry.id}:${entry.ordinal}` };
}
function savePreviewBookmark({ sessionId, entryId, fingerprint, label }) {
  const { session, entry } = previewBookmarkEntry(sessionId, entryId);
  const current = inspectPreviewBookmark({ sessionId, entryId });
  if (current.fingerprint !== fingerprint) throw 'This message changed. Reopen it and try again.';
  if (current.bookmark) return editPreviewBookmark({ key: current.bookmark.key, label });
  const bookmark = { key: crypto.randomUUID().replaceAll('-', ''), sessionId, entryId, label: label.trim(),
    title: session.title, agent: session.agent, host: session.host, kind: entry.kind, role: entry.role,
    excerpt: (entry.parts?.find(part => ['text', 'tool_result'].includes(part.kind) && part.text)?.text || '').slice(0, 180),
    createdAt: new Date().toISOString() };
  localStorage.setItem(bookmarkStorage, JSON.stringify([bookmark, ...readPreviewBookmarks()]));
  return bookmark;
}
function editPreviewBookmark({ key, label }) {
  const bookmarks = readPreviewBookmarks();
  const bookmark = bookmarks.find(item => item.key === key);
  if (!bookmark) throw 'This bookmark has been removed.';
  if (label != null) bookmark.label = label.trim();
  localStorage.setItem(bookmarkStorage, JSON.stringify(label == null ? bookmarks.filter(item => item.key !== key) : bookmarks));
  return label == null ? null : bookmark;
}

const handlers = {
  inspect_message_bookmark: inspectPreviewBookmark,
  save_message_bookmark: savePreviewBookmark,
  edit_message_bookmark: editPreviewBookmark,
  list_message_bookmarks: ({ cursor }) => {
    const bookmarks = readPreviewBookmarks();
    const offset = cursor ? bookmarks.findIndex(item => item.key === cursor.key) + 1 : 0;
    const items = bookmarks.slice(offset, offset + 40);
    const last = items.at(-1);
    return { items, nextCursor: offset + items.length < bookmarks.length ? { key: last.key, createdAt: last.createdAt } : null };
  },
  resolve_message_bookmark: ({ key }) => {
    const bookmark = readPreviewBookmarks().find(item => item.key === key);
    if (!bookmark) throw 'This bookmark has been removed.';
    const { sessionId, entryId } = bookmark;
    return { sessionId, entryId, position: previewBookmarkEntry(sessionId, entryId).position };
  },
  recent_local_sessions: recentLocal,
  session_delta: sessionDelta,
  get_optional_features: () => ({ ...state.optionalFeatures }),
  set_continuation_enabled: ({ enabled }) => { state.optionalFeatures.continuationEnabled = !!enabled; return { ...state.optionalFeatures }; },
  get_device_sync_settings: () => ({ enabled: false, configured: false, relayUrl: '', deviceName: '', scope: [], workspaces: fixtures.projects.map(project => ({ path: project.path, count: project.sessions || 0 })), status: { running: false, phase: 'disabled', uploaded: 0, downloaded: 0 } }),
  preview_device_sync: ({ workspaces }) => {
    const selected = state.sessions.filter(session => workspaces.includes(session.project || session.cwd));
    return { sessions: selected.length, entries: selected.reduce((sum, session) => sum + (session.entry_count || 0), 0), estimatedBytes: selected.length * 4096 };
  },
  test_device_sync_relay: () => Promise.reject('Relay connections are disabled in the browser preview. Use the desktop app to configure private sync.'),
  setup_device_sync: () => Promise.reject('Library creation is disabled in the browser preview.'),
  join_device_sync: () => Promise.reject('Device pairing is disabled in the browser preview.'),
  get_continuation_info: ({ id, target, cwd, note, includeTools }) => {
    if (!state.optionalFeatures.continuationEnabled) throw 'Enable cross-harness continuation in Settings first.';
    const detail = fixtures.details[id];
    if (!detail) throw 'Session not found';
    const session = detail.session;
    const text = detail.entries.filter(entry => ['user', 'assistant'].includes(entry.role))
      .slice(-12).map(entry => `${entry.role}: ${(entry.parts || []).filter(part => part.kind === 'text').map(part => part.text).join('\n')}`).join('\n\n');
    return {
      source: { id, family: session.agent, title: session.title, cwd: session.cwd, host: session.host, importedAt: fixtures.generatedAt },
      workspace: { path: cwd || session.cwd, exists: true, repositoryRoot: cwd || session.cwd, branch: session.branch || 'main', commit: 'preview', dirty: false, status: '' },
      target, checkpoint: 'browser-preview', content: `# Hession handoff preview\n\n${note || ''}\n\n${text}`,
      omissions: ['Images, private reasoning, permissions, and running processes are omitted.', ...(includeTools ? ['This browser preview does not include tool payloads.'] : ['Tool inputs and outputs are excluded.'])],
      warnings: ['Browser preview: launching real harnesses is disabled.'], cliFound: true, cliVersion: 'preview', canLaunch: false,
      nativeConversionAvailable: false, providerNotice: 'The selected harness may send the reviewed context to its model provider when launched in the desktop app.',
    };
  },
  launch_continuation: () => Promise.reject('Launching a harness is disabled in the browser preview.'),
  list_continuation_packages: () => ({ packages: [] }),
  cleanup_continuation_packages: () => ({ removed: 0 }),
  get_agents: () => fixtures.agents,
  get_projects: () => fixtures.projects,
  project_catalog: ({ page, projectFilter }) => {
    const all = previewProjects().filter(project => !projectFilter || `${project.recorded_path} ${project.display_name}`.toLowerCase().includes(projectFilter.toLowerCase()));
    const paged = previewPage(all, page); return { projects: paged.rows, has_more: paged.has_more, next_offset: paged.next_offset };
  },
  project_activity: previewActivity,
  file_history: previewActivity,
  project_files: ({ workspaceId, filenameFilter, page }) => {
    const data = previewReferences(workspaceId), files = new Map(), seen = new Set();
    for (const item of data.evidence) {
      const key = `${item.source.session_id}:${item.source.entry_id}:${item.source.tool_invocation_id}:${item.reported_path}:${item.category}`;
      if (seen.has(key) || filenameFilter && !item.reported_path.toLowerCase().includes(filenameFilter.toLowerCase())) continue;
      seen.add(key);
      const file = files.get(item.reported_path) || { reported_path: item.reported_path, reported_read_count: 0, reported_write_intent_count: 0, reported_reference_count: 0, sessions: new Set() };
      file[`${item.category}_count`]++; file.sessions.add(item.source.session_id); files.set(item.reported_path, file);
    }
    const paged = previewPage([...files.values()].map(file => ({ ...file, session_count: file.sessions.size })), page);
    return { project: data.project, files: paged.rows, has_more: paged.has_more, next_offset: paged.next_offset };
  },
  recorded_git: ({ workspaceId, page }) => {
    previewProject(workspaceId);
    const contexts = fixtures.sessions.filter(session => recordedWorkspaceId(session) === workspaceId && session.branch).map(session => ({ context_id: session.id, branch: session.branch, commit_sha: null, observed_at: null, source: { session_id: session.id, entry_id: null } }));
    const paged = previewPage(contexts, page); return { contexts: paged.rows, entry_positions: {}, has_more: paged.has_more, next_offset: paged.next_offset };
  },
  inspect_git: () => Promise.reject('Local Git inspection is available only in the desktop app.'),
  get_stats: () => fixtures.stats,
  get_facets: () => ({ ...fixtures.facets, tags: [...new Set(state.sessions.flatMap((s) => s.tags || []))].sort() }),
  get_sync_checkpoints: () => fixtures.checkpoints,
  get_sync_status: () => ({ running: false, phase: 'complete', filesDone: 0, filesTotal: 0, errors: [] }),
  start_sync: () => ({ running: false, phase: 'complete', filesDone: 12, filesTotal: 12, errors: [] }),
  stop_sync: () => true,
  search_sessions: search,
  get_recently_opened_sessions: ({ sessions }) => ({ sessions: sessions.flatMap(({ id, libraryIdentity, nonce }) => {
    if (libraryIdentity !== previewLibraryIdentity || nonce !== previewSessionNonce(id)) return [];
    const session = state.sessions.find(item => item.id === id && !item.archived && !item.is_subagent);
    return session ? [{ id, title: session.title, cwd: session.cwd, project: session.project }] : [];
  }) }),
  get_session_quick_look: quickLook,
  get_branch_sessions: branchSessions,
  developer_search: searchLinkedSessions,
  get_session: ({ id, limit = '500', page = '1' }) => {
    const detail = fixtures.details[id];
    if (!detail) throw 'Session not found';
    const size = Number(limit);
    const total = detail.entries.length;
    const lastPage = Math.max(1, Math.ceil(total / size));
    const current = page === 'last' ? lastPage : Math.min(lastPage, Math.max(1, Number(page) || 1));
    const offset = (current - 1) * size;
    const readToken = `s1:${previewLibraryIdentity}:0:0:${id}:${previewSessionNonce(id)}:0::0:reading2:page:${current}:limit:${size}`;
    return { ...detail, readToken, entries: detail.entries.slice(offset, offset + size), offset, limit: size, total };
  },
  search_session_entries: ({ id, q, limit = '20', offset = '0' }) => {
    const detail = fixtures.details[id];
    if (!detail) throw 'Session not found';
    const terms = [...new Set(q.toLowerCase().match(/[\p{L}\p{N}_]+/gu) || [])];
    const entries = detail.entries.flatMap((entry, position) => {
      const text = entry.search_text || '';
      if (!(terms.length ? terms.some(term => text.toLowerCase().includes(term)) : text.includes(q.trim()))) return [];
      return [{ ...entry, position, excerpt: text.slice(0, 600) }];
    });
    return { entries: entries.slice(Number(offset), Number(offset) + Number(limit)), total: entries.length };
  },
  update_session_annotations: annotate,
  get_session_review: readReview,
  edit_session_review: editReview,
  open_session_work_link: ({ id, url }) => {
    const link = normalizeWorkLink(url);
    if (!link || !readReview({ id }).links.includes(link)) throw 'This work link is no longer attached to the session.';
    window.open(link, '_blank', 'noopener,noreferrer');
    return null;
  },
  get_analytics: () => fixtures.analytics,
  refresh_analytics: () => ({ ok: true }),
  get_pricing_status: () => fixtures.pricingStatus,
  get_pricing_overrides: () => fixtures.pricingOverrides,
  sync_pricing: () => Promise.reject('Price download is disabled in the preview.'),
  list_terminals: () => ({ customPath: state.customPath, customArgs: state.customArgs, terminals: [{ id: 'default', label: 'Default terminal (automatic)', available: true }, ...(state.customPath ? [{ id: 'custom', label: 'Custom terminal', available: true }] : []), { id: 'gnome-terminal', label: 'GNOME Terminal', available: true }, { id: 'kitty', label: 'Kitty', available: false }], defaultId: 'gnome-terminal', saved: state.terminal }),
  set_terminal_preference: ({ terminal, customPath, customArgs }) => { state.terminal = terminal; if (customPath !== undefined) state.customPath = customPath; if (customArgs !== undefined) state.customArgs = customArgs; return { ok: true }; },
  'plugin:dialog|open': () => '/opt/my terminal/bin/terminal',
  get_resume_info: resumeInfo,
  'plugin:dialog|save': ({ options }) => {
    if (options.filters?.[0]?.extensions?.includes('html')) return options.defaultPath;
    throw 'This export format is available in the desktop app.';
  },
  begin_export: ({ jobId }) => { transcriptExports.set(jobId, false); },
  cancel_export: ({ jobId }) => {
    if (!transcriptExports.has(jobId)) return false;
    transcriptExports.set(jobId, true);
    return true;
  },
  finish_export: ({ jobId }) => { transcriptExports.delete(jobId); },
  export_sessions: ({ jobId, id, scope, path, format, includeToolBodies }) => {
    if (transcriptExports.get(jobId) !== false) throw 'Export stopped.';
    if (format !== 'html' || scope !== 'session') throw 'Only single-session HTML export is available in this preview.';
    if (local) throw 'Open Hession desktop to export personal history with redaction.';
    if (!fixtures.details[id]) throw 'Session not found.';
    downloadSampleHtml(fixtures.details[id], path, includeToolBodies);
    transcriptExports.delete(jobId);
    return { sessions: 1, path };
  },
  resume_session: () => ({ ok: false, message: 'Resuming is disabled in the browser preview.' }),
  open_in_editor: () => Promise.reject('Opening VS Code is disabled in the browser preview.'),
  app_version: () => ({ name: 'Hession', version: appPackage.version, supported: true, needsAuthorization: false }),
  'plugin:updater|check': async () => {
    await delay(600);
    const [major, minor, patch] = appPackage.version.split('.').map(Number);
    return { rid: 1, currentVersion: appPackage.version, version: `${major}.${minor}.${patch + 1}`, date: new Date().toISOString(),
      body: '### Features\n- Signed updates directly in Hession.\n- Download progress and restart when you’re ready.\n\n### Fixes\n- Update state is kept when you close this dialog.' };
  },
  'plugin:updater|download': async ({ onEvent }) => {
    onEvent.onmessage({ event: 'Started', data: { contentLength: 25 * 1048576 } });
    for (let step = 0; step < 10; step++) {
      await delay(200);
      onEvent.onmessage({ event: 'Progress', data: { chunkLength: 2.5 * 1048576 } });
    }
    onEvent.onmessage({ event: 'Finished' });
    await delay(400);
    return 2;
  },
  'plugin:updater|install': () => delay(700),
  'plugin:resources|close': () => null,
  restart_after_update: () => Promise.reject('This is a browser preview. No update was installed; restart is available in the desktop app.'),
  open_release_page: () => Promise.reject('Opening the browser is disabled in the preview.'),
  get_remote_hosts: () => ({ hosts: state.hosts, suggestions: [{ name: 'staging', source: 'vscode' }, { name: 'ci-runner', source: 'ssh-config' }], tools: { ssh: true, rsync: true } }),
  set_remote_hosts: ({ hosts }) => { state.hosts = hosts.map((h) => ({ ...h, lastSync: null, agents: [], ...state.hosts.find((x) => x.name === h.name), enabled: h.enabled })); return { ok: true }; },
  test_remote_host: async ({ name }) => { await delay(700); return { ok: true, home: `/home/${name}`, rsync: true, agents: ['claude'] }; },
  preview_saved_data: () => ({ sessions: state.sessions.length, entries: fixtures.stats.entries, tools: 14, totalSessions: state.sessions.length, databaseBytes: 2_400_000, databasePath: '~/.hession/sessions.sqlite', token: 'preview', options: { agents: [], workspaces: [], tags: [] } }),
  'plugin:event|listen': () => callbacks++,
  'plugin:event|unlisten': () => null,
};

window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };

window.__TAURI_INTERNALS__ = {
  isPreview: true,
  metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
  transformCallback: () => ++callbacks,
  async invoke(command, args = {}) {
    await delay(60);
    const handler = handlers[command];
    if (!handler) throw `${command} is not available in the browser preview.`;
    return handler(args);
  },
};
console.info(`[preview] Mock IPC with ${local ? 'your library' : 'sample data'} from`, fixtures.generatedAt);
