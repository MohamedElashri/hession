//! Resume any selected session in its native CLI.
//!
//! Backend for the "Resume" action: maps a stored session row
//! (`family`, `external_id`, `source_uri`, `cwd`) to the correct native
//! resume invocation, then spawns a user-visible terminal on Linux or macOS.
//!
//! - Processes launch through `std::process::Command`. Session keys are passed
//!   as arguments or single-quoted when building terminal and SSH shell commands.
//! - `get_resume_info` is side-effect free (preflight + copyable command).
//! - `resume_session` reuses the same plan builder, then spawns detached.
//! - Expected failures (unknown family, missing CLI/terminal/session files)
//!   return `Ok({ ok: false, ... })` so the frontend can show the copyable
//!   command. Only unexpected failures return `Err`.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use super::AppState;
use crate::db;
use crate::paths::{env_path, home_dir};
use tauri::State;

/// Families accepted for resume (mirrors `ALLOWED_FAMILIES` in commands.rs).
const RESUME_FAMILIES: &[&str] = &[
    "cline",
    "codex",
    "claude",
    "opencode",
    "pi",
    "commandcode",
    "muse",
    "hermes",
    "antigravity",
];

/// Candidate binaries per family (first existing wins).
fn cli_candidates(family: &str) -> &'static [&'static str] {
    match family {
        "cline" => &["cline"],
        "codex" => &["codex"],
        "claude" => &["claude"],
        "opencode" => &["opencode"],
        "pi" => &["pi"],
        "commandcode" => &["commandcode", "cmd"],
        "muse" => &["muse"],
        "hermes" => &["hermes"],
        "antigravity" => &["agy", "antigravity"],
        _ => &[],
    }
}

fn default_codex_home() -> PathBuf {
    env_path("CODEX_HOME", home_dir().join(".codex"))
}

fn default_claude_dir() -> PathBuf {
    env_path("CLAUDE_CONFIG_DIR", home_dir().join(".claude"))
}

fn default_xdg_data() -> PathBuf {
    env_path("XDG_DATA_HOME", home_dir().join(".local/share"))
}

fn default_pi_dir() -> PathBuf {
    env_path("PI_CODING_AGENT_DIR", home_dir().join(".pi/agent"))
}

fn default_commandcode_home() -> PathBuf {
    env_path("COMMANDCODE_HOME", home_dir().join(".commandcode"))
}

// Small helpers

fn db_path_of(state: &State<'_, AppState>) -> Result<PathBuf, String> {
    state
        .db_path
        .lock()
        .map(|p| p.clone())
        .map_err(|_| "App state lock was poisoned".to_string())
}

fn open_db(path: &Path) -> Result<rusqlite::Connection, String> {
    db::open_db(path).map_err(|e| e.to_string())
}

/// Reject empty / control-containing / flag-like keys. Argv passing makes
/// spaces safe, but a leading `-` would parse as a flag.
fn validate_resume_key(key: &str) -> Result<(), String> {
    let t = key.trim();
    if t.is_empty() {
        return Err("Session has no resume identifier.".to_string());
    }
    if t.len() > 256 {
        return Err("Session identifier is unexpectedly long.".to_string());
    }
    if t.starts_with('-') {
        return Err("Session identifier is not resumable.".to_string());
    }
    if t.chars().any(|c| c.is_control()) {
        return Err("Session identifier is not resumable.".to_string());
    }
    Ok(())
}

fn looks_like_uuid(s: &str) -> bool {
    let t = s.trim();
    (8..=64).contains(&t.len())
        && t.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
        && t.contains('-')
}

/// POSIX single-quote escaping for the terminal wrapper script only.
fn posix_quote(s: &str) -> String {
    if s.is_empty() {
        return "''".to_string();
    }
    let safe = s.chars().all(|c| {
        c.is_ascii_alphanumeric()
            || matches!(c, '_' | '@' | '%' | '+' | '=' | ':' | ',' | '.' | '/' | '-')
    });
    if safe {
        return s.to_string();
    }
    format!("'{}'", s.replace('\'', "'\"'\"'"))
}

/// Copyable command shown in the UI.
pub(crate) fn display_command(cwd: &Path, binary: &str, args: &[String]) -> String {
    let mut invocation = vec![posix_quote(binary)];
    invocation.extend(args.iter().map(|s| posix_quote(s)));
    format!(
        "cd {} && {}",
        posix_quote(&cwd.to_string_lossy()),
        invocation.join(" ")
    )
}

// Binary + terminal discovery (same PATH as launched terminals)

fn path_dirs() -> Vec<PathBuf> {
    std::env::split_paths(&augmented_path()).collect()
}

pub(crate) fn find_cli_binary(candidates: &[&str]) -> Option<PathBuf> {
    let dirs = path_dirs();
    for name in candidates {
        for d in &dirs {
            let p = d.join(name);
            if p.is_file() {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    if !p
                        .metadata()
                        .is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
                    {
                        continue;
                    }
                }
                return Some(p);
            }
        }
        // Bare lookup as last resort (relies on OS search).
        // Confirm it resolves by checking `PATH` dirs only above; skip bare.
    }
    None
}

/// Probe the user's login shell for its PATH (picks up homebrew, nvm, conda,
/// volta, etc. that GUI-launched apps don't inherit). Only stdout's last line
/// is used; anything not shaped like a PATH is ignored.
#[cfg(unix)]
fn login_shell_path() -> Option<String> {
    let mut shells = Vec::new();
    if let Ok(s) = std::env::var("SHELL") {
        if !s.trim().is_empty() {
            shells.push(s.trim().to_string());
        }
    }
    for s in ["/bin/zsh", "/bin/bash", "/bin/sh"] {
        if !shells.contains(&s.to_string()) {
            shells.push(s.to_string());
        }
    }
    for sh in shells {
        let mut command = Command::new(&sh);
        command.args(["-l", "-c", "printf '%s' \"$PATH\""]);
        let Ok(out) = bounded_output(command, std::time::Duration::from_secs(2), 32 * 1024) else {
            continue;
        };
        if !out.status.success() {
            continue;
        }
        let text = String::from_utf8_lossy(&out.stdout).to_string();
        if let Some(line) = text.lines().rfind(|l| !l.trim().is_empty()) {
            let line = line.trim();
            if line.contains('/') && line.len() < 32 * 1024 {
                return Some(line.to_string());
            }
        }
    }
    None
}

/// Newest `~/.nvm/versions/node/v*/bin` (nvm lives in shell init, not on the
/// GUI PATH, so probe it explicitly).
#[cfg(unix)]
fn nvm_latest_bin() -> Option<PathBuf> {
    let base = home_dir().join(".nvm").join("versions").join("node");
    let entries = std::fs::read_dir(&base).ok()?;
    let mut best: Option<(Vec<u64>, PathBuf)> = None;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let v = name.strip_prefix('v').unwrap_or(&name);
        let nums: Option<Vec<u64>> = v
            .split('.')
            .map(|p| p.parse::<u64>().ok())
            .collect::<Option<Vec<_>>>();
        let Some(nums) = nums else { continue };
        let bin = entry.path().join("bin");
        if !bin.is_dir() {
            continue;
        }
        if best.as_ref().is_none_or(|(b, _)| nums > *b) {
            best = Some((nums, bin));
        }
    }
    best.map(|(_, p)| p)
}

/// PATH for launched terminals: login-shell PATH first, then anything extra
/// from the current process, then well-known tool dirs. GUI-launched apps get
/// a skeletal PATH, which is why `node` (nvm) and similar shims fail inside
/// resumed windows without this. Cached per process.
fn augmented_path() -> String {
    static CACHE: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    CACHE
        .get_or_init(|| {
            let mut seen = std::collections::HashSet::new();
            let mut out: Vec<String> = Vec::new();
            let mut push = |d: &str| {
                let t = d.trim();
                if !t.is_empty() && seen.insert(t.to_string()) {
                    out.push(t.to_string());
                }
            };
            #[cfg(unix)]
            if let Some(p) = login_shell_path() {
                for d in p.split(':') {
                    push(d);
                }
            }
            if let Ok(p) = std::env::var("PATH") {
                for d in p.split(':') {
                    push(d);
                }
            }
            let home = home_dir();
            let mut extras = vec![
                PathBuf::from("/opt/homebrew/bin"),
                PathBuf::from("/opt/homebrew/sbin"),
                PathBuf::from("/usr/local/bin"),
                PathBuf::from("/usr/local/sbin"),
                home.join(".local").join("bin"),
                home.join(".cargo").join("bin"),
                home.join(".volta").join("bin"),
                home.join(".asdf").join("shims"),
                home.join(".pyenv").join("shims"),
                PathBuf::from("/opt/local/bin"),
                PathBuf::from("/usr/bin"),
                PathBuf::from("/bin"),
                PathBuf::from("/usr/sbin"),
                PathBuf::from("/sbin"),
            ];
            #[cfg(unix)]
            if let Some(nvm) = nvm_latest_bin() {
                extras.push(nvm);
            }
            for d in extras {
                // Only add tool dirs that exist, except the system defaults
                // which are required for `cd`/`exec` even in odd environments.
                let s = d.to_string_lossy().to_string();
                if d.is_dir() || matches!(s.as_str(), "/usr/bin" | "/bin" | "/usr/sbin" | "/sbin") {
                    push(&s);
                }
            }
            out.join(":")
        })
        .clone()
}

/// Run `<cli> --version` with the augmented PATH. Returns
/// `(version_text, error_text)`: version on success, stderr on failure
/// so callers can surface *why* a found CLI doesn't run (deleted conda env,
/// missing node, …) instead of opening a dead terminal.
pub(crate) fn cli_check(cli: &Path) -> (Option<String>, Option<String>) {
    cli_check_with_timeout(cli, std::time::Duration::from_secs(5))
}

