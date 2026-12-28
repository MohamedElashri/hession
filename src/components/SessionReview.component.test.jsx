import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { api } from '../api.js';
import SessionReview from './SessionReview.jsx';

vi.mock('../api.js', () => ({ api: vi.fn() }));

const session = {
  id: 8, title: 'Build fixes', agent: 'codex', host: 'buildbox', model: 'gpt-5',
  cwd: '/work/service/packages/build-scripts', project: 'buildbox:/work/service', branch: 'fix-ci', tags: ['ci'],
};
const note = 'The tests were flaky.\n\nRun the CI job again after updating the fixture.';
const githubLink = 'https://github.com/acme/service/pull/42';
const gitlabLink = 'https://gitlab.example.test/acme/platform/build/-/merge_requests/8';

let review;
beforeEach(() => {
  review = { note, archived: false, links: [githubLink, gitlabLink], token: 'revision-1' };
  api.mockReset();
  api.mockImplementation(async (command, args) => {
    if (command === 'get_session_review') return review;
    if (command === 'open_session_work_link') return;
    if (command !== 'edit_session_review') throw new Error(`Unexpected call to ${command}`);
    const { edit } = args;
    review = { ...review, token: 'revision-2' };
    if (edit.action === 'note') review.note = edit.note.trim();
    if (edit.action === 'add_link') review.links = [...review.links, edit.url];
    if (edit.action === 'remove_link') review.links = review.links.filter(url => url !== edit.url);
    if (edit.action === 'archive') review.archived = edit.archived;
    return review;
  });
});

function mount() {
  const handlers = { onClose: vi.fn(), onChange: vi.fn(), onFind: vi.fn(), onUseNote: vi.fn(), onChangeTags: vi.fn() };
  render(<SessionReview session={session} {...handlers}/>);
  return handlers;
}

test('reads the saved note as text and edits only on request', async () => {
  const user = userEvent.setup();
  const handlers = mount();
  expect(screen.getByRole('dialog', { name: 'Session details' })).toBeTruthy();
  expect((await screen.findByText('The tests were flaky.', { exact: false })).textContent).toBe(note);
  expect(screen.queryByRole('textbox', { name: 'Note' })).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Use note in handoff' }));
  expect(handlers.onUseNote).toHaveBeenCalledWith(note);

  await user.click(screen.getByRole('button', { name: 'Edit note' }));
  let editor = screen.getByRole('textbox', { name: 'Note' });
  expect(editor.value).toBe(note);
  expect(document.activeElement).toBe(editor);
  await user.clear(editor);
  await user.type(editor, 'Discard this.');
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit note' })));
  expect(api.mock.calls.map(([command]) => command)).toEqual(['get_session_review']);

  await user.click(screen.getByRole('button', { name: 'Edit note' }));
  editor = screen.getByRole('textbox', { name: 'Note' });
  await user.clear(editor);
  await user.type(editor, 'Check the fixture first.');
  review = { ...review, token: 'revision-after-import' };
  api.mockRejectedValueOnce(new Error('Session details changed. Reload them before saving.'));
  await user.click(screen.getByRole('button', { name: 'Save note' }));
  await user.click(await screen.findByRole('button', { name: 'Reload session details' }));
  expect((await screen.findByRole('textbox', { name: 'Note' })).value).toBe('Check the fixture first.');
  await user.click(screen.getByRole('button', { name: 'Save note' }));
  await screen.findByText('Session note saved.');
  expect(screen.getByText('Check the fixture first.')).toBeTruthy();
  expect(api).toHaveBeenCalledWith('edit_session_review', {
    id: 8, token: 'revision-after-import', edit: { action: 'note', note: 'Check the fixture first.' },
  });
});

test('labels recorded work links while actions continue to use their full URLs', async () => {
  const user = userEvent.setup();
  const handlers = mount();
  const github = await screen.findByRole('button', { name: 'Open acme/service PR #42 in browser' });
  expect(github.title).toBe(githubLink);
  expect(screen.queryByRole('textbox', { name: 'PR or issue URL' })).toBeNull();
  await user.click(github);
  expect(api).toHaveBeenCalledWith('open_session_work_link', { id: 8, url: githubLink });
  await user.click(screen.getByRole('button', { name: 'Find sessions linked to acme/platform/build MR #8' }));
  expect(handlers.onFind).toHaveBeenCalledWith(gitlabLink);

  await user.click(screen.getByRole('button', { name: 'Add link' }));
  const editor = screen.getByRole('textbox', { name: 'PR or issue URL' });
  await user.type(editor, 'https://github.com/acme/service/issues/003');
  await user.click(screen.getByRole('button', { name: 'Add link' }));
  await screen.findByRole('button', { name: 'Open acme/service issue #3 in browser' });
  expect(screen.queryByRole('textbox', { name: 'PR or issue URL' })).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Remove link acme/service PR #42' }));
  await screen.findByText('Work link removed.');
  expect(api).toHaveBeenCalledWith('edit_session_review', {
    id: 8, token: 'revision-2', edit: { action: 'remove_link', url: githubLink },
  });
});

test('groups metadata and tags and keeps archive and restore available', async () => {
  const user = userEvent.setup();
  const handlers = mount();
  handlers.onChangeTags.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  for (const label of ['Agent', 'Model', 'Workspace', 'Branch', 'Host', 'Working directory']) {
    expect(screen.getByText(label)).toBeTruthy();
  }
  expect(screen.getByText(session.cwd)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Copy working directory' }));
  await screen.findByText('Path copied.');
  expect(await navigator.clipboard.readText()).toBe(session.cwd);

  await user.click(screen.getByRole('button', { name: 'Add tag' }));
  await user.type(screen.getByRole('textbox', { name: 'New session tag' }), 'regression');
  await user.click(screen.getByRole('button', { name: 'Add tag' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Could not save tags. Try again.');
  expect(screen.getByRole('textbox', { name: 'New session tag' }).value).toBe('regression');
  await user.click(screen.getByRole('button', { name: 'Add tag' }));
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'New session tag' })).toBeNull());
  expect(handlers.onChangeTags).toHaveBeenCalledWith(['ci', 'regression']);

  await user.click(screen.getByRole('button', { name: 'Archive session' }));
  const restore = await screen.findByRole('button', { name: 'Restore session' });
  expect(handlers.onChange).toHaveBeenCalledWith(8, 'archive', expect.objectContaining({ archived: true }));
  await user.click(restore);
  await screen.findByRole('button', { name: 'Archive session' });
  expect(handlers.onChange).toHaveBeenCalledWith(8, 'archive', expect.objectContaining({ archived: false }));
});

test('shows why a tag was rejected and keeps the entered tag available to edit', async () => {
  const user = userEvent.setup();
  const handlers = mount();
  handlers.onChangeTags.mockRejectedValueOnce(new Error('Use at most 50 tags per session'));

  await user.click(screen.getByRole('button', { name: 'Add tag' }));
  const editor = screen.getByRole('textbox', { name: 'New session tag' });
  await user.type(editor, 'frontend');
  await user.click(screen.getByRole('button', { name: 'Add tag' }));

  expect((await screen.findByRole('alert')).textContent).toBe('Use at most 50 tags per session');
  expect(editor.value).toBe('frontend');
});
