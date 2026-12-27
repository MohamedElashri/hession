export const ARCHIVE_LABELS = {
  active: 'Active sessions',
  all: 'Include archived',
  archived: 'Archived only',
};

// Used for search intent and immediate feedback. Native storage and opening
// validate the canonical URL independently.
export function normalizeWorkLink(value) {
  const input = value.trim();
  if (input.length > 2048 || /[\s\p{Cc}]/u.test(input)) return null;
  const match = input.match(/^https:\/\/([a-z0-9.-]+)((?:\/[a-z0-9_.-]+){2,})\/([0-9]{1,20})\/?(?:[?#].*)?$/i);
  if (!match) return null;
  const [, domain, path, number] = match;
  const host = domain.toLowerCase();
  if (!host.includes('.') || host.length > 253 || host.split('.').some(part => !part.length || part.length > 63 || part.startsWith('-') || part.endsWith('-'))) return null;
  const segments = path.slice(1).split('/');
  if (segments.some(part => part === '.' || part === '..')) return null;
  const github = host === 'github.com' && segments.length === 3 && ['pull', 'issues'].includes(segments[2]);
  const gitlab = host !== 'github.com' && segments.length >= 4 && segments.at(-2) === '-' && ['merge_requests', 'issues'].includes(segments.at(-1));
  const id = number.replace(/^0+/, '');
  return id && (github || gitlab) ? `https://${host}${github ? path.toLowerCase() : path}/${id}` : null;
}

export function workLinkLabel(value) {
  const link = normalizeWorkLink(value);
  if (!link) return value;
  const [, , host, ...segments] = link.split('/');
  const number = segments.pop();
  const kind = segments.pop();
  if (host !== 'github.com') segments.pop();
  const label = { pull: 'PR', merge_requests: 'MR', issues: 'issue' }[kind];
  return `${segments.join('/')} ${label} #${number}`;
}