#[cfg(not(unix))]
fn output_reader(
    stream: impl std::io::Read + Send + 'static,
    limit: u64,
) -> std::sync::mpsc::Receiver<std::io::Result<Vec<u8>>> {
    use std::io::Read;
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = stream
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes);
        let _ = sender.send(result);
    });
    receiver
}

/// Capture bounded process output and stop the subprocess group on every exit.
/// Nonblocking pipes avoid hanging when descendants inherit stdout/stderr.
#[cfg(unix)]
pub(crate) fn bounded_output(
    command: Command,
    timeout: std::time::Duration,
    limit: u64,
) -> Result<std::process::Output, String> {
    let mut stdout = Vec::new();
    let (status, stderr) = bounded_output_into(command, timeout, limit, &mut stdout, || false)?;
    Ok(std::process::Output {
        status,
        stdout,
        stderr,
    })
}

#[cfg(unix)]
pub(crate) fn bounded_output_into(
    mut command: Command,
    timeout: std::time::Duration,
    limit: u64,
    output: &mut impl std::io::Write,
    cancelled: impl Fn() -> bool,
) -> Result<(std::process::ExitStatus, Vec<u8>), String> {
    use std::io::{ErrorKind, Read};
    use std::os::fd::AsRawFd;
    use std::os::unix::process::CommandExt;
    use std::process::{Child, Stdio};
    struct ProcessGroup(Child);
    impl Drop for ProcessGroup {
        fn drop(&mut self) {
            // SAFETY: process_group(0) creates a new group whose ID is this
            // child's PID. Only processes started for this probe join it.
            unsafe {
                libc::kill(-(self.0.id() as libc::pid_t), libc::SIGKILL);
            }
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    fn nonblocking(stream: &impl AsRawFd) -> Result<(), String> {
        let fd = stream.as_raw_fd();
        // SAFETY: fd is borrowed from a live owned pipe; fcntl only changes
        // its file status flags and neither transfers nor closes ownership.
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
            return Err("could not configure bounded process output".into());
        }
        Ok(())
    }
    fn drain(
        stream: &mut impl Read,
        output: &mut impl std::io::Write,
        count: &mut u64,
        limit: u64,
    ) -> Result<bool, String> {
        let mut chunk = [0u8; 16_384];
        for _ in 0..32 {
            match stream.read(&mut chunk) {
                Ok(0) => return Ok(true),
                Ok(n) => {
                    *count = count.saturating_add(n as u64);
                    if *count > limit {
                        return Err("process output exceeded the size limit".into());
                    }
                    output
                        .write_all(&chunk[..n])
                        .map_err(|error| error.to_string())?;
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => return Ok(false),
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(_) => return Err("could not read bounded process output".into()),
            }
        }
        Ok(false)
    }
    command
        .process_group(0)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = ProcessGroup(
        command
            .spawn()
            .map_err(|e| format!("could not execute: {e}"))?,
    );
    let mut stdout = child
        .0
        .stdout
        .take()
        .ok_or("process stdout is unavailable")?;
    let mut stderr = child
        .0
        .stderr
        .take()
        .ok_or("process stderr is unavailable")?;
    nonblocking(&stdout)?;
    nonblocking(&stderr)?;
    let deadline = std::time::Instant::now() + timeout;
    let mut stderr_bytes = Vec::new();
    let (mut stdout_count, mut stderr_count) = (0, 0);
    let (mut stdout_done, mut stderr_done) = (false, false);
    let mut status = None;
    loop {
        if cancelled() {
            return Err("Process cancelled".into());
        }
        if !stdout_done {
            stdout_done = drain(&mut stdout, output, &mut stdout_count, limit)?;
        }
        if !stderr_done {
            stderr_done = drain(
                &mut stderr,
                &mut stderr_bytes,
                &mut stderr_count,
                limit.min(1024 * 1024),
            )?;
        }
        if status.is_none() {
            status = child
                .0
                .try_wait()
                .map_err(|_| "could not inspect process status")?;
        }
        if stdout_done && stderr_done && status.is_some() {
            break;
        }
        if std::time::Instant::now() >= deadline {
            return Err("process timed out or could not complete".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    Ok((status.expect("completed process status"), stderr_bytes))
}

#[cfg(not(unix))]
pub(crate) fn bounded_output(
    mut command: Command,
    timeout: std::time::Duration,
    limit: u64,
) -> Result<std::process::Output, String> {
    use std::process::Stdio;
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("could not execute: {e}"))?;
    let stdout = output_reader(child.stdout.take().expect("piped command stdout"), limit);
    let stderr = output_reader(child.stderr.take().expect("piped command stderr"), limit);
    let deadline = std::time::Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("process timed out or could not complete".into());
            }
        }
    };
    let collect = |receiver: std::sync::mpsc::Receiver<std::io::Result<Vec<u8>>>| {
        receiver
            .recv_timeout(deadline.saturating_duration_since(std::time::Instant::now()))
            .ok()
            .and_then(Result::ok)
            .filter(|bytes| bytes.len() as u64 <= limit)
    };
    let (Some(stdout), Some(stderr)) = (collect(stdout), collect(stderr)) else {
        return Err("process output exceeded the size or time limit".into());
    };
    Ok(std::process::Output {
        status,
        stdout,
        stderr,
    })
}

fn cli_check_with_timeout(
    cli: &Path,
    timeout: std::time::Duration,
) -> (Option<String>, Option<String>) {
    let mut command = Command::new(cli);
    command.arg("--version").env("PATH", augmented_path());
    let out = match bounded_output(command, timeout, 16_384) {
        Ok(output) => output,
        Err(error) => return (None, Some(format!("version check {error}"))),
    };
    if out.status.success() {
        let mut s = String::from_utf8_lossy(&out.stdout).to_string();
        s.push_str(&String::from_utf8_lossy(&out.stderr));
        let t = s.trim().replace(|c: char| c.is_control(), " ");
        if t.is_empty() {
            (Some("ok".to_string()), None)
        } else {
            (Some(t.chars().take(160).collect()), None)
        }
    } else {
        let mut s = String::from_utf8_lossy(&out.stderr).to_string();
        if s.trim().is_empty() {
            s = String::from_utf8_lossy(&out.stdout).to_string();
        }
        if let Some(code) = out.status.code() {
            s.push_str(&format!(" (exit {code})"));
        }
        let t = s.trim().replace(|c: char| c.is_control(), " ");
        if t.is_empty() {
            (None, Some("exited unsuccessfully".to_string()))
        } else {
            (None, Some(t.chars().take(300).collect()))
        }
    }
}

/// (terminal_label, terminal_binary)
/// Resolved user terminal choice. IDs are stable per OS: macOS uses
/// `terminal|iterm|wezterm|kitty|alacritty|ghostty`, Linux uses the emulator binary name. The choice persists in
/// `<data_dir>/terminal-preference.json` so future invocations reuse it.
#[cfg(target_os = "macos")]
const KNOWN_TERMINAL_IDS: &[&str] = &[
    "terminal",
    "iterm",
    "wezterm",
    "kitty",
    "alacritty",
    "ghostty",
];

fn terminal_label(id: &str) -> String {
    match id {
        "default" => "Default terminal (automatic)".to_string(),
        "custom" => "Custom terminal".to_string(),
        "terminal" => "Terminal".to_string(),
        "iterm" => "iTerm2".to_string(),
        "wezterm" => "WezTerm".to_string(),
        "kitty" => "Kitty".to_string(),
        "alacritty" => "Alacritty".to_string(),
        "ghostty" => "Ghostty".to_string(),
        "gnome-terminal" => "GNOME Terminal".to_string(),
        "konsole" => "Konsole".to_string(),
        "xfce4-terminal" => "Xfce Terminal".to_string(),
        "x-terminal-emulator" => "Default terminal".to_string(),
        "xterm" => "XTerm".to_string(),
        "foot" => "Foot".to_string(),
        other => other.to_string(),
    }
}

/// Application bundle directory on macOS (`/Applications` or `~/Applications`).
#[cfg(target_os = "macos")]
fn mac_app_dir(bundle: &str) -> Option<PathBuf> {
    for base in [
        PathBuf::from("/Applications"),
        home_dir().join("Applications"),
    ] {
        let p = base.join(bundle);
        if p.is_dir() {
            return Some(p);
        }
    }
    None
}

/// CLI inside a macOS app bundle, falling back to `PATH`.
#[cfg(target_os = "macos")]
fn mac_bundle_cli(bundle: &str, rel: &str, name: &str) -> Option<PathBuf> {
    if let Some(p) = find_cli_binary(&[name]) {
        return Some(p);
    }
    mac_app_dir(bundle)
        .map(|d| d.join(rel))
        .filter(|p| p.is_file())
}

/// Whether a terminal choice can be launched right now.
fn is_terminal_available(id: &str) -> bool {
    if id == "custom" {
        return validate_custom_terminal(&load_terminal_settings()).is_ok();
    }
    #[cfg(target_os = "macos")]
    {
        match id {
            "terminal" => {
                find_cli_binary(&["open"]).is_some() || PathBuf::from("/usr/bin/open").is_file()
            }
            "iterm" => {
                mac_app_dir("iTerm.app").is_some()
                    && (find_cli_binary(&["osascript"]).is_some()
                        || PathBuf::from("/usr/bin/osascript").is_file())
            }
            "ghostty" => mac_app_dir("Ghostty.app").is_some(),
            "wezterm" => {
                mac_bundle_cli("WezTerm.app", "Contents/MacOS/wezterm", "wezterm").is_some()
            }
            "kitty" => mac_bundle_cli("kitty.app", "Contents/MacOS/kitty", "kitty").is_some(),
            "alacritty" => {
                mac_bundle_cli("Alacritty.app", "Contents/MacOS/alacritty", "alacritty").is_some()
            }
            _ => false,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        if id.contains('/') {
            return PathBuf::from(id).is_file();
        }
        find_cli_binary(&[id]).is_some()
    }
}

#[cfg(not(target_os = "macos"))]
fn linux_terminal_candidates() -> Vec<String> {
    let mut ids = Vec::new();
    if let Ok(t) = std::env::var("TERMINAL") {
        let t = t.trim();
        if !t.is_empty() {
            ids.push(t.to_string());
        }
    }
    for n in [
        "x-terminal-emulator",
        "gnome-terminal",
        "konsole",
        "xfce4-terminal",
        "alacritty",
        "kitty",
        "wezterm",
        "foot",
        "ghostty",
        "xterm",
    ] {
        ids.push(n.to_string());
    }
    let mut seen = std::collections::HashSet::new();
    ids.retain(|id| seen.insert(id.clone()));
    ids.into_iter()
        .filter(|id| is_terminal_available(id))
        .collect()
}

/// Every choice shown in the picker, with live availability.
fn available_terminals() -> Vec<Value> {
    #[cfg(target_os = "macos")]
    let choices: Vec<(String, bool)> = KNOWN_TERMINAL_IDS
        .iter()
        .map(|id| (id.to_string(), is_terminal_available(id)))
        .collect();
    // Linux candidates are only the emulators found on PATH.
    #[cfg(not(target_os = "macos"))]
    let choices: Vec<(String, bool)> = linux_terminal_candidates()
        .into_iter()
        .map(|id| (id, true))
        .collect();
    let mut choices = choices;
    if let Some(saved) = load_terminal_pref().filter(|id| id != "default" && id != "custom") {
        if !choices.iter().any(|(id, _)| id == &saved) {
            choices.push((saved.clone(), is_terminal_available(&saved)));
        }
    }
    choices.insert(0, ("default".to_string(), true));
    if load_terminal_settings().custom_path.is_some() {
        choices.push(("custom".to_string(), is_terminal_available("custom")));
    }
    choices
        .into_iter()
        .map(|(id, available)| json!({ "id": id, "label": terminal_label(&id), "available": available }))
        .collect()
}

fn first_available_terminal() -> Option<String> {
    #[cfg(target_os = "macos")]
    let first = KNOWN_TERMINAL_IDS
        .iter()
        .find(|id| is_terminal_available(id))
        .map(|s| s.to_string());
    #[cfg(not(target_os = "macos"))]
    let first = linux_terminal_candidates().into_iter().next();
    first
}

/// Built-in default when nothing is saved.
fn default_terminal_id() -> String {
    #[cfg(target_os = "macos")]
    let id = "terminal".to_string();
    #[cfg(not(target_os = "macos"))]
    let id = first_available_terminal().unwrap_or_default();
    id
}

fn terminal_pref_path() -> PathBuf {
    db::data_dir().join("terminal-preference.json")
}

#[derive(Clone, Default, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalSettings {
    terminal: Option<String>,
    custom_path: Option<String>,
    custom_args: Option<Vec<String>>,
}

fn read_terminal_settings(path: &Path) -> TerminalSettings {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn load_terminal_settings() -> TerminalSettings {
    read_terminal_settings(&terminal_pref_path())
}

fn load_terminal_pref() -> Option<String> {
    load_terminal_settings()
        .terminal
        .filter(|s| !s.trim().is_empty())
}

fn validate_terminal_id(id: &str) -> Result<(), String> {
    let t = id.trim();
    #[cfg(not(target_os = "macos"))]
    if Path::new(t).is_absolute() && t.len() <= 4096 && !t.chars().any(|c| c.is_control()) {
        return if executable_file(Path::new(t)) {
            Ok(())
        } else {
            Err("Terminal executable is unavailable.".into())
        };
    }
    if t == "default" || t == "custom" {
        return Ok(());
    }
    if t.is_empty() || t.len() > 64 || t.chars().any(|c| c.is_control()) {
        return Err("Unknown terminal.".to_string());
    }
    #[cfg(target_os = "macos")]
    if !KNOWN_TERMINAL_IDS.contains(&t) {
        return Err("Unknown terminal.".to_string());
    }
    #[cfg(not(target_os = "macos"))]
    if !t
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '+' | '.'))
    {
        return Err("Unknown terminal.".to_string());
    }
    Ok(())
}

