#!/usr/bin/env python3
"""Exercise the installed Linux desktop, native indexes and HTML writer in a scratch library.

Run with the path to the native Hession binary. The script starts a private
Xvfb display and a service-free D-Bus session. It also needs tauri-driver and
WebKitWebDriver on PATH.
"""

import argparse
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import signal
import socket
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from uuid import uuid4


def wait_for(check, description, timeout=16):
    stop = time.monotonic() + timeout
    while time.monotonic() < stop:
        value = check()
        if value:
            return value
        time.sleep(0.13)
    raise AssertionError(f"Timed out waiting for {description}")


def free_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


class Desktop:
    def __init__(self, binary, port, native_port, env, log):
        self.base = f"http://127.0.0.1:{port}"
        self.session = None
        self.proc = subprocess.Popen(
            ["tauri-driver", "--port", str(port), "--native-port", str(native_port)],
            env=env, stdout=log, stderr=log, start_new_session=True,
        )
        try:
            wait_for(self.available, "the native WebDriver")
            result = self.request("POST", "/session", {
                "capabilities": {"alwaysMatch": {"tauri:options": {"application": str(binary)}}},
            })
            self.session = result["sessionId"]
            self.command("POST", "/window/rect", {"width": 1270, "height": 860, "x": 0, "y": 0})
        except BaseException:
            self.close()
            raise

    def available(self):
        try:
            self.request("GET", "/status")
            return True
        except (URLError, OSError):
            return False

    def request(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        request = Request(self.base + path, data=data, method=method, headers={"Content-Type": "application/json"})
        with urlopen(request, timeout=35) as response:
            return json.load(response)["value"]

    def command(self, method, path, body=None):
        return self.request(method, f"/session/{self.session}{path}", body)

    def close(self):
        try:
            if self.session:
                self.command("DELETE", "")
        finally:
            if self.proc.poll() is None:
                os.killpg(self.proc.pid, signal.SIGTERM)
                self.proc.wait(timeout=10)

    def run(self, source, *args):
        return self.command("POST", "/execute/sync", {"script": source, "args": args})

    def invoke(self, name, args=None, expect_error=False):
        result = self.command("POST", "/execute/async", {"script": """
            const [command,args,done] = arguments;
            window.__TAURI_INTERNALS__.invoke(command,args).then(
              value => done({value}), error => done({error:String(error?.message ?? error)}));
        """, "args": [name, args or {}]})
        if expect_error:
            assert "error" in result, (name, result)
            return result["error"]
        assert "error" not in result, (name, result)
        return result.get("value")

    def find(self, selector, name=None, *, optional=False, enabled=True):
        def find_element():
            return self.run(r"""
                return Array.from(document.querySelectorAll(arguments[0])).find(node =>
                  node.getClientRects().length && (!arguments[2] || !node.disabled) &&
                  (arguments[1] == null || node.getAttribute('aria-label') === arguments[1] ||
                   node.textContent.trim().replace(/\s+/g,' ') === arguments[1] ||
                   node.querySelector('.session-title,strong')?.textContent === arguments[1]));
            """, selector, name, enabled)
        element = find_element() if optional else wait_for(find_element, name or selector)
        return next(iter(element.values())) if element else None

    def click(self, name=None, selector="button"):
        # A background index invalidation can replace a result row between
        # locating it and WebDriver dispatching the click.
        for attempt in range(3):
            element = self.find(selector, name)
            try:
                self.command("POST", f"/element/{element}/click", {})
                return element
            except HTTPError as error:
                detail = json.load(error).get("value", {})
                if attempt == 2 or detail.get("error") != "stale element reference":
                    raise AssertionError(f"Could not click {name or selector}: {detail}") from error

    def keys(self, element, value):
        self.command("POST", f"/element/{element}/value", {"text": value, "value": list(value)})

    def type(self, selector, value):
        element = self.find(selector)
        # Set the value through the browser's native setter before dispatching
        # input, so this also types non-BMP Unicode consistently in WebKit.
        self.run("""
            const element = document.querySelector(arguments[0]);
            element.focus();
            Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, arguments[1]);
            element.dispatchEvent(new InputEvent('input', {bubbles:true, data:arguments[1]}));
        """, selector, value)
        return element

    def text(self, value, selector="body", timeout=16):
        return wait_for(lambda: self.run(
            "return document.querySelector(arguments[0])?.innerText.includes(arguments[1]);",
            selector, value), value, timeout)


def environment(root):
    env = os.environ.copy()
    for key in ("HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_CONFIG_HOME",
                "XDG_STATE_HOME", "XDG_RUNTIME_DIR", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "HESSION_DATA_DIR",
                "PI_CODING_AGENT_DIR", "COMMANDCODE_HOME", "HERMES_HOME", "ANTIGRAVITY_HOME",
                "CLINE_DIR", "CLINE_DATA_DIR", "CLINE_STORAGE_DIR", "CLINE_SESSION_DATA_DIR", "CLINE_DB_DATA_DIR"):
        path = root / key.lower()
        path.mkdir(mode=0o700)
        env[key] = str(path)
    env["WEBKIT_DISABLE_DMABUF_RENDERER"] = "1"
    env["GIO_USE_VFS"] = "local"
    env["NO_AT_BRIDGE"] = "1"
    return env


def seed(root, env):
    now = datetime.now(timezone.utc) - timedelta(minutes=10)
    worktree = root / "workspace"
    sibling = root / "workspace-sibling"
    worktree.mkdir()
    sibling.mkdir()
    branch = "feature/session-smoke"
    codex = Path(env["CODEX_HOME"]) / "sessions" / "rollout-synthetic.jsonl"
    codex.parent.mkdir()
    claude = Path(env["CLAUDE_CONFIG_DIR"]) / "projects" / "synthetic-project"
    claude.mkdir(parents=True)

    def codex_line(index, kind, payload):
        return {"timestamp": (now + timedelta(seconds=index)).isoformat(), "type": kind, "payload": payload}

    def message(index, role, content):
        return codex_line(index, "response_item", {"type": "message", "id": f"entry-{index}", "role": role,
            "content": [{"type": "input_text" if role == "user" else "output_text", "text": content}]})

    records = [codex_line(0, "session_meta", {"id": "session-feature-codex", "cwd": str(worktree), "gitBranch": branch}),
               message(1, "user", "Native fixture Codex long history<environment_context>synthetic private provider context</environment_context>"),
               message(2, "assistant", "![Transcript image](https://example.invalid/transcript.png)\n\nAuthorization: Basic synthetic-private-value")]
    records += [message(i, "assistant", f"Synthetic transcript record {i}") for i in range(3, 128)]
    records += [codex_line(130, "response_item", {"type": "function_call", "name": "Bash",
        "arguments": '{"command":"synthetic command marker"}', "call_id": "call-smoke"}),
        codex_line(131, "response_item", {"type": "function_call_output", "call_id": "call-smoke", "output": "synthetic tool output marker"}),
        message(132, "assistant", "Bookmark target <script>window.injected=true</script> 🦀\n\n```sh\nprintf hello\n```")]
    write_history(codex, records)

    for filename, title, cwd, ref in [
        ("matched", "Native fixture Claude matching branch", worktree, branch),
        ("sibling", "Native fixture Claude different workspace", sibling, branch),
        ("similar", "Native fixture Claude similar branch", worktree, branch + "-other"),
    ]:
        lines = []
        for index, role, body in [(0, "user", title), (1, "assistant", "Latest Claude response for " + filename)]:
            if filename == "matched" and role == "user":
                body = f"<system-reminder>synthetic private preview context</system-reminder><USER_REQUEST>{body}</USER_REQUEST>"
            lines.append({"type": role, "sessionId": filename, "uuid": f"{filename}-{index}", "cwd": str(cwd),
                "gitBranch": ref, "timestamp": (now + timedelta(seconds=index)).isoformat(),
                "message": {"role": role, "content": [{"type": "text", "text": body}]}})
        write_history(claude / f"{filename}.jsonl", lines)
    return codex, records, message


def write_history(path, records):
    path.write_text("".join(json.dumps(record, ensure_ascii=False) + "\n" for record in records), encoding="utf-8")


def native_export(desktop, session, path, tools, *, expect_error=False, snapshot=None):
    snapshot = snapshot or desktop.invoke("get_session", {"id": str(session), "limit": "1"})
    source = snapshot["session"]
    job = str(uuid4())
    desktop.invoke("begin_export", {"jobId": job})
    try:
        return desktop.invoke("export_sessions", {"jobId": job, "path": str(path), "format": "html",
            "scope": "session", "id": session, "includeStats": False, "includeToolBodies": tools, "expectedSession": {
                "sourceUri": source["source_uri"], "externalId": source.get("external_id"), "readToken": snapshot["readToken"]},
            "filters": {}}, expect_error=expect_error)
    finally:
        desktop.invoke("finish_export", {"jobId": job})


def check_desktop(desktop, root, codex_id):
    desktop.text("Native fixture Codex long history", timeout=45)
    desktop.click("Native fixture Codex long history", '[data-session-list] .session-card')
    desktop.text("Transcript image", ".transcript-scroll")
    assert not desktop.run("return !!document.querySelector('.transcript-scroll img');")
    card = desktop.find('[data-session-list] .session-card', "Native fixture Claude matching branch")
    # WebDriver sends the actual key, including native dialog Escape.
    desktop.keys(card, "\ue00d")
    desktop.text("Latest Claude response for matched", "dialog[open]")
    assert "synthetic private preview context" not in desktop.run("return document.querySelector('dialog[open]').innerText")
    desktop.keys(desktop.find("dialog[open] button"), "\ue00c")
    wait_for(lambda: not desktop.run("return !!document.querySelector('dialog[open]')"), "Quick Look to close")
    assert desktop.run("return document.activeElement?.textContent.includes('Native fixture Claude matching branch');")
    print("PASS Quick Look keyboard, latest reply, and focus restoration", flush=True)

    search = '[aria-label="Search sessions"]'
    desktop.type(search, "Native fixture")
    desktop.click("Saved searches")
    desktop.click("Save current search")
    desktop.type("dialog[open] input", "Native fixtures only")
    desktop.click("Save search")
    desktop.text("Native fixtures only", "dialog[open]")
    desktop.keys(desktop.find("dialog[open] button"), "\ue00c")
    desktop.click("Clear search")
    desktop.click("Open command palette")
    command_input = desktop.type('input[aria-label="Search commands, sessions, and workspaces"]', "Native fixtures only")
    desktop.text("Native fixtures only", '.command-palette [role="option"]')
    desktop.keys(command_input, "\ue007")
    wait_for(lambda: not desktop.run("return !!document.querySelector('.command-palette');"), "command palette to close")
    wait_for(lambda: desktop.run("return document.querySelector(arguments[0]).value;", search) == "Native fixture", "saved search to restore")
    desktop.click("Clear search")
    print("PASS saved search across the dialog and command palette", flush=True)

    if not desktop.run("return document.querySelector('.detail-title-row h2')?.textContent === 'Native fixture Codex long history';"):
        desktop.click("Native fixture Codex long history", '[data-session-list] .session-card')
    desktop.click("Other sessions on this branch")
    desktop.text("Native fixture Claude matching branch", "dialog[open]")
    assert not desktop.run("return /different workspace|similar branch/.test(document.querySelector('dialog[open]').innerText);")
    desktop.keys(desktop.find("dialog[open] button"), "\ue00c")
    print("PASS same-branch filtering separates workspace and branch prefix collisions", flush=True)

    desktop.click("Session details")
    desktop.type("#session-note", "Keep this human note private. 🦀")
    desktop.click("Save note")
    desktop.text("Session note saved.")
    desktop.type("#session-work-link", "javascript:alert(1)")
    desktop.click("Add link")
    desktop.text("Paste an HTTPS")
    desktop.type("#session-work-link", "https://github.com/hession/smoke/pull/42?ignored=1#discussion")
    desktop.click("Add link")
    desktop.text("Work link added.")
    desktop.click("Find sessions linked to https://github.com/hession/smoke/pull/42")
    desktop.text("Native fixture Codex long history", ".developer-search-results")
    assert not desktop.run("return !!document.querySelector('.detail-title-row h2');")
    assert "Native fixture Claude matching branch" not in desktop.run("return document.querySelector('.session-column').innerText;")
    desktop.click("Clear search")
    desktop.click("Session visibility", ".toolbar button")
    desktop.click("Active sessions", ".filter-menu-item")
    if not desktop.run("return document.querySelector('.detail-title-row h2')?.textContent === 'Native fixture Codex long history';"):
        desktop.click("Native fixture Codex long history", '[data-session-list] .session-card')
    if not desktop.find("#session-note", optional=True, enabled=False):
        desktop.click("Session details")
    desktop.click("Archive session")
    desktop.text("Session archived.")
    wait_for(lambda: desktop.find('[data-session-list] .session-card', "Native fixture Codex long history", optional=True) is None,
             "the archived session to leave the active list")
    desktop.click("Session visibility", ".toolbar button")
    desktop.click("Archived only", ".filter-menu-item")
    desktop.click("Restore session")
    desktop.text("Session restored.")
    desktop.click("Session visibility", ".toolbar .filter-button")
    desktop.click("Active sessions", ".filter-menu-item")
    print("PASS note persistence, URL rejection and normalization, archive and restore through the UI", flush=True)
    if desktop.find("#session-note", optional=True, enabled=False):
        desktop.click("Session details")

    desktop.click("Full log", '[role="tab"]')
    desktop.click("Last", ".transcript-pagination button,button")
    desktop.text("Bookmark target", ".transcript-scroll")
    desktop.click("Bookmark message", 'article.transcript-entry:last-of-type button[aria-label="Bookmark message"]')
    desktop.type("#message-bookmark-label", "Decision at the end")
    desktop.click("Save bookmark")
    desktop.text("Message bookmarked.")
    desktop.click("Message bookmarks", '.nav-primary button')
    desktop.text("Decision at the end", 'dialog[open]')
    desktop.click("Decision at the end", '.message-bookmark-open')
    desktop.text("Bookmark target", ".search-target")
    print("PASS bookmark opens the exact message on the last transcript page", flush=True)

    desktop.click("Export this session")
    desktop.click("Format")
    desktop.click("Offline HTML (.html)", 'button,[role="option"]')
    desktop.text("Include tool commands, arguments and output", '[role="dialog"]')
    assert not desktop.run("return document.querySelector('[role=dialog] input[type=checkbox]').checked;")
    desktop.click("Close export")
    private = root / "private.html"
    with_tools = root / "tools.html"
    native_export(desktop, codex_id, private, False)
    native_export(desktop, codex_id, with_tools, True)
    markup = private.read_text()
    assert "&lt;script&gt;" in markup and "<script" not in markup and "🦀" in markup
    assert "synthetic-private-value" not in markup
    assert "synthetic private provider context" not in markup
    assert "synthetic tool output marker" not in markup and "Keep this human note private" not in markup
    assert "synthetic tool output marker" in with_tools.read_text()
    assert "synthetic command marker" in with_tools.read_text()
    assert "<details" in with_tools.read_text()
    native_export(desktop, codex_id, private, True, expect_error=True)
    assert private.read_text() == markup
    print("PASS offline HTML privacy controls, inert transcript markup, Unicode, and no-clobber", flush=True)

    preview = desktop.invoke("preview_saved_data", {"filters": {}})
    backup = root / "library-backup.sqlite"
    request = {"filters": {}, "path": str(backup), "expectedToken": preview["token"]}
    assert desktop.invoke("export_saved_data", request)["sessions"] == 4
    assert desktop.invoke("preview_data_import", {"filters": {}, "path": str(backup)})["matchingSessions"] == 4
    original_backup = backup.read_bytes()
    assert "already exists" in desktop.invoke("export_saved_data", request, expect_error=True)
    assert backup.read_bytes() == original_backup
    print("PASS backup provenance and publication through native IPC", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--private-display", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    binary = args.binary.resolve(strict=True)
    if not args.private_display:
        script = Path(__file__).resolve()
        bus = script.parents[1] / ".github/scripts/native-session-bus.conf"
        env = os.environ.copy()
        env.pop("WAYLAND_DISPLAY", None)
        env["GDK_BACKEND"] = "x11"
        result = subprocess.run(["dbus-run-session", f"--config-file={bus}", "--",
                                 "xvfb-run", "-a", "-s", "-screen 0 1440x1000x24",
                                 sys.executable, script, binary, "--private-display"], env=env)
        raise SystemExit(result.returncode)
    with TemporaryDirectory(prefix="hession-session-smoke-") as directory:
        root = Path(directory)
        env = environment(root)
        codex, records, message = seed(root, env)
        index = [binary, "index", "--once"]
        subprocess.run(index, env=env, check=True, stdout=subprocess.DEVNULL, timeout=20)
        with sqlite3.connect(Path(env["HESSION_DATA_DIR"]) / "sessions.sqlite") as db:
            codex_id = db.execute("SELECT id FROM session WHERE external_id=?", ["session-feature-codex"]).fetchone()[0]
        with (root / "webdriver.log").open("w+") as log:
            try:
                desktop = Desktop(binary, free_port(), free_port(), env, log)
                try:
                    check_desktop(desktop, root, codex_id)
                    earlier_snapshot = desktop.invoke("get_session", {"id": str(codex_id), "limit": "1"})
                except BaseException:
                    print(desktop.run("""
                        return { url:location.href, title:document.title, page:document.body?.innerText.slice(0,1400),
                          transcript:document.querySelector('.transcript-scroll')?.innerText.slice(-700),
                          dialog:document.querySelector('dialog[open]')?.innerText };
                    """), flush=True)
                    raise
                finally:
                    desktop.close()

                # Insert preceding records and replace the source. The bookmark
                # resolves by fingerprint and current position after reindexing.
                write_history(codex, records[:2] + [message(129, "assistant", "Inserted before the bookmark")] + records[2:])
                subprocess.run(index, env=env, check=True, stdout=subprocess.DEVNULL, timeout=20)
                desktop = Desktop(binary, free_port(), free_port(), env, log)
                try:
                    stale_export = root / "stale.html"
                    native_export(desktop, codex_id, stale_export, False, expect_error=True, snapshot=earlier_snapshot)
                    assert not stale_export.exists()
                    desktop.click("Message bookmarks", '.nav-primary button')
                    desktop.text("Decision at the end", "dialog[open]")
                    desktop.click("Decision at the end", '.message-bookmark-open')
                    desktop.text("Bookmark target", ".search-target")
                    desktop.click("Session details")
                    wait_for(lambda: desktop.run("return document.querySelector('#session-note')?.value.includes('Keep this human note');"),
                             "the original session note to survive reimport")
                    desktop.text("hession/smoke/pull/42")
                    print("PASS retained bookmark, note and link after native rewrite and restart", flush=True)

                    write_history(codex, records[:-1])
                    subprocess.run(index, env=env, check=True, stdout=subprocess.DEVNULL, timeout=20)
                    desktop.click("Message bookmarks", '.nav-primary button')
                    desktop.click("Decision at the end", '.message-bookmark-open')
                    desktop.text("The original message could not be located", 'dialog[open]')
                    desktop.click("Edit bookmark Decision at the end", 'dialog[open] button')
                    desktop.click("Remove bookmark")
                    desktop.text("Use the bookmark icon", 'dialog[open]')
                    print("PASS deleted source entry reports a stale bookmark without jumping to another message", flush=True)
                    desktop.click("Close message bookmarks", "dialog[open] button")
                    marker = "A large readable entry. "
                    large_body = marker + "x" * (4 * 1024 * 1024)
                    write_history(codex, records[:-1] + [message(133, "assistant", large_body),
                        message(134, "assistant", "Reading continues after the large entry")])
                    subprocess.run(index, env=env, check=True, stdout=subprocess.DEVNULL, timeout=30)
                    page = desktop.invoke("get_session", {"id": str(codex_id), "limit": "100", "page": "last"})
                    deferred = next(entry for entry in page["entries"] if entry.get("deferred"))
                    assert any("Reading continues" in str(entry.get("parts")) for entry in page["entries"])
                    length = desktop.command("POST", "/execute/async", {"script": """
                        const [sessionId,entryId,readToken,done] = arguments;
                        window.__TAURI_INTERNALS__.invoke("read_transcript_entry", {sessionId,entryId,readToken}).then(
                          entry => done(entry.parts[0].text.length), () => done(-1));
                    """, "args": [codex_id, deferred["id"], page["readToken"]]})
                    assert length == len(large_body)
                    print("PASS large transcript entries defer across native IPC and load individually", flush=True)
                finally:
                    desktop.close()
            except BaseException:
                log.seek(0)
                print(log.read())
                raise


if __name__ == "__main__":
    main()
