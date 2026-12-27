# User guide

For installation, see [Install](../README.md#install).

[Search](#find-and-read-sessions) · [Keyboard](#keyboard-navigation) ·
[Private sync](#private-device-sync) · [Continuation](#cross-harness-continuation) ·
[Privacy](#security-and-privacy) · [CLI/MCP](#terminal-commands-and-read-only-mcp) ·
[Troubleshooting](#troubleshooting)

## Import histories

**Refresh histories** imports new and changed local/SSH sessions. It also runs at
startup unless disabled under **Settings → History refresh**. Its menu offers a per-agent refresh
and **Full rescan**. Stopping keeps completed imports; original files are unchanged.
Local histories import before SSH transfers start. Up to two remote hosts refresh
at once; unavailable hosts retain their last successful mirror.

An empty session list shows **Checking histories** during a startup or manual
refresh. After an empty scan, use **Review history sources** to check local
stores or **Add an SSH host** to configure remote history. If the library read
fails, choose **Retry loading sessions**. The last successful results stay
visible when they match the current search and filters. The sidebar reports
failed sources and SSH hosts beside the refresh controls.

Hession also indexes **local** changes automatically while its desktop window is
open. Pause or resume it in the sidebar or **Settings → History refresh**. This
preference is saved on this computer; an existing startup-refresh opt-out also
disables automatic indexing until you explicitly resume it. Settings shows the
source roots, unavailable stores, last successful import, and recent errors.
Stores for agents you have not installed can be absent. No operating-system
daemon is installed. SSH mirrors and private device transfers keep their separate
explicit refresh/sync actions.

Claude Code and Codex append complete JSONL lines without rebuilding earlier
entries. Incomplete final lines wait for completion; malformed complete lines
preserve the previous import and report an error. Replaced or rewritten files and
other adapters use a safe rebuild. Deleted saved histories stay excluded from
automatic imports; **Refresh histories** or **Full rescan** can import native
sources again. Removing saved history never deletes native agent files.

To add a remote machine, open **Settings > Remote hosts**, select an SSH suggestion
or enter an alias or `user@host`, then **Test** and refresh. Both machines need
`rsync`; this computer needs `ssh` and a login that works without prompts:

```sh
ssh -o BatchMode=yes <host> true
```

Your SSH configuration is respected. Uncheck a host to pause imports. Copied
history stays available while a host is offline or removes its original files.

## Find and read sessions

- Use **Search sessions** for a text query, **Starred** to see starred sessions,
  or **Filters** to narrow by host, agent, workspace, date, model, branch, tool,
  or session visibility. Remove individual filters using the chips below search.
- **Developer search** uses AND between words, quoted phrases, uppercase OR,
  and `-exclusions`. Filters include `agent:`, `project:`, `file:`, `tool:`,
  `branch:`, `host:`, `after:`, `before:` and `has:errors`. Quote field values
  with spaces. Dates use `YYYY-MM-DD` in UTC: after includes the date; before
  excludes it. Code such as `C++`, `foo::bar`, and paths keeps its punctuation.
  Query syntax errors identify their byte position. Parenthesized groups and
  regexes are unsupported.
- Developer results rank by relevance. Choose **Sessions** to find words across
  a session, or **Messages** to require text terms in the same entry. Message
  results lead with the highlighted excerpt and identify its source when
  available. Open a result to jump to its matching entry in **Full log**.
  The opened message is marked in the results. Metadata-only matches open
  the session. Filters, stars, and tags still apply.
- Use **Back to session** from **Files and Git**, or **Browse sessions** from a
  narrow reader, to restore your search page, scroll position, and focused
  result. If the library changes between pages, use **Restart search** for
  fresh results.
- Choose **Search options > Legacy search** for prefix and any-word matching over
  transcripts, titles, and workspace paths, with its existing sort choices.
  It is also available in the browser preview; developer search needs the
  desktop SQLite service. **Search options > Query syntax** provides help.
- Background sessions (including Codex approval reviews and Claude/OpenCode
  subagents) are hidden from the session list and its searches by default. Turn on
  **Show subagents** under **Filters** to include them. Their transcripts are kept;
  full-library exports still include all sessions.
- Use the conversation's search button or **Cmd/Ctrl+F** to search the complete
  session, including tool inputs and output. Open a result to jump to it in
  **Full log**. Escape closes the search.
- **Conversation** groups prompts, replies, and tools. Expand tool calls,
  thinking, pasted context, and long messages as needed. Your messages have a
  tinted **You** card and replies have an **Agent** marker. Expand the tool
  activity summary to see completed calls in order. Failed calls and other
  recorded outcomes have their own cards.
- Tool cards separate **Command** or **Code**, **All arguments**, and **Output**.
  **Wrap lines** switches between wrapped lines and horizontal scrolling. **Copy**
  copies the complete panel text, including text outside a large-content preview.
  **Show all** reveals the rest inside a scrollable panel; **Show preview** folds
  it again. Full log and expanded Live events use the same controls.
- Tool panels highlight shell commands, code with a recorded language, JSON, and
  unified diffs. Use the language menu beside **Wrap lines** to select a language
  or **Plain text**. Fenced Markdown code uses its language tag. Plain logs stay
  uncolored; large blocks and unusually long lines use plain text to keep reading
  responsive. Highlighting runs locally and preserves the exact text used by Copy.
- **Prompts** lists prompts on the current page. **Full log** includes events
  and role filters. Long histories use pages of 100 entries. Use **First** to
  return to the start, **Jump to latest** to reach the newest entry, or enter
  a page number and choose **Go**.
- When you reopen a recently read session, Hession returns to the last page
  and visible message it can still find. If the message was removed, reading
  starts at the top of the available page. Choosing a transcript tab sets
  your preferred view. Opening a source message in **Full log** is temporary.
- Hession uses the title recorded by the agent when one is available. For
  sessions without a recorded title, it uses the first prompt. Codex histories
  from SSH hosts use names from the mirrored session index.
- Star a session above the transcript or add tags via **More > Session details**.
  Multiple selected tags require every tag. Use **More > Export this session**
  or the download button above the list to export as Markdown or JSON,
  optionally with statistics. Filtered transcript exports
  use Legacy search; developer queries support selected-session or whole-library
  exports until shared project export selection is available.
- Choose **Resume** to review where the session will reopen. **Options** lets
  you choose a terminal or copy the exact command. **Resume in terminal**
  launches the original agent session.

### Return to a search or message

- **Saved searches** stores the query, search mode, sorting, and filters on this
  device. Open it from **Search options** or the command palette. Run a saved
  search by name, or edit its name and optionally replace its filters with the
  current search. Each run searches the current library.
- Press **Space** on a focused session result, or choose its **Quick Look**
  button, to see the first recorded prompt and latest recorded agent reply.
  **Escape** closes the preview and returns focus to the result. Choose
  **Open session** to open the full transcript.
- In an open session, choose **More > Catch up** or use **Catch up** in the
  Conversation toolbar to read the first recorded prompt and latest recorded
  agent reply together. Each **Open in Full log** button jumps to its original
  message. If the transcript changes before you jump, reopen **Catch up** for
  an updated preview.
- Use the bookmark icon beside a message and optionally give it a label.
  **Message bookmarks** in the sidebar and command palette opens the saved
  list. Select a bookmark to jump to its message in **Full log**. You can edit
  or remove a bookmark from the list even if a source rewrite removed its
  original message.

### Organize sessions

- Open **More > Session details** to read the saved note, browse linked work,
  manage tags, or copy the recorded path. Choose **Add note** or **Edit note**
  to make changes, then **Save note**.
- Choose **Add link** to attach a GitHub pull request or issue, or a GitLab
  merge request or issue. Select the saved link by its repository and number
  to open it in your browser. Paste the original HTTPS URL into session search
  or use the link's search button to find sessions with that attachment.
- If continuation is enabled, **Use note in handoff** puts your note into the
  editable handoff preview for review.
- **Archive session** at the bottom of the dialog removes the session from the default list. Use
  **Filters > Session visibility** to include archived sessions or view only archived
  sessions. Open an archived session and choose **Restore session** to return
  it to the active list.
- Select the recorded branch below a session title to find other sessions on
  that branch in the same recorded workspace. Matching uses the recorded
  workspace identity, so worktrees and SSH hosts with similar paths remain
  distinct.

Session notes, work links, archive status, and message bookmarks are local
library metadata included in SQLite backups. Private device sync transfers
the session history and its supported metadata as described in
[Private device sync](#private-device-sync).

### Export a transcript as offline HTML

Choose **More > Export this session** and set **Format** to **Offline HTML**. The
file opens directly in a browser and masks common secret patterns and absolute
paths. It includes prompts and replies by default. Select **Include tool
commands, arguments and output** to include collapsible tool activity. Review
the file before sharing it because it contains transcript text. Choose a new
filename to save a second export.

## Live local activity

**Live** passively shows locally recorded sessions and their latest events. Filter
by agent, project, or the last 15 minutes; choose **All recorded activity** for
older histories. **Recently updated**, **Quiet**, **May be stale**, and
**Unavailable** describe recorded evidence. They do not prove an agent process
is running, blocked, awaiting approval, or finished. SSH histories stay in the
normal library and update through manual history refresh.

Select a session to read its live event window. Earlier tool calls update in
place when their recorded results arrive. Source rewrites replace the window
with a bounded tail, close expanded cards, and display a notice. Ordinary late
updates preserve expanded cards. Collapsed previews show conversation text or
event metadata; expand a card to inspect other recorded content. Open **Full history** to read the
complete indexed transcript or jump to an event's actual row position.

Following starts off. Choose **Follow latest events** to scroll with new events;
scrolling away turns following off. A new-event button offers a one-time jump
without enabling following. **Pause live updates** pauses this reader only;
automatic indexing is unchanged. **Pause automatic indexing** separately changes
the existing indexing preference. Indexing errors and recovery polling appear
in the Live header.

Each delta contains at most 100 events. The reader retains at most 300 events
and approximately 4 MiB of serialized content; older events remain available in
full history. Polling and local change notifications are coalesced, so rapid
updates do not queue unlimited requests. Live requires the desktop SQLite
service; browser preview shows recorded sample data and does not monitor native stores.

## Focus mode and panel sizes

Open a conversation and choose **Focus mode** above it, or press
**Cmd/Ctrl+Shift+F**. Navigation, the session list, filters, session details, and
view controls collapse around the conversation. **Exit focus** or **Escape**
restores your layout. Transcript pagination and conversation search remain
available. Focus mode keeps your current transcript page and scroll position.

Choose **More > Reading layout** to hide individual panels and bars,
change navigation/list/reading widths, or use all available reading width. Drag
the dividers beside navigation and the session list to resize them. Focus a
divider with Tab and use **Left/Right** for 10 px steps, **Shift+Left/Right** for
50 px, or **Home/End** for the minimum/maximum. Double-click a divider to restore
its default width. **Reset layout** restores all defaults.

Panel sizes and visibility are saved on this computer. Focus mode starts off
when you reopen Hession. On narrow windows, selecting a session opens its
conversation; **Browse sessions** returns to the list.

## Keyboard navigation

Open **Commands** in the sidebar or press **Cmd+K** on macOS / **Ctrl+K** on Linux.
With the search field empty, the palette puts up to 12 recently opened
sessions first. Type to find commands, indexed sessions, and workspaces. Session search is
debounced and returns up to 12 sessions; workspace matches are limited to 12.
Use ↑/↓, Home/End and Enter to choose a result. Escape closes the palette and
restores your previous focus. Unavailable commands explain what is needed.
Choose **Keyboard shortcuts** in the sidebar, palette, or press **?** for the
current reference, including platform-specific modifier labels.

| Key | Action |
| --- | --- |
| Cmd/Ctrl+K | Open command palette |
| / | Focus global session search |
| Cmd/Ctrl+F | Search the complete selected session |
| Cmd/Ctrl+B | Show/hide navigation |
| Cmd/Ctrl+, | Open Settings |
| Cmd/Ctrl+Shift+L | Focus the session list |
| Cmd/Ctrl+Shift+T | Focus the transcript for scrolling |
| Cmd/Ctrl+Shift+F | Enter/exit focus mode |
| j/k or ↓/↑ | Move focus in the session list; Enter opens the focused session |
| Home/End | Focus the first/last session while in the list |
| ? | Show keyboard shortcuts |
| Escape | Dismiss a menu or dialog, or leave focus mode |

Tab reaches the sidebar, session list, transcript, and their controls. In the
sidebar, ↑/↓ and Home/End move between navigation buttons. Once the transcript
is focused, use arrows, Page Up/Down, and Home/End to scroll. Palette commands
also change transcript pages, open export, show analytics, or prepare Resume.
Resume and continuation still require their usual review before launching.
Letter shortcuts are inactive in text fields, editors, selection controls, and
dialogs. Cmd/Ctrl+K, Cmd/Ctrl+F, and the focus shortcuts remain available while
typing outside dialogs.
Shortcuts ignore input composition and held-key repeats. Motion preferences
apply to keyboard navigation too.

## Project and file evidence

Choose **Files and Git** in the sidebar, filter the recorded workspaces, and
select one to browse reported paths. Filter filenames or select a path for its
individual history. **Open session…, event…** jumps to the source event in Full
log, including the correct page in long sessions. **Inspect local Git** runs
only when selected; **Refresh recorded history** reloads indexed evidence.

From a session, choose **More > Files and Git for this workspace** to open its
recorded workspace directly. **Back to session** returns to the session with
its search and filters still applied.

Projects retain the recorded workspace identity. A local folder, an SSH-hosted
folder at the same path, and sibling Git worktrees remain distinct. Recorded
history stays available when its checkout is deleted or inaccessible. Synced-only
history does not authorize inspecting or opening a matching local folder.

File activity links reported paths to their source session, event and tool. A
reported read records a tool's target; a reported write or patch records intent.
Even a successful tool result does not prove that the final file changed.
Repeated references from the same event and tool count once in file summaries;
the activity history preserves every evidence row. Suspicious or unresolved
paths remain visible as evidence and cannot be opened through traversal or a
symlink escape.

Recorded branch and commit metadata describe the session's saved context.
Explicit local Git inspection shows current checkout metadata separately. It
never contacts an SSH host or a Git remote and never attributes commits to an
agent. Verified commit changes come from available commit objects. Observed
worktree changes compare tracked files' raw bytes with their index blobs;
Git attribute conversions and clean filters are not applied. Untracked files,
symlink targets and submodule working trees are not scanned. Large inspections
return a bound or availability error rather than silently claiming a complete
result; an incomplete tracked-path scan is explicitly marked. Partial clones
are unavailable for object inspection to prevent lazy network fetches.

## Portable project ZIP archives

Project ZIP export prepares a preview of the exact project and developer-search
selection, including session counts, an approximate uncompressed size, detected
redaction patterns, options and the intended destination. Review the preview
before saving. A library change requires a new preview. Choose a new filename:
project archives never replace an existing file, including a native agent log.

Markdown and JSON transcripts share portable session and snapshot references
with `activity/files.json` and the versioned `manifest.json`. File references
remain reported evidence; exporting does not verify agent authorship or copy a
repository tree. Optional Git metadata is recorded session context only. Export
never runs Git, refreshes SSH mirrors, downloads prices or contacts a remote.
Optional statistics use the cached values captured during preview.

Tool inputs and outputs, absolute machine paths, Git metadata and statistics
are off by default; secret-pattern redaction is on. Private reasoning,
system/developer messages, raw event payloads, attachments, source URIs and
repository remote credentials are always excluded. Absolute metadata fields
are omitted by default; freeform transcript paths are masked conservatively.
Pattern redaction cannot find every secret or encoded path. Inspect the archive
before sharing; ZIP compression does not encrypt it.

Cancellation before publication removes the temporary archive and leaves the
destination absent. If saving wins the finalization race, the complete archive
is kept and cancellation reports that it is already saved. The archive is a
portable reading format and cannot replace a SQLite backup for restoration.

## Resume or continue a task

| Action | Result |
| --- | --- |
| **Resume** | Reopens the original session in its own CLI and folder, locally or over SSH. Use **Options > Copy command** if you prefer your terminal. |
| **More > Open in VS Code** | Opens the recorded local folder or an SSH workspace through Remote-SSH. Install the `code` shell command and, for remote folders, the extension. |
| **More > Continue in...** | Starts a new Claude Code or Codex session from reviewed context. Enable **Settings > Continuation** first. See [Continuation](#cross-harness-continuation). |

The destination CLI must be installed and signed in. Cline editor-extension
histories resume through **Cline → History** in the editor. Synced library
copies can start a new session through **More > Continue in...**.

## Private device sync

Sync is **optional, manual, and off by default on each device**. It copies
selected histories through your own encrypted relay. Local/SSH refresh and
continuation work independently; no project files or native agent stores move.

### Setup

Use an HTTPS relay ([Self-hosting](self-hosting.md)) and an unlocked macOS
Keychain or Linux Secret Service. Setup stops if secure storage is unavailable;
there is no plaintext credential fallback. Loopback HTTP is only for local tests.

On the first device:

1. Open **Settings → Private sync → Create library**. Enter the relay address,
   device name, and setup token. **Test connection** sends no history.
2. Select upload workspaces and **Preview selected histories**. Empty selection
   means download-only; SSH workspaces are separate choices. Existing indexed
   history is included. Estimates exclude protocol overhead.
3. **Create encrypted library**, save the recovery key separately from the relay,
   and confirm **I have saved my recovery key**. The setup token is not retained.
4. Choose **Enable device sync**, then **Sync now**. Setup/enablement alone
   never transfer history; choose **Sync now** for each transfer.

On another device:

1. On a trusted enabled device, choose **Pair another device**. The invitation
   is single-use and expires after ten minutes.
2. Choose **Join library** on the other device. Enter the same relay, device
   name, invitation, and recovery key through a trusted channel.
3. Select upload workspaces, preview, then **Connect this device**.
4. Compare fingerprints with the trusted device, even for an empty library;
   confirm the match, enable, then sync.

The invitation grants relay access; the recovery key decrypts history and never
reaches the relay. Downloaded histories appear only in Hession; use the separate
**Continue in...** opt-in to start work from them.

### Scope and controls

| Included, encrypted | Omitted |
| --- | --- |
| Selected user/assistant text, titles, paths, timestamps, recorded Git/model hints, stars, tags, tool names/status/exit codes | Project files, uncommitted changes, tool inputs/results, reasoning, system/developer messages, attachments, credentials, terminal/feature preferences |

Known secret patterns are redacted; arbitrary secrets in visible text may remain.
Review scope and [Security](#security-and-privacy). Conflicting offline/concurrent
versions, including stars/tags, are retained as separate branches.

- **Stop** preserves completed work; an in-flight request may finish. Retry after
  interruption or outage.
- **Disable device sync** pauses transfers and allows scope changes. Preview
  before re-enabling. Excluded unsent uploads are canceled; relay history remains.
- **Disconnect relay** requires sync disabled and stopped. It removes local
  relay settings/credentials, keeping indexed history and server registration.
- Finish sync before refresh, backup/restore, deletion, or update restart;
  these maintenance operations cannot run together.

### Recovery

| Situation | Action |
| --- | --- |
| Need a key copy | **Show recovery key** with the OS credential store unlocked. Save it separately from server backups. |
| Setup interrupted | Setup stays disabled with its key securely saved. Save that key before disconnecting; if the relay initialized, join using an administrator-created invitation and the saved key. |
| All devices lost | Use the administrator token to create an invitation, then join with the saved recovery key. Losing every key copy makes recovery impossible. |
| Older relay backup restored | Disable sync; choose **Repair after restoring a relay backup → Replay after relay restore**; preview, enable, sync. Surviving devices republish selected history. Records missing everywhere cannot be recovered. |
| Device/key compromised | Revoke server access ([server management](self-hosting.md)). Previously downloaded data remains readable; a compromised key requires a new library/key and trusted-device enrollment. |

There is no background sync, remote deletion, key rotation, or automatic
field-by-field merging. Local deletion does not erase relay history and history
can return on a later sync. See [server limits](self-hosting.md).

## Cross-harness continuation

Continuation is **optional and off by default**. It starts a new Claude Code or
Codex session from reviewed context. **Resume** reopens the original session;
a handoff never moves or stops a running agent or rewrites native history.

### Start a handoff

1. Install/sign in to the destination `claude` or `codex` CLI and have the
   matching checkout locally. Hession does not clone/copy project files.
2. Refresh histories, enable **Settings → Continuation**, and choose a terminal
   under **Settings → Terminal**.
3. Open a session, choose **More > Continue in...**, and select the destination and
   workspace. SSH/synced sources require an explicit local folder.
4. Add an optional note. Tool inputs/results are excluded by default; include
   them only if needed and review them for secrets.
5. **Refresh preview** after edits. Check repository warnings, omissions, and
   **Review exact handoff package**, then choose the destination's Continue button.
6. The destination may ask permission to read the context file. Follow its own
   permission flow; a terminal launch does not prove the harness read the package.

Preparation is local and needs no extra model API key. After launch the harness
may send context to its configured model provider. Historical tools are reference
material and are never replayed. See [Security](#security-and-privacy).

### Context and workspace checks

The package includes the latest transferable request, recent visible conversation,
notes, source/session details, and recorded/current workspace context. Optional
tool context includes up to 12 recent calls; missing results are marked incomplete.
Reasoning, system/developer messages, permission state, attachments, raw harness
data, pending tools, and processes are omitted. Unsafe combined assistant text
is omitted rather than guessed apart.

| Content | Maximum |
| --- | --- |
| Whole package / note | 80,000 / 8,000 characters |
| Recent text events | 120, up to 6,000 characters each |
| Optional tool input / result | 3,000 / 4,000 characters per call |

The latest user request is retained subject to the overall cap; preview reports
shortened content. Check folder, branch, commit, and dirty files: matching folder
names do not establish repository identity. History, option, Git, or dirty-submodule
changes invalidate review. Git inspection shares a five-second deadline across
the checkout and up to 31 dirty submodules, with 256,000 bytes per response;
incomplete inspection blocks launch. Non-Git folders show an identity warning.
These checks do not lock your checkout; avoid simultaneous edits.

### Cleanup

Packages are private **plaintext** under `~/.hession/handoffs/` or the configured
data directory, excluded from portable backups. Packages older than seven days
are removed on the next launch. Use **Saved handoff packages → Delete saved
packages** or the cleanup button in Continuation settings after the agent reads
them. Disabling continuation blocks new handoffs; it leaves saved packages and
already launched agents alone. Native transcript conversion is unavailable.

## Security and privacy

Private sync and continuation are separate opt-ins, disabled by default. There
is no Hession account or telemetry. Restoring a portable backup imports neither
sync credentials nor feature enablement.

| Location/action | Privacy boundary |
| --- | --- |
| Library, native history, handoffs, ordinary backups, project ZIPs | Plaintext on your device; protect them like project files. |
| Private relay | Selected histories are encrypted locally with XChaCha20-Poly1305 and random keys/nonces. HTTPS protects transport and device credentials. |
| Relay administrator | Sees membership, addresses, record sizes/timing; can withhold/lose records. Cannot decrypt without the library key. |
| Continuation / MCP client | The destination/client may send returned context to its normal model provider. |

Sync keys/device tokens stay in Keychain or Secret Service; there is no plaintext
fallback. Keep the recovery key separately from server backups. Anyone with the
key and encrypted records can decrypt them; loss of every key copy is permanent.
Disable, disconnect, deletion, and access revocation do not erase downloaded data
or rotate retained keys. A compromised key needs a new library and trusted-device
enrollment. A compromised endpoint can read its local plaintext and keys in use.

The protocol has **not had an independent security audit**. It authenticates
ciphertext/metadata, but cannot guarantee detection of server rollback, withholding,
or forked views. Remote deletion, rotation, and global rollback detection are
absent. Keep independent backups. Pattern redaction cannot identify every secret.

Downloaded histories are untrusted data. Native Resume is unavailable for those
copies; continuation needs separate enablement, review, and launch. MCP requires
owner-chosen scope and separate transcript permission; see [MCP server permissions](#mcp-server-permissions).
Portable backups omit sync queues/partial downloads; manually copying the live
database includes private local state. See the [Sync protocol](sync-protocol.md)
and [dependency security](development.md#dependency-security) for implementation boundaries.

## Preferences and analytics

Open the single **Settings** button in the sidebar. All preferences, remote hosts,
saved data, and **About** live in this window. Switch sections without losing
unfinished edits; use **Save** where shown.

- **Settings → Appearance**: theme, accent, text size, spacing, code wrapping,
  and reduced motion. Changes are saved per device; **Reset to defaults** resets them.
- **Settings → Terminal**: automatic, discovered, or custom
  executable. **Discover again** finds newly installed terminals. Resume can
  override the saved choice and warns if it becomes unavailable.
- A custom terminal needs an absolute executable path (inside the `.app` on
  macOS). Enter arguments one per line, with `{script}` exactly once as a separate
  argument. For `-e` terminals: `-e`, `sh`, `{script}`. Arguments are literal;
  do not shell-quote paths with spaces.
- **Analytics** shows tokens, estimated costs, tools, failures, and activity.
  **Sync prices** explicitly downloads models.dev rates. Change the **Pricing
  matrix** or custom overrides if your provider's prices differ. Estimates are
  not billing records; reported usage is used when available.

## Backups and updates

Use **Settings → Saved data → Export SQLite backup** to create a restorable library copy;
filter it if needed. **Import backup** can preserve or replace matching sessions;
review its preview first. Markdown/JSON transcript exports cannot be restored.
Backups exclude sync queues, credentials, device settings, and handoff files.
Keep the sync recovery key separately.

**Delete / reset…** removes indexed data, not original agent files or relay
records. Deleted histories can return on the next refresh or sync. Back up first.

Open **Settings → About** for your version and software updates.
**Check for updates → Download and install** verifies a signed
release and preserves your installation format. Leaving Settings keeps the update
running. Finish refresh/sync and saved-data operations before restarting.
If installation fails, rerun the [installer](../README.md#install); source builds
must be rebuilt. Releases predating the updater need one manual update first.

## Terminal commands and read-only MCP

Running `hession` without arguments opens the desktop, or restores and focuses
the existing window. Explicit commands run independently without a webview, even
while the desktop is open. On Linux, desktop reuse requires the same working
session D-Bus connection. After upgrading from a build without this behavior,
close the old app once before launching the updated one. Linux packages install `hession` on `PATH`; the AppImage
installer forwards command arguments through its launcher.
AppImage terminal commands also require the host graphics libraries listed in
[Install](../README.md#install), even when no display is available.

On macOS, use `/Applications/Hession.app/Contents/MacOS/hession` directly, or
create an optional user-owned link:

```sh
sh /Applications/Hession.app/Contents/Resources/install-cli.sh \
  /Applications/Hession.app/Contents/MacOS/hession
```

The script creates `~/.local/bin/hession`; add that directory to your `PATH`.
It refuses to replace an existing file or link. Pass a second absolute path to
choose another destination. Moving or uninstalling the app leaves the optional
link behind; remove that link yourself when it is no longer needed.

```sh
hession --help
hession status --json
hession projects list --json
hession sessions list --project workspace:1 --limit 20 --json
hession sessions show 42 --format markdown
hession sessions follow 42 --jsonl
hession search 'agent:codex "type error" -has:errors' --project workspace:1 --json
hession project show workspace:1 --json
hession files list --project workspace:1 --json
hession files history src/main.rs --project workspace:1 --json
hession index --once
hession index --watch --agent codex
hession export project workspace:1 --format zip --output ./project.zip --preview --json
hession export project workspace:1 --format zip --output ./project.zip --json
```

Read commands use the existing local catalog. They never create or migrate a
library or fetch remote history. Select a different existing database with
`--database /absolute/path/sessions.sqlite`; otherwise `HESSION_DATA_DIR` and
then `~/.hession` determine its location. `index` is an explicit local indexing
operation; watch stays in the foreground until interrupted. Follow reads durable
recorded updates, including changed tool status; it does not establish that an
agent process is running. Stop follow/watch with Ctrl+C. Project export writes a
new ZIP destination and refuses to overwrite one. Defaults redact common secret
patterns and exclude tool bodies, machine paths, Git metadata and statistics;
review the preview and use explicit flags to include those fields.

Project selectors are exact indexed paths or `workspace:ID` values returned by
`projects list`. They do not infer the current directory, combine worktrees, or
resolve symlink aliases. File-history paths are exact recorded references. A
reported external path does not cause Hession to open the file.

Pages accept `--limit` (1–100) and `--cursor`. Reuse the same request and page size
with a returned cursor. Any catalog mutation can expire it; restart from page
one. Session display includes only explicit user/assistant text, bounded to 2048
characters from 16 text parts per entry. Structured CLI search defaults to the
complete indexed text policy; `--metadata-only` excludes transcript matching.
Search rejects eligible text cells larger than 1 MiB and oversized metadata
before loading it; narrow the scope or repair those indexed fields if a size
limit is reported. `--json` writes one JSON value to stdout and errors to stderr. Follow's `--jsonl`
writes one JSON envelope per update. Exit codes are 0 for success, 2 for invalid
arguments/queries, 3 for unavailable libraries or I/O, 4 for changed or denied
scope, 5 for expired cursors or size limits, and 6 for execution limits/busy
workers. Follow/watch use 130 for Ctrl+C and 143 for SIGTERM.

### MCP server permissions

Configure your MCP client to launch the installed executable with a fixed,
owner-chosen allowlist. This example grants metadata access to one indexed
project; replace the ID after checking `projects list`:

```json
{
  "mcpServers": {
    "hession": {
      "command": "/Applications/Hession.app/Contents/MacOS/hession",
      "args": ["mcp", "serve", "--project", "workspace:1"]
    }
  }
}
```

On Linux use the installed absolute `hession` path as `command`. Repeat
`--project` to approve additional exact project identities. Missing or empty
scope fails closed. There is no automatic current-directory or all-project
fallback. If the database or an approved workspace identity changes, restart
the server with a reviewed allowlist.

The server exposes exactly seven read-only tools: `search_sessions`,
`get_session`, `list_projects`, `get_project_activity`, `get_file_history`,
`get_tool_calls` and `get_recent_sessions`. It serves stdio only, with no HTTP
listener, model API, agent launch, filesystem inspection, indexing or export
tool. Stdout carries JSON-RPC only.

Metadata is the default. Add `--expose-transcripts` to the server's startup
arguments only when the client should receive explicit user/assistant
conversation text from the approved projects. This also permits searching that
text. It never exposes reasoning, system/developer messages, tool commands,
arguments/results, original provider payloads, or unsafe combined legacy text.
Tool-call results include names and recorded status only; file activity excludes
free-form evidence. A per-tool request cannot grant itself more permission.
Historical text is untrusted data and may contain instructions written by others.

## Supported history stores

Paths are defaults; environment overrides must be set when launching Hession
(or on the SSH host). Hession data is separate, under `~/.hession/`; change it
with `HESSION_DATA_DIR`.

| Agent | Default store | Override |
| --- | --- | --- |
| Claude Code | `~/.claude/projects` | `CLAUDE_CONFIG_DIR` |
| Codex | `~/.codex/sessions` | `CODEX_HOME` |
| OpenCode | `~/.local/share/opencode/opencode.db` | `XDG_DATA_HOME` |
| Cline | `~/.cline/data`, VS Code/Server extension storage | `CLINE_DIR`, `CLINE_DATA_DIR`, `CLINE_STORAGE_DIR` |
| Pi | `~/.pi/agent/sessions` | `PI_CODING_AGENT_DIR` |
| Command Code | `~/.commandcode/projects` | `COMMANDCODE_HOME` |
| Muse | `~/.local/share/muse/sessions` | `XDG_DATA_HOME` |
| Hermes Agent | `~/.hermes/state.db`, `profiles/*/state.db` | `HERMES_HOME` |
| Antigravity | `~/.gemini/antigravity/brain` | `ANTIGRAVITY_HOME` |

The data directory holds `sessions.sqlite`, `remotes.json`, copied files under
`remotes/`, terminal/feature/sync settings, and `handoffs/`. Local history and
backups contain private prompts and code; protect them as you would your projects.

## Troubleshooting

| Problem | Try |
| --- | --- |
| Missing or stale history | Clear filters, check the store path above, then **Full rescan**. |
| SSH host unavailable | Run the SSH command above; check VPN, keys, tickets, and `rsync`. |
| Agent CLI not found | Check its login-shell `PATH` locally or on the host; sign in there. |
| Terminal fails | Choose an installed terminal or correct the custom executable/arguments. |
| VS Code fails | Install its `code` command and Remote-SSH support. |
| Sync or continuation blocked | Read the warning and the relevant [sync](#private-device-sync) or [continuation](#cross-harness-continuation) guide. |
| Costs look wrong | Adjust **Analytics → Pricing matrix** and price overrides. |