fn executable_file(path: &Path) -> bool {
    let Ok(metadata) = path.metadata() else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o111 == 0 {
            return false;
        }
    }
    true
}

fn validate_custom_terminal(settings: &TerminalSettings) -> Result<(), String> {
    let path = settings.custom_path.as_deref().unwrap_or("");
    if !Path::new(path).is_absolute()
        || path.chars().any(|c| c.is_control())
        || !executable_file(Path::new(path))
    {
        return Err("Choose an existing terminal executable using its absolute path.".into());
    }
    let args = settings.custom_args.as_deref().unwrap_or(&[]);
    if args.len() > 64
        || args
            .iter()
            .any(|arg| arg.len() > 4096 || arg.contains('\0'))
        || args.iter().filter(|arg| arg.as_str() == "{script}").count() != 1
    {
        return Err(
            "Launch arguments must include {script} exactly once as a separate argument.".into(),
        );
    }
    Ok(())
}

fn write_terminal_settings(path: &Path, settings: &TerminalSettings) -> Result<(), String> {
    use std::io::Write;
    let dir = path.parent().ok_or("Invalid settings path")?;
    std::fs::create_dir_all(dir).map_err(|e| format!("Could not save terminal preference: {e}"))?;
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    serde_json::to_writer(&mut file, settings).map_err(|e| e.to_string())?;
    file.flush().map_err(|e| e.to_string())?;
    file.persist(path)
        .map_err(|e| format!("Could not save terminal preference: {e}"))?;
    Ok(())
}

fn save_terminal_pref(
    id: &str,
    custom_path: Option<String>,
    custom_args: Option<Vec<String>>,
) -> Result<(), String> {
    let settings =
        updated_terminal_settings(load_terminal_settings(), id, custom_path, custom_args)?;
    write_terminal_settings(&terminal_pref_path(), &settings)
}

fn updated_terminal_settings(
    mut settings: TerminalSettings,
    id: &str,
    custom_path: Option<String>,
    custom_args: Option<Vec<String>>,
) -> Result<TerminalSettings, String> {
    validate_terminal_id(id)?;
    settings.terminal = Some(id.trim().to_string());
    if let Some(path) = custom_path {
        settings.custom_path = Some(path.trim().to_string());
    }
    if let Some(args) = custom_args {
        settings.custom_args = Some(args);
    }
    if id.trim() == "custom" {
        validate_custom_terminal(&settings)?;
    }
    Ok(settings)
}

/// Effective terminal: explicit request → saved preference → default.
/// Returns `(id, fell_back)`; `None` when nothing can launch.
fn resolve_terminal(requested: Option<&str>) -> (Option<String>, bool) {
    resolve_terminal_choice(
        requested,
        load_terminal_pref(),
        default_terminal_id(),
        first_available_terminal(),
        is_terminal_available,
    )
}

fn resolve_terminal_choice(
    requested: Option<&str>,
    saved: Option<String>,
    default: String,
    first: Option<String>,
    available: impl Fn(&str) -> bool,
) -> (Option<String>, bool) {
    let want = requested
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or(saved)
        .filter(|id| id != "default");
    if let Some(ref id) = want {
        if available(id) {
            return (want, false);
        }
    }
    let fell_back = want.is_some();
    if !default.is_empty() && available(&default) {
        return (Some(default), fell_back);
    }
    (first, fell_back)
}

// Session row + resume plan

struct SessionRow {
    family: String,
    product: String,
    external_id: String,
    source_uri: String,
    cwd: String,
    project: String,
    /// SSH host for sessions mirrored from a remote machine.
    host: Option<String>,
}

fn load_session_row(conn: &rusqlite::Connection, id: i64) -> Result<SessionRow, String> {
    let mut stmt = conn
        .prepare(
            "SELECT s.external_id, s.source_uri, s.source_format, s.cwd, \
              a.family, a.product, w.path AS project, s.host \
             FROM session s JOIN agent a ON a.id=s.agent_id \
             LEFT JOIN workspace w ON w.id=s.workspace_id \
             WHERE s.id=?1",
        )
        .map_err(|e| format!("Could not prepare query: {e}"))?;
    let row = stmt
        .query_row([id], |r| {
            Ok((
                r.get::<_, Option<String>>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, Option<String>>(7)?,
            ))
        })
        .map_err(|_| "Session not found".to_string())?;
    Ok(SessionRow {
        external_id: row.0.unwrap_or_default(),
        source_uri: row.1,
        cwd: row.2.unwrap_or_default(),
        family: row.3,
        product: row.4.unwrap_or_default(),
        project: row.5.unwrap_or_default(),
        host: row.6.filter(|h| !h.is_empty()),
    })
}

struct ResumePlan {
    binary: String,
    args: Vec<String>,
    cwd: PathBuf,
    cwd_fallback: bool,
    env: HashMap<String, String>,
    display: String,
    warnings: Vec<String>,
    source_file: PathBuf,
    resume_key: String,
    profile: Option<String>,
    /// Set for remote sessions: the plan runs `ssh -t <host> …` locally.
    remote: Option<RemoteTarget>,
}

struct RemoteTarget {
    host: String,
    /// Agent binary on the host (`binary` is `ssh` for remote plans).
    agent: String,
}

fn split_source_uri(source_uri: &str) -> Result<(String, PathBuf, Option<String>), String> {
    let pos = source_uri
        .find("://")
        .ok_or_else(|| "Session source is unavailable.".to_string())?;
    let family = source_uri[..pos].to_string();
    let rest = &source_uri[pos + 3..];
    if family.is_empty() || rest.is_empty() {
        return Err("Session source is unavailable.".to_string());
    }
    // opencode/hermes append `#{id}` to a `.db` path.
    if family == "opencode" || family == "hermes" {
        if let Some((path, frag)) = rest.rsplit_once('#') {
            if !path.is_empty() && !frag.is_empty() {
                return Ok((family, PathBuf::from(path), Some(frag.to_string())));
            }
        }
    }
    Ok((family, PathBuf::from(rest), None))
}

fn normalized_slashes(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

fn prefix_before<'a>(hay: &'a str, needle: &str) -> Option<&'a str> {
    hay.find(needle).map(|i| &hay[..i])
}

fn derive_resume_key(
    family: &str,
    external_id: &str,
    source_file: &Path,
    fragment: Option<&str>,
) -> Result<String, String> {
    let ext = external_id.trim().to_string();
    match family {
        "cline" => {
            if !source_file
                .file_name()
                .is_some_and(|n| n.to_string_lossy().ends_with(".messages.json"))
            {
                return Err("Resume this Cline task from History in its original editor. The current Cline CLI resumes SDK sessions, not editor task files.".into());
            }
            validate_resume_key(&ext)?;
            Ok(ext)
        }
        "opencode" => {
            let key = fragment
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&ext)
                .to_string();
            if !key.starts_with("ses_") {
                return Err("OpenCode session identifier is missing.".to_string());
            }
            validate_resume_key(&key)?;
            Ok(key)
        }
        "hermes" => {
            let key = fragment
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&ext)
                .to_string();
            validate_resume_key(&key)?;
            Ok(key)
        }
        "muse" => {
            // Never the file stem ("session"). Parent dir is the UUID.
            let uuid = source_file
                .parent()
                .and_then(|p| p.file_name())
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if !looks_like_uuid(&uuid) {
                return Err("Muse session identifier is missing.".to_string());
            }
            Ok(uuid)
        }
        "antigravity" => {
            if looks_like_uuid(&ext)
                || (!ext.is_empty()
                    && !ext.eq_ignore_ascii_case("transcript")
                    && !ext.starts_with('-'))
            {
                // Prefer stored id, but it must be UUID-shaped when present.
                if looks_like_uuid(&ext) {
                    return Ok(ext);
                }
            }
            // Fall back to brain/<uuid>/ segment.
            let norm = normalized_slashes(source_file);
            if let Some(after) = norm.split("/brain/").nth(1) {
                let seg = after.split('/').next().unwrap_or("").trim().to_string();
                if looks_like_uuid(&seg) {
                    return Ok(seg);
                }
            }
            // Last resort: any UUID-looking path segment.
            for seg in source_file
                .components()
                .filter_map(|c| c.as_os_str().to_str().map(str::to_string))
            {
                if looks_like_uuid(&seg) {
                    return Ok(seg);
                }
            }
            Err("Antigravity conversation identifier is missing.".to_string())
        }
        "codex" => {
            if !ext.is_empty() {
                validate_resume_key(&ext)?;
                return Ok(ext);
            }
            // Derive from rollout-<ts>-<uuid>.jsonl
            let stem = source_file
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("");
            let parts: Vec<&str> = stem.split('-').collect();
            if parts.len() >= 5 {
                let candidate = parts[parts.len() - 5..].join("-");
                if looks_like_uuid(&candidate) {
                    return Ok(candidate);
                }
            }
            Err("Codex session identifier is missing.".to_string())
        }
        "claude" => {
            if !ext.is_empty() {
                validate_resume_key(&ext)?;
                return Ok(ext);
            }
            let stem = source_file
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if looks_like_uuid(&stem) {
                return Ok(stem);
            }
            Err("Claude session identifier is missing.".to_string())
        }
        "pi" => {
            if !ext.is_empty() {
                validate_resume_key(&ext)?;
                return Ok(ext);
            }
            // <timestamp>_<uuid>.jsonl → UUID suffix.
            let stem = source_file
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("");
            if let Some((_, uuid)) = stem.rsplit_once('_') {
                if !uuid.trim().is_empty() {
                    validate_resume_key(uuid.trim())?;
                    return Ok(uuid.trim().to_string());
                }
            }
            // Absolute path always works with `pi --session <path>`.
            Ok(source_file.to_string_lossy().to_string())
        }
        "commandcode" => {
            if !ext.is_empty() {
                validate_resume_key(&ext)?;
                return Ok(ext);
            }
            let stem = source_file
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if !stem.is_empty() {
                validate_resume_key(&stem)?;
                return Ok(stem);
            }
            Ok(source_file.to_string_lossy().to_string())
        }
        _ => Err("Unknown agent family.".to_string()),
    }
}

fn build_plan(row: &SessionRow) -> Result<ResumePlan, String> {
    if row.source_uri.starts_with("hession-retired://") {
        return Err("The native history file now belongs to another session. Use Continue in… to start from this saved transcript.".into());
    }
    if row.source_uri.starts_with("hession-sync://") {
        return Err("This is a library copy received through private sync, not a native harness session. Use Continue in… to start a new session here, or resume on its original machine.".into());
    }
    if !RESUME_FAMILIES.contains(&row.family.as_str()) {
        return Err("Unknown agent family.".to_string());
    }
    let (_uri_family, source_file, fragment) = split_source_uri(&row.source_uri)?;
    // Remote sessions are read from a local mirror, but identifiers and
    // environment overrides must use the path on the host.
    let key_file = match &row.host {
        Some(_) => crate::remote::from_mirror(&source_file)
            .map(|(_, remote)| PathBuf::from(remote))
            .unwrap_or_else(|| source_file.clone()),
        None => source_file.clone(),
    };
    let resume_key = derive_resume_key(
        &row.family,
        &row.external_id,
        &key_file,
        fragment.as_deref(),
    )?;

    // Binary + args per family (verbatim flag dialects).
    let (binary, args, profile): (String, Vec<String>, Option<String>) = match row.family.as_str() {
        "cline" => (
            "cline".into(),
            vec!["--id".into(), resume_key.clone(), "--tui".into()],
            None,
        ),
        "codex" => (
            "codex".into(),
            vec!["resume".into(), resume_key.clone()],
            None,
        ),
        "claude" => (
            "claude".into(),
            vec!["--resume".into(), resume_key.clone()],
            None,
        ),
        "opencode" => (
            "opencode".into(),
            vec!["--session".into(), resume_key.clone()],
            None,
        ),
        "hermes" => {
            // Profile comes from .../profiles/<name>/state.db
            let norm = normalized_slashes(&key_file);
            let mut prof = None;
            if let Some(after) = norm.split("/profiles/").nth(1) {
                let name = after.split('/').next().unwrap_or("").trim();
                if !name.is_empty() && name != "state.db" {
                    prof = Some(name.to_string());
                }
            }
            if prof.is_none() && key_file.file_name().and_then(|s| s.to_str()) == Some("state.db") {
                prof = Some("default".into());
            }
            let a = if let Some(p) = prof.clone() {
                vec!["-p".into(), p, "--resume".into(), resume_key.clone()]
            } else {
                vec!["--resume".into(), resume_key.clone()]
            };
            ("hermes".into(), a, prof)
        }
        "pi" => (
            "pi".into(),
            vec!["--session".into(), resume_key.clone()],
            None,
        ),
        "commandcode" => (
            "commandcode".into(),
            vec!["--session".into(), resume_key.clone()],
            None,
        ),
        "muse" => (
            "muse".into(),
            vec!["resume".into(), resume_key.clone()],
            None,
        ),
        "antigravity" => (
            "agy".into(),
            vec!["--conversation".into(), resume_key.clone()],
            None,
        ),
        _ => return Err("Unknown agent family.".to_string()),
    };

    if let Some(host) = &row.host {
        return Ok(remote_plan(
            row,
            host,
            &key_file,
            binary,
            args,
            profile,
            source_file,
            resume_key,
        ));
    }

    // Working directory: recorded cwd → workspace → HOME.
    let mut warnings = Vec::new();
    let mut cwd = PathBuf::from(row.cwd.trim());
    if cwd.as_os_str().is_empty() {
        cwd = PathBuf::from(row.project.trim());
    }
    let mut cwd_fallback = false;
    if cwd.as_os_str().is_empty() || !cwd.is_dir() {
        if !row.cwd.trim().is_empty() || !row.project.trim().is_empty() {
            warnings.push("Workspace folder is unavailable; using home directory.".to_string());
        }
        cwd = home_dir();
        cwd_fallback = true;
    }

    // Env overrides so the CLI looks at the same root that was imported.
    let mut env: HashMap<String, String> = HashMap::new();
    let norm = normalized_slashes(&source_file);
    match row.family.as_str() {
        "codex" => {
            if let Some(root) = prefix_before(&norm, "/sessions/") {
                let def = normalized_slashes(&default_codex_home());
                if !root.is_empty() && root != def {
                    env.insert("CODEX_HOME".into(), root.into());
                }
            }
        }
        "claude" => {
            if let Some(root) = prefix_before(&norm, "/projects/") {
                let def = normalized_slashes(&default_claude_dir());
                if !root.is_empty() && root != def {
                    env.insert("CLAUDE_CONFIG_DIR".into(), root.into());
                }
            }
        }
        "pi" => {
            if let Some(root) = prefix_before(&norm, "/sessions/") {
                let def = normalized_slashes(&default_pi_dir());
                if !root.is_empty() && root != def {
                    env.insert("PI_CODING_AGENT_DIR".into(), root.into());
                }
            }
        }
        "commandcode" => {
            if let Some(root) = prefix_before(&norm, "/projects/") {
                let def = normalized_slashes(&default_commandcode_home());
                if !root.is_empty() && root != def {
                    env.insert("COMMANDCODE_HOME".into(), root.into());
                }
            }
        }
        "muse" => {
            if let Some(root) = prefix_before(&norm, "/muse/sessions/") {
                let def = normalized_slashes(&default_xdg_data());
                if !root.is_empty() && root != def {
                    env.insert("XDG_DATA_HOME".into(), root.into());
                }
            }
        }
        "antigravity" => {
            if let Some(root) = prefix_before(&norm, "/brain/") {
                if !root.is_empty() {
                    env.insert("ANTIGRAVITY_HOME".into(), root.into());
                }
            }
        }
        "opencode" => {
            // <xdg>/opencode/opencode.db
            if let Some(root) = prefix_before(&norm, "/opencode/opencode.db") {
                let def = normalized_slashes(&default_xdg_data());
                if !root.is_empty() && root != def {
                    env.insert("XDG_DATA_HOME".into(), root.into());
                }
            }
        }
        "cline" => {
            env.extend(crate::importer::cline_resume_environment(&source_file));
        }
        "hermes" => {
            // Pin the database's home even for the default profile: the CLI's
            // active profile or inherited HERMES_HOME may point elsewhere.
            if source_file.file_name().and_then(|s| s.to_str()) == Some("state.db") {
                if let Some(parent) = source_file.parent() {
                    env.insert("HERMES_HOME".into(), normalized_slashes(parent));
                }
            } else if let Some(root) = prefix_before(&norm, "/profiles/") {
                if !root.is_empty() {
                    env.insert("HERMES_HOME".into(), root.into());
                }
            }
        }
        _ => {}
    }

    let display = display_command(&cwd, &binary, &args);
    if cwd_fallback {
        warnings.push("Launching outside the original workspace.".to_string());
    }

    Ok(ResumePlan {
        binary,
        args,
        cwd,
        cwd_fallback,
        env,
        display,
        warnings,
        source_file,
        resume_key,
        profile: profile.clone(),
        remote: None,
    })
}

/// Plan for a session mirrored from `host`: a local terminal runs
/// `ssh -t host …`, which resumes the agent in the recorded remote cwd.
#[allow(clippy::too_many_arguments)]
fn remote_plan(
    row: &SessionRow,
    host: &str,
    remote_file: &Path,
    agent: String,
    agent_args: Vec<String>,
    profile: Option<String>,
    source_file: PathBuf,
    resume_key: String,
) -> ResumePlan {
    // Workspace paths of remote sessions are stored as `host:/path`.
    let project = row.project.trim();
    let project = project.strip_prefix(&format!("{host}:")).unwrap_or(project);
    let cwd = Some(row.cwd.trim())
        .filter(|c| !c.is_empty())
        .unwrap_or(project);
    let mut warnings = Vec::new();
    if cwd.is_empty() {
        warnings.push(
            "Workspace folder is unknown; the session opens in the home directory on the host."
                .to_string(),
        );
    }
    // Only Hermes is pinned explicitly: for the other agents, the host's own
    // environment already points at the store the session was mirrored from.
    let mut env = HashMap::new();
    if row.family == "hermes" {
        let home = if remote_file.file_name().and_then(|s| s.to_str()) == Some("state.db") {
            remote_file.parent().map(normalized_slashes)
        } else {
            prefix_before(&normalized_slashes(remote_file), "/profiles/").map(str::to_string)
        };
        if let Some(home) = home.filter(|h| !h.is_empty()) {
            env.insert("HERMES_HOME".to_string(), home);
        }
    }
    let mut env_list: Vec<(String, String)> = env.clone().into_iter().collect();
    env_list.sort();
    let remote_cwd = if cwd.is_empty() { "~" } else { cwd };
    let command = crate::remote::resume_command(remote_cwd, &env_list, &agent, &agent_args);
    // The copyable form stays readable; the launched form also handles csh
    // login shells and keeps the terminal open afterwards.
    let mut readable = String::new();
    for (key, value) in &env_list {
        readable.push_str(&format!("{key}={} ", posix_quote(value)));
    }
    readable.push_str(&posix_quote(&agent));
    for arg in &agent_args {
        readable.push(' ');
        readable.push_str(&posix_quote(arg));
    }
    let display = format!(
        "ssh -t {} {}",
        posix_quote(host),
        posix_quote(&format!("cd {} && {readable}", posix_quote(remote_cwd)))
    );
    ResumePlan {
        binary: "ssh".into(),
        args: vec!["-t".into(), host.to_string(), command],
        cwd: home_dir(),
        cwd_fallback: cwd.is_empty(),
        env: HashMap::new(),
        display,
        warnings,
        source_file,
        resume_key,
        profile,
        remote: Some(RemoteTarget {
            host: host.to_string(),
            agent,
        }),
    }
}

/// Local executable for a plan and the binary name to show: the agent CLI,
/// or `ssh` for remote plans.
fn plan_binary(plan: &ResumePlan, family: &str) -> (Option<PathBuf>, String) {
    if plan.remote.is_some() {
        return (find_cli_binary(&["ssh"]), "ssh".to_string());
    }
    let cli_path = find_cli_binary(cli_candidates(family));
    let binary_used = cli_path
        .as_ref()
        .and_then(|p| p.file_stem())
        .and_then(|s| s.to_str())
        .filter(|_| matches!(family, "commandcode" | "antigravity"))
        .unwrap_or(&plan.binary)
        .to_string();
    (cli_path, binary_used)
}

// Preflight + spawn

fn preflight(db_path: &Path, id: i64, terminal: Option<&str>) -> Result<Value, String> {
    let conn = open_db(db_path)?;
    let row = load_session_row(&conn, id)?;
    let plan = build_plan(&row)?;

    let (cli_path, binary_used) = plan_binary(&plan, &row.family);
    let cli_found = cli_path.is_some();
    let mut warnings = plan.warnings.clone();
    let mut version: Option<String> = None;
    let mut cli_error: Option<String> = None;
    if let Some(remote) = &plan.remote {
        if !cli_found {
            warnings.push("`ssh` was not found on this computer.".to_string());
        }
        match crate::remote::remote_command_exists(&remote.host, &remote.agent) {
            Ok(true) => {}
            Ok(false) => warnings.push(format!(
                "`{}` was not found on {}.",
                remote.agent, remote.host
            )),
            Err(error) => warnings.push(format!("Could not check {}: {error}", remote.host)),
        }
    } else if let Some(ref p) = cli_path {
        let (v, e) = cli_check(p);
        version = v;
        cli_error = e;
        if let Some(ref err) = cli_error {
            warnings.push(format!("Agent CLI failed to run: {err}"));
        }
        if row.family == "muse" {
            let v = version.clone().unwrap_or_default().to_lowercase();
            if !v.contains("muse") {
                warnings.push("The `muse` command found may not be Muse Code.".to_string());
            }
        }
    }
    let source_exists = plan.source_file.is_file();
    if !source_exists {
        warnings.push("Original session file is missing; resume may fail.".to_string());
    }
    // A remote cwd cannot be checked locally; the launcher falls back on the host.
    let cwd_exists = plan.remote.is_some() || plan.cwd.is_dir();
    let (terminal_id, terminal_fallback) = resolve_terminal(terminal);
    if terminal_fallback {
        if let Some(ref tid) = terminal_id {
            warnings.push(format!(
                "Saved terminal is not installed; using {} instead.",
                terminal_label(tid)
            ));
        }
    }
    let terminal_label = terminal_id.as_deref().map(terminal_label);

    // Rebuild display with the actual binary that will run.
    let args = plan.args.clone();
    let display = if plan.remote.is_some() {
        plan.display.clone()
    } else {
        display_command(&plan.cwd, &binary_used, &args)
    };

    Ok(json!({
        "ok": true,
        "id": id,
        "family": row.family,
        "product": if row.product.is_empty() { Value::Null } else { Value::String(row.product) },
        "binary": binary_used,
        "args": args,
        "cwd": plan.cwd.to_string_lossy(),
        "host": plan.remote.as_ref().map(|r| r.host.clone()),
        "cwdExists": cwd_exists,
        "cwdFallback": plan.cwd_fallback,
        "cliFound": cli_found,
        "cliPath": cli_path.map(|p| p.to_string_lossy().to_string()),
        "cliVersion": version,
        "cliWorks": cli_error.is_none(),
        "cliError": cli_error,
        "sourceExists": source_exists,
        "terminal": terminal_label,
        "terminalId": terminal_id,
        "terminalFallback": terminal_fallback,
        "terminalPreference": load_terminal_pref(),
        "displayCommand": display,
        "env": plan.env,
        "resumeKey": plan.resume_key,
        "profile": plan.profile,
        "warnings": warnings,
    }))
}

/// AppleScript double-quoted string escaping (AppleScript path only).
#[cfg(target_os = "macos")]
fn applescript_quote(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

/// Shell launcher body shared by every script-file launcher: cd, env, CLI,
/// then a login shell so the window stays open after the agent exits.
fn launcher_script_text(plan: &ResumePlan, cli_path: &Path) -> String {
    let mut script = String::from("#!/bin/sh\n");
    // `open` strips our environment (LaunchServices), and GUI apps inherit a
    // skeletal PATH, so pin the full user PATH here. Without it, shims like
    // nvm's `node` fail with `env: node: No such file or directory`.
    script.push_str(&format!("export PATH={}\n", posix_quote(&augmented_path())));
    script.push_str(&format!(
        "cd {} || exit 1\n",
        posix_quote(&plan.cwd.to_string_lossy())
    ));
    // Deterministic order for stable output.
    let mut env: Vec<(&String, &String)> = plan.env.iter().collect();
    env.sort_by(|a, b| a.0.cmp(b.0));
    for (k, v) in env {
        script.push_str(&format!("export {}={}\n", posix_quote(k), posix_quote(v)));
    }
    script.push_str(&posix_quote(&cli_path.to_string_lossy()));
    for a in &plan.args {
        script.push(' ');
        script.push_str(&posix_quote(a));
    }
    // Keep the window open after the agent exits so errors stay visible.
    script.push_str("\nexec \"${SHELL:-/bin/sh}\"\n");
    script
}

/// Write a launcher script to the temp dir (`.command` for Terminal.app,
/// `.sh` for wrappers run by other terminals).
fn write_launcher_file(plan: &ResumePlan, cli_path: &Path, ext: &str) -> Result<PathBuf, String> {
    use std::time::{SystemTime, UNIX_EPOCH};

    let script = launcher_script_text(plan, cli_path);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let file = std::env::temp_dir().join(format!(
        "{}-resume-{}-{}.{}",
        crate::brand::SLUG,
        std::process::id(),
        nanos,
        ext
    ));
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o700);
    }
    options
        .open(&file)
        .and_then(|mut f| f.write_all(script.as_bytes()))
        .map_err(|e| format!("Could not write launcher script: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o700));
    }
    // Best-effort cleanup of stale launchers (older than 7 days).
    if let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) {
        let now = SystemTime::now();
        for entry in entries.flatten() {
            let path = entry.path();
            let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if !name.starts_with(&format!("{}-resume-", crate::brand::SLUG)) {
                continue;
            }
            if !(name.ends_with(".command") || name.ends_with(".sh")) {
                continue;
            }
            if path == file {
                continue;
            }
            let old = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| now.duration_since(t).ok())
                .is_some_and(|d| d.as_secs() > 7 * 24 * 3600);
            if old {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
    Ok(file)
}

/// macOS `.command` launcher: opening a script file with `open` runs it in
/// Terminal.app without Apple Events, so no Automation permission prompt
/// (osascript → Terminal fails with error -1743 when denied).
#[cfg(target_os = "macos")]
fn write_macos_command_file(plan: &ResumePlan, cli_path: &Path) -> Result<PathBuf, String> {
    write_launcher_file(plan, cli_path, "command")
}

/// iTerm2 via AppleScript (`create window ... command`). iTerm2 exposes no
/// permission-free CLI for running a command, so an explicit user choice of
/// iTerm2 is the one case that needs the one-time Automation grant. The
/// wrapper path is the only interpolated value (single-quoted by construction
/// of the temp path plus AppleScript string escaping).
#[cfg(target_os = "macos")]
fn spawn_iterm(plan: &ResumePlan, cli_path: &Path) -> Result<String, String> {
    if mac_app_dir("iTerm.app").is_none() {
        return Err("iTerm2 is not installed.".to_string());
    }
    let wrapper = write_launcher_file(plan, cli_path, "sh")?;
    let quoted = applescript_quote(&wrapper.to_string_lossy());
    let script = format!(
        "tell application \"iTerm\" to create window with default profile command {quoted}"
    );
    let out = Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(&script)
        .output()
        .map_err(|e| format!("Could not open iTerm2: {e}"))?;
    if out.status.success() {
        return Ok("iTerm2".to_string());
    }
    let err = String::from_utf8_lossy(&out.stderr).to_string();
    if err.contains("-1743") || err.contains("Not authorised") || err.contains("not authorized") {
        return Err("iTerm2 blocked automation. Allow it in System Settings → Privacy & Security → Automation, then try again.".to_string());
    }
    let short: String = err.trim().chars().take(200).collect();
    if short.is_empty() {
        return Err("Could not open iTerm2.".to_string());
    }
    Err(format!("Could not open iTerm2: {short}"))
}

// Pass each argument directly to the terminal; no user-provided shell template.
fn custom_terminal_command(settings: &TerminalSettings, script: &Path) -> Result<Command, String> {
    validate_custom_terminal(settings)?;
    let mut command = Command::new(settings.custom_path.as_deref().unwrap_or_default());
    for arg in settings.custom_args.as_deref().unwrap_or(&[]) {
        if arg == "{script}" {
            command.arg(script);
        } else {
            command.arg(arg);
        }
    }
    Ok(command)
}

fn spawn_custom_plan(plan: &ResumePlan, cli_path: &Path) -> Result<String, String> {
    let settings = load_terminal_settings();
    validate_custom_terminal(&settings)?;
    let script = write_launcher_file(plan, cli_path, "sh")?;
    let mut command = custom_terminal_command(&settings, &script)?;
    command.current_dir(&plan.cwd).env("PATH", augmented_path());
    for (key, value) in &plan.env {
        command.env(key, value);
    }
    command
        .spawn()
        .map_err(|e| format!("Could not open custom terminal: {e}"))?;
    Ok(terminal_label("custom"))
}

/// Open a terminal running the plan. Spawning uses the resolved absolute CLI
/// path; the displayed command keeps the plain binary name.
#[cfg(target_os = "macos")]
fn spawn_plan(plan: &ResumePlan, cli_path: &Path, terminal_id: &str) -> Result<String, String> {
    if terminal_id == "custom" {
        return spawn_custom_plan(plan, cli_path);
    }
    match terminal_id {
        "iterm" => spawn_iterm(plan, cli_path),
        "wezterm" => {
            let bin = mac_bundle_cli("WezTerm.app", "Contents/MacOS/wezterm", "wezterm")
                .ok_or_else(|| "WezTerm is not installed.".to_string())?;
            let mut cmd = Command::new(&bin);
            cmd.arg("start")
                .arg("--cwd")
                .arg(&plan.cwd)
                .arg("--")
                .arg(cli_path);
            for a in &plan.args {
                cmd.arg(a);
            }
            for (k, v) in &plan.env {
                cmd.env(k, v);
            }
            cmd.env("PATH", augmented_path());
            cmd.spawn()
                .map_err(|e| format!("Could not open WezTerm: {e}"))?;
            Ok("WezTerm".to_string())
        }
        "kitty" => {
            let bin = mac_bundle_cli("kitty.app", "Contents/MacOS/kitty", "kitty")
                .ok_or_else(|| "Kitty is not installed.".to_string())?;
            let mut cmd = Command::new(&bin);
            cmd.arg("--directory").arg(&plan.cwd).arg(cli_path);
            for a in &plan.args {
                cmd.arg(a);
            }
            for (k, v) in &plan.env {
                cmd.env(k, v);
            }
            cmd.env("PATH", augmented_path());
            cmd.spawn()
                .map_err(|e| format!("Could not open Kitty: {e}"))?;
            Ok("Kitty".to_string())
        }
        "alacritty" => {
            let bin = mac_bundle_cli("Alacritty.app", "Contents/MacOS/alacritty", "alacritty")
                .ok_or_else(|| "Alacritty is not installed.".to_string())?;
            let mut cmd = Command::new(&bin);
            cmd.arg("--working-directory")
                .arg(&plan.cwd)
                .arg("-e")
                .arg(cli_path);
            for a in &plan.args {
                cmd.arg(a);
            }
            for (k, v) in &plan.env {
                cmd.env(k, v);
            }
            cmd.env("PATH", augmented_path());
            cmd.spawn()
                .map_err(|e| format!("Could not open Alacritty: {e}"))?;
            Ok("Alacritty".to_string())
        }
        "ghostty" => {
            let app = mac_app_dir("Ghostty.app")
                .ok_or_else(|| "Ghostty is not installed.".to_string())?;
            // `open` cannot pass env, so env rides in the wrapper script.
            let wrapper = write_launcher_file(plan, cli_path, "sh")?;
            let open = find_cli_binary(&["open"]).unwrap_or_else(|| PathBuf::from("/usr/bin/open"));
            Command::new(&open)
                .arg("-n")
                .arg("-a")
                .arg(&app)
                .arg("--args")
                .arg(format!(
                    "--working-directory={}",
                    plan.cwd.to_string_lossy()
                ))
                .arg("-e")
                .arg("/bin/sh")
                .arg(&wrapper)
                .spawn()
                .map_err(|e| format!("Could not open Ghostty: {e}"))?;
            Ok("Ghostty".to_string())
        }
        _ => {
            // No AppleScript: a `.command` script opened with `open` needs no
            // Automation permission (fixes -1743 "Not authorised to send Apple
            // events to Terminal").
            let file = write_macos_command_file(plan, cli_path)?;
            let open = find_cli_binary(&["open"]).unwrap_or_else(|| PathBuf::from("/usr/bin/open"));
            Command::new(&open)
                .arg(&file)
                .spawn()
                .map_err(|e| format!("Could not open Terminal: {e}"))?;
            Ok("Terminal".to_string())
        }
    }
}

/// Open a terminal running the plan. Spawning uses the resolved absolute CLI
/// path; the displayed command keeps the plain binary name.
#[cfg(not(target_os = "macos"))]
fn spawn_plan(plan: &ResumePlan, cli_path: &Path, terminal_id: &str) -> Result<String, String> {
    if terminal_id == "custom" {
        return spawn_custom_plan(plan, cli_path);
    }
    if !is_terminal_available(terminal_id) {
        return Err("Selected terminal is not installed.".to_string());
    }
    let term = if terminal_id.contains('/') {
        PathBuf::from(terminal_id)
    } else {
        find_cli_binary(&[terminal_id])
            .ok_or_else(|| "Selected terminal is not installed.".to_string())?
    };
    let label = terminal_label(terminal_id);
    let bin = cli_path.to_string_lossy().to_string();
    let mut inner = format!(
        "cd {} && exec {}",
        posix_quote(&plan.cwd.to_string_lossy()),
        posix_quote(&bin)
    );
    for a in &plan.args {
        inner.push(' ');
        inner.push_str(&posix_quote(a));
    }
    // Keep the window open after exit for error inspection.
    let script = format!("{inner}; exec \"${{SHELL:-/bin/bash}}\"");
    let mut cmd = Command::new(&term);
    // Labels are presentation strings (e.g. "GNOME Terminal"). Match the
    // executable name, including when $TERMINAL is an absolute path.
    match term.file_name().and_then(|s| s.to_str()).unwrap_or("") {
        "gnome-terminal" => {
            cmd.arg("--").arg("bash").arg("-c").arg(&script);
        }
        "wezterm" => {
            cmd.arg("start")
                .arg("--cwd")
                .arg(&plan.cwd)
                .arg("--")
                .arg("bash")
                .arg("-c")
                .arg(&script);
        }
        "kitty" | "foot" => {
            cmd.arg("--").arg("bash").arg("-c").arg(&script);
        }
        "xfce4-terminal" => {
            cmd.arg("--execute").arg("bash").arg("-c").arg(&script);
        }
        _ => {
            cmd.arg("-e").arg("bash").arg("-c").arg(&script);
        }
    }
    cmd.current_dir(&plan.cwd);
    for (k, v) in &plan.env {
        cmd.env(k, v);
    }
    cmd.env("PATH", augmented_path());
    cmd.spawn()
        .map_err(|e| format!("Could not open {label}: {e}"))?;
    Ok(label)
}

fn resume_inner(db_path: &Path, id: i64, terminal: Option<&str>) -> Result<Value, String> {
    let conn = open_db(db_path)?;
    let row = load_session_row(&conn, id)?;
    let mut plan = build_plan(&row)?;
    drop(conn);

    let (cli_path, binary_used) = plan_binary(&plan, &row.family);
    if plan.remote.is_none() {
        plan.display = display_command(&plan.cwd, &binary_used, &plan.args);
    }

    let Some(cli) = cli_path else {
        return Ok(json!({
            "ok": false,
            "reason": "CLI_NOT_FOUND",
            "message": format!("`{}` was not found on PATH.", plan.binary),
            "family": row.family,
            "binary": binary_used,
            "args": plan.args,
            "cwd": plan.cwd.to_string_lossy(),
            "displayCommand": plan.display,
            "env": plan.env,
            "warnings": plan.warnings,
        }));
    };

    if plan.remote.is_none() && !plan.source_file.is_file() {
        return Ok(json!({
            "ok": false,
            "reason": "SESSION_FILE_MISSING",
            "message": "Original session file is missing; the agent may report it as not found.",
            "family": row.family,
            "binary": binary_used,
            "args": plan.args,
            "cwd": plan.cwd.to_string_lossy(),
            "displayCommand": plan.display,
            "env": plan.env,
            "warnings": plan.warnings,
        }));
    }

    // The CLI exists but may not run (deleted conda env, missing node, …).
    // Fail here with the underlying error instead of opening a dead terminal.
    let cli_error = if plan.remote.is_none() {
        cli_check(&cli).1
    } else {
        None
    };
    if let Some(err) = cli_error {
        return Ok(json!({
            "ok": false,
            "reason": "CLI_BROKEN",
            "message": format!("`{binary_used}` failed to run: {err}"),
            "family": row.family,
            "binary": binary_used,
            "args": plan.args,
            "cwd": plan.cwd.to_string_lossy(),
            "displayCommand": plan.display,
            "env": plan.env,
            "warnings": plan.warnings,
        }));
    }

    let (terminal_id_opt, terminal_fallback) = resolve_terminal(terminal);
    let Some(terminal_id) = terminal_id_opt else {
        return Ok(json!({
            "ok": false,
            "reason": "NO_TERMINAL",
            "message": "No terminal emulator found to launch.",
            "family": row.family,
            "binary": binary_used,
            "args": plan.args,
            "cwd": plan.cwd.to_string_lossy(),
            "displayCommand": plan.display,
            "env": plan.env,
            "warnings": plan.warnings,
        }));
    };
    if terminal_fallback {
        plan.warnings.push(format!(
            "Saved terminal is not installed; using {} instead.",
            terminal_label(&terminal_id)
        ));
    }

    match spawn_plan(&plan, &cli, terminal_id.as_str()) {
        Ok(terminal) => Ok(json!({
            "ok": true,
            "launched": true,
            "family": row.family,
            "binary": binary_used,
            "args": plan.args,
            "cwd": plan.cwd.to_string_lossy(),
            "terminal": terminal,
            "terminalId": terminal_id,
            "displayCommand": plan.display,
        })),
        Err(message) => Ok(json!({
            "ok": false,
            "reason": "SPAWN_FAILED",
            "message": message,
            "family": row.family,
            "binary": binary_used,
            "args": plan.args,
            "cwd": plan.cwd.to_string_lossy(),
            "displayCommand": plan.display,
            "env": plan.env,
            "warnings": plan.warnings,
        })),
    }
}

// Tauri commands

/// Launch a new local CLI session through the user's existing terminal settings.
/// Callers supply only the allowlisted destination and its initial prompt; this
/// does not read or write the original harness's transcript store.
pub(crate) fn launch_new_session(
    cwd: &Path,
    binary: &str,
    args: Vec<String>,
    terminal: Option<&str>,
    validate_review: impl FnOnce() -> Result<(), String>,
) -> Result<Value, String> {
    if !matches!(binary, "claude" | "codex") {
        return Err("Unsupported continuation destination.".into());
    }
    if !cwd.is_dir() {
        return Err("Choose an existing local workspace folder.".into());
    }
    let cli = find_cli_binary(&[binary])
        .ok_or_else(|| format!("`{binary}` was not found. Install and sign in to it first."))?;
    if let Some(error) = cli_check(&cli).1 {
        return Err(format!("`{binary}` could not run: {error}"));
    }
    let (terminal_id, fallback) = resolve_terminal(terminal);
    let terminal_id = terminal_id.ok_or("No terminal emulator found. Choose one in Settings.")?;
    let plan = ResumePlan {
        binary: binary.into(),
        display: display_command(cwd, binary, &args),
        args,
        cwd: cwd.into(),
        cwd_fallback: false,
        env: HashMap::new(),
        warnings: vec![],
        source_file: PathBuf::new(),
        resume_key: String::new(),
        profile: None,
        remote: None,
    };
    validate_review()?;
    let label =
        crate::features::with_continuation_enabled(|| spawn_plan(&plan, &cli, &terminal_id))?;
    Ok(json!({"terminal": label, "terminalId": terminal_id,
        "terminalFallback": fallback, "displayCommand": plan.display}))
}

/// Side-effect free preflight for the Resume dialog. `terminal` is an
/// optional override; otherwise the saved preference, then the default.
#[tauri::command]
pub async fn get_resume_info(
    state: State<'_, AppState>,
    id: String,
    terminal: Option<String>,
) -> Result<Value, String> {
    let db_path = db_path_of(&state)?;
    let session_id: i64 = id
        .trim()
        .parse()
        .map_err(|_| "Session not found".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        preflight(&db_path, session_id, terminal.as_deref())
    })
    .await
    .map_err(|e| format!("get_resume_info failed: {e}"))?
}

/// Launch the native CLI in a visible terminal.
#[tauri::command]
pub async fn resume_session(
    state: State<'_, AppState>,
    id: String,
    terminal: Option<String>,
) -> Result<Value, String> {
    let db_path = db_path_of(&state)?;
    let session_id: i64 = id
        .trim()
        .parse()
        .map_err(|_| "Session not found".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        resume_inner(&db_path, session_id, terminal.as_deref())
    })
    .await
    .map_err(|e| format!("resume_session failed: {e}"))?
}

/// Terminal choices with live availability for the picker.
#[tauri::command]
pub fn list_terminals() -> Result<Value, String> {
    Ok(json!({
        "terminals": available_terminals(),
        "defaultId": default_terminal_id(),
        "saved": load_terminal_pref(),
        "customPath": load_terminal_settings().custom_path,
        "customArgs": load_terminal_settings().custom_args,
    }))
}

/// Saved terminal preference (`{ terminal: String|null }`).
#[tauri::command]
pub fn get_terminal_preference() -> Result<Value, String> {
    Ok(json!({ "terminal": load_terminal_pref() }))
}

/// Persist the terminal preference for future invocations.
#[tauri::command]
pub fn set_terminal_preference(
    terminal: String,
    custom_path: Option<String>,
    custom_args: Option<Vec<String>>,
) -> Result<Value, String> {
    save_terminal_pref(&terminal, custom_path, custom_args)?;
    Ok(json!({ "ok": true, "terminal": terminal.trim() }))
}

// Open the session's workspace in VS Code (Remote-SSH for remote sessions)

/// Editor CLIs that understand `--folder-uri vscode-remote://…`.
const EDITOR_CANDIDATES: &[&str] = &["code", "code-insiders", "codium", "cursor", "windsurf"];

fn open_in_editor_inner(db_path: &Path, id: i64) -> Result<Value, String> {
    let conn = open_db(db_path)?;
    let row = load_session_row(&conn, id)?;
    drop(conn);
    let editor = find_cli_binary(EDITOR_CANDIDATES)
        .ok_or("VS Code's `code` command was not found. In VS Code, run “Shell Command: Install 'code' command in PATH”.")?;
    let project = row.project.trim();
    let mut cmd = Command::new(&editor);
    cmd.env("PATH", augmented_path());
    let target = match &row.host {
        Some(host) => {
            let project = project.strip_prefix(&format!("{host}:")).unwrap_or(project);
            let folder = Some(row.cwd.trim())
                .filter(|c| !c.is_empty())
                .unwrap_or(project);
            if folder.is_empty() {
                return Err("This session has no recorded workspace folder.".into());
            }
            let uri = crate::remote::vscode_folder_uri(host, folder);
            cmd.arg("--folder-uri").arg(&uri);
            uri
        }
        None => {
            let folder = Some(row.cwd.trim())
                .filter(|c| !c.is_empty())
                .unwrap_or(project);
            if folder.is_empty() || !Path::new(folder).is_dir() {
                return Err("The session's workspace folder is unavailable.".into());
            }
            cmd.arg(folder);
            folder.to_string()
        }
    };
    cmd.spawn()
        .map_err(|e| format!("Could not start VS Code: {e}"))?;
    Ok(json!({ "ok": true, "target": target }))
}

/// Open the session's workspace folder in VS Code; remote sessions open
/// through Remote-SSH on their host.
#[tauri::command]
pub async fn open_in_editor(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let db_path = db_path_of(&state)?;
    let session_id: i64 = id
        .trim()
        .parse()
        .map_err(|_| "Session not found".to_string())?;
    tauri::async_runtime::spawn_blocking(move || open_in_editor_inner(&db_path, session_id))
        .await
        .map_err(|e| format!("open_in_editor failed: {e}"))?
}

#[cfg(test)]
mod terminal_tests {
    use super::*;

    fn custom(path: &Path) -> TerminalSettings {
        TerminalSettings {
            terminal: Some("custom".into()),
            custom_path: Some(path.to_string_lossy().into()),
            custom_args: Some(vec!["-e".into(), "sh".into(), "{script}".into()]),
        }
    }

    #[test]
    fn synced_library_copies_cannot_be_resumed_as_native_sessions() {
        let row = SessionRow {
            family: "codex".into(),
            product: "Codex".into(),
            external_id: String::new(),
            source_uri: "hession-sync://portable-id/revision-id".into(),
            cwd: "/work/project".into(),
            project: "/work/project".into(),
            host: None,
        };
        let error = build_plan(&row)
            .err()
            .expect("synced copy must not resume natively");
        assert!(error.contains("library copy"));
        assert!(error.contains("Continue in"));
    }

    #[cfg(unix)]
    #[test]
    fn cli_version_checks_are_bounded_and_preserve_regular_output() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let cli = root.path().join("test-cli");
        std::fs::write(&cli, "#!/bin/sh\nprintf 'version-test 1.0\\n'\n").unwrap();
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(
            cli_check_with_timeout(&cli, std::time::Duration::from_secs(1)),
            (Some("version-test 1.0".into()), None)
        );
        std::fs::write(&cli, "#!/bin/sh\nexec /bin/sleep 3\n").unwrap();
        let started = std::time::Instant::now();
        assert!(
            cli_check_with_timeout(&cli, std::time::Duration::from_millis(50))
                .1
                .unwrap()
                .contains("timed out")
        );
        assert!(started.elapsed() < std::time::Duration::from_secs(2));
    }

    #[cfg(unix)]
    #[test]
    fn bounded_capture_stops_descendants_that_hold_output_pipes() {
        let root = tempfile::tempdir().unwrap();
        let marker = root.path().join("must-not-be-written");
        let mut command = Command::new("/bin/sh");
        command
            .args([
                "-c",
                "( /bin/sleep 0.3; printf unexpected > \"$1\" ) & printf ready; exit 0",
                "bounded-probe",
            ])
            .arg(&marker);
        let started = std::time::Instant::now();
        let error =
            bounded_output(command, std::time::Duration::from_millis(50), 1024).unwrap_err();
        assert!(error.contains("timed out"));
        assert!(started.elapsed() < std::time::Duration::from_millis(250));
        std::thread::sleep(std::time::Duration::from_millis(350));
        assert!(
            !marker.exists(),
            "timed-out descendants must not keep running"
        );
    }

    #[cfg(unix)]
    #[test]
    fn bounded_capture_limits_both_streams_and_retains_nonzero_exit_status() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "printf stdout; printf stderr >&2; exit 7"]);
        let output = bounded_output(command, std::time::Duration::from_secs(1), 1024).unwrap();
        assert_eq!(output.stdout, b"stdout");
        assert_eq!(output.stderr, b"stderr");
        assert_eq!(output.status.code(), Some(7));
        for stream in ["", " >&2"] {
            let mut command = Command::new("/bin/sh");
            command.args([
                "-c",
                &format!("while :; do printf '01234567890123456789'{stream}; done"),
            ]);
            let error =
                bounded_output(command, std::time::Duration::from_secs(1), 128).unwrap_err();
            assert!(error.contains("size limit"));
        }
    }

    #[test]
    fn terminal_selection_handles_defaults_overrides_and_missing_preferences() {
        let resolve = |requested, saved: Option<&str>| {
            resolve_terminal_choice(
                requested,
                saved.map(str::to_string),
                "system".into(),
                Some("fallback".into()),
                |id| ["system", "custom", "installed"].contains(&id),
            )
        };
        assert_eq!(resolve(None, None), (Some("system".into()), false));
        assert_eq!(
            resolve(None, Some("custom")),
            (Some("custom".into()), false)
        );
        assert_eq!(
            resolve(Some("default"), Some("custom")),
            (Some("system".into()), false)
        );
        assert_eq!(
            resolve(Some("installed"), Some("custom")),
            (Some("installed".into()), false)
        );
        assert_eq!(
            resolve(None, Some("missing")),
            (Some("system".into()), true)
        );
        assert_eq!(
            resolve_terminal_choice(None, Some("missing".into()), "system".into(), None, |_| {
                false
            }),
            (None, true)
        );
        assert_eq!(
            resolve_terminal_choice(None, None, "".into(), Some("fallback".into()), |_| false),
            (Some("fallback".into()), false)
        );
    }

    #[test]
    fn preferences_migrate_roundtrip_and_keep_custom_configuration_when_reset() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, r#"{"terminal":"kitty"}"#).unwrap();
        assert_eq!(
            read_terminal_settings(&path).terminal.as_deref(),
            Some("kitty")
        );
        let configured = custom(Path::new("/bin/sh"));
        write_terminal_settings(&path, &configured).unwrap();
        let saved = read_terminal_settings(&path);
        assert_eq!(saved.custom_path, configured.custom_path);
        assert_eq!(saved.custom_args, configured.custom_args);
        let reset = updated_terminal_settings(saved, "default", None, None).unwrap();
        write_terminal_settings(&path, &reset).unwrap();
        assert_eq!(
            read_terminal_settings(&path).terminal.as_deref(),
            Some("default")
        );
        assert_eq!(
            read_terminal_settings(&path).custom_args,
            configured.custom_args
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        }
        std::fs::write(&path, "corrupt").unwrap();
        assert!(read_terminal_settings(&path).terminal.is_none());
    }

    #[test]
    fn custom_terminal_validation_rejects_invalid_paths_and_argument_templates() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("not executable");
        std::fs::write(&file, "text").unwrap();
        for path in [
            Path::new("relative"),
            Path::new("/missing/terminal"),
            dir.path(),
            file.as_path(),
        ] {
            assert!(validate_custom_terminal(&custom(path)).is_err());
        }
        for args in [
            vec![],
            vec!["-e sh {script}"],
            vec!["{script}", "{script}"],
            vec!["{script}", "bad\0argument"],
        ] {
            let mut settings = custom(Path::new("/bin/sh"));
            settings.custom_args = Some(args.into_iter().map(str::to_string).collect());
            assert!(validate_custom_terminal(&settings).is_err());
        }
        assert!(validate_custom_terminal(&custom(Path::new("/bin/sh"))).is_ok());
        assert!(validate_terminal_id("default").is_ok());
        assert!(validate_terminal_id("custom").is_ok());
        assert!(validate_terminal_id("bad; command").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn custom_launcher_passes_paths_and_metacharacters_as_literal_arguments() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let terminal = dir.path().join("terminal ' with spaces");
        std::fs::write(&terminal, "#!/bin/sh\nprintf '%s\\n' \"$@\"\n").unwrap();
        std::fs::set_permissions(&terminal, std::fs::Permissions::from_mode(0o700)).unwrap();
        let mut settings = custom(&terminal);
        settings.custom_args = Some(vec![
            "--title".into(),
            "coding; $HOME 'session'".into(),
            "{script}".into(),
        ]);
        let script = dir.path().join("resume ' script.sh");
        let output = custom_terminal_command(&settings, &script)
            .unwrap()
            .output()
            .unwrap();
        assert!(output.status.success());
        assert_eq!(
            String::from_utf8(output.stdout).unwrap(),
            format!("--title\ncoding; $HOME 'session'\n{}\n", script.display())
        );
    }

    #[cfg(unix)]
    #[test]
    fn custom_resume_script_preserves_workspace_environment_and_cli_arguments() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let work = dir.path().join("my 'workspace'");
        std::fs::create_dir(&work).unwrap();
        let cli = dir.path().join("agent ' cli");
        std::fs::write(
            &cli,
            "#!/bin/sh\nprintf '%s\\n' \"$PWD\" \"$CUSTOM_VALUE\" \"$@\"\n",
        )
        .unwrap();
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o700)).unwrap();
        let argument = "session ' ; $(echo injection)";
        let plan = ResumePlan {
            binary: "agent".into(),
            args: vec!["--resume".into(), argument.into()],
            cwd: work.clone(),
            cwd_fallback: false,
            env: HashMap::from([
                ("CUSTOM_VALUE".into(), "value ' $literal".into()),
                ("SHELL".into(), "/usr/bin/true".into()),
            ]),
            display: String::new(),
            warnings: vec![],
            source_file: PathBuf::new(),
            resume_key: String::new(),
            profile: None,
            remote: None,
        };
        let script = write_launcher_file(&plan, &cli, "sh").unwrap();
        let output = Command::new("sh").arg(&script).output().unwrap();
        std::fs::remove_file(script).unwrap();
        assert!(output.status.success());
        assert_eq!(
            String::from_utf8(output.stdout).unwrap(),
            format!(
                "{}\nvalue ' $literal\n--resume\n{argument}\n",
                work.display()
            )
        );
    }
}
