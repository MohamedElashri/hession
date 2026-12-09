use super::{present, text};
use serde_json::Value;
use std::io::{self, Write};

const HEAD: &str = r#"<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Session transcript</title>
<style>
:root { color-scheme: light dark; background: light-dark(#f5f6f7,#151719); color: light-dark(#202429,#edf0f3); font: 16px/1.6 system-ui, sans-serif; }
body { margin: 0; }
main { max-width: 52rem; margin-inline: auto; padding: 2rem 1rem 4rem; overflow-wrap: anywhere; }
header { margin-block-end: 2rem; }
h1, h2, h3, p { margin: 0; }
h1 { line-height: 1.24; margin-block: .4rem; }
h2 { font-size: 1.2rem; }
h3 { font-size: 1rem; }
.meta { color: light-dark(#555e69,#a9b5c2); font-size: .875rem; }
article, main > details { margin-block: 1rem; padding: 1rem; border: 1px solid light-dark(#d5dce2,#3a454f); border-radius: .6rem; background: light-dark(white,#20252a); }
article.user { border-inline-start: .25rem solid light-dark(#305fad,#8ab4f8); }
.message { margin-block: .7rem; white-space: pre-wrap; }
pre { margin-block: .7rem; padding: .75rem; white-space: pre-wrap; tab-size: 4; background: light-dark(#eef1f4,#15191d); border-radius: .35rem; }
pre code { font: .9rem/1.55 ui-monospace, SFMono-Regular, Consolas, monospace; }
details details, article details { margin-block-start: .75rem; }
summary { cursor: pointer; }
summary:focus-visible { outline: 2px solid currentColor; outline-offset: .15rem; }
@media print { :root, article { color: #141414; background: white; } main { max-width: none; padding: 0; } }
</style></head><body><main>
"#;

// Every dynamic value is written in a text node. Stream slices so large cells
// don't need a second, possibly much bigger, escaped allocation.
fn escape(out: &mut impl Write, value: &str) -> io::Result<()> {
    let mut start = 0;
    for (index, special) in value.match_indices(['&', '<', '>', '\0']) {
        out.write_all(&value.as_bytes()[start..index])?;
        out.write_all(match special {
            "&" => b"&amp;",
            "<" => b"&lt;",
            ">" => b"&gt;",
            _ => "�".as_bytes(),
        })?;
        start = index + special.len();
    }
    out.write_all(&value.as_bytes()[start..])
}

pub(super) fn begin(out: &mut impl Write, exported_at: &str) -> io::Result<()> {
    out.write_all(HEAD.as_bytes())?;
    out.write_all(b"<header><p class=\"meta\">")?;
    escape(out, crate::brand::NAME)?;
    out.write_all(b" export &middot; ")?;
    escape(out, exported_at)?;
    out.write_all(b"</p>\n")
}

pub(super) fn session(out: &mut impl Write, session: &Value) -> io::Result<()> {
    out.write_all(b"<h1>")?;
    escape(
        out,
        session["title"]
            .as_str()
            .filter(|title| !title.trim().is_empty())
            .unwrap_or("Untitled session"),
    )?;
    out.write_all(b"</h1><p class=\"meta\">")?;
    let product = session["product"].as_str().filter(|name| !name.is_empty());
    escape(
        out,
        product.or(session["agent"].as_str()).unwrap_or("Agent"),
    )?;
    if let Some(started) = session["started_at"].as_str() {
        out.write_all(b" &middot; ")?;
        escape(out, started)?;
    }
    out.write_all(b"</p></header>\n<h2>Transcript</h2>\n")
}

fn code(out: &mut impl Write, value: &str) -> io::Result<()> {
    out.write_all(b"<pre><code>")?;
    escape(out, value)?;
    out.write_all(b"</code></pre>\n")
}

fn prose(out: &mut impl Write, value: &str) -> io::Result<()> {
    if !value.is_empty() {
        out.write_all(b"<div class=\"message\">")?;
        escape(out, value)?;
        out.write_all(b"</div>\n")?;
    }
    Ok(())
}

fn fence(line: &str) -> Option<(u8, usize, &str)> {
    let marker = line.trim_start_matches(' ');
    if line.len() - marker.len() > 3 {
        return None;
    }
    let first = *marker.as_bytes().first()?;
    if !matches!(first, b'`' | b'~') {
        return None;
    }
    let count = marker.bytes().take_while(|byte| *byte == first).count();
    (count >= 3).then_some((first, count, &marker[count..]))
}

fn message(out: &mut impl Write, body: &str) -> io::Result<()> {
    let mut position = 0;
    let mut start = 0;
    let mut open = None;
    for line in body.split_inclusive('\n') {
        let next = position + line.len();
        if let Some((marker, count, suffix)) = fence(line) {
            match open {
                Some((opening, minimum))
                    if opening == marker && count >= minimum && suffix.trim().is_empty() =>
                {
                    code(out, &body[start..position])?;
                    open = None;
                    start = next;
                }
                None if marker != b'`' || !suffix.contains('`') => {
                    prose(out, &body[start..position])?;
                    open = Some((marker, count));
                    start = next;
                }
                _ => {}
            }
        }
        position = next;
    }
    if open.is_some() {
        code(out, &body[start..])
    } else {
        prose(out, &body[start..])
    }
}

pub(super) fn entry(out: &mut impl Write, entry: &Value) -> io::Result<bool> {
    let conversation = entry["kind"]
        .as_str()
        .is_some_and(|kind| crate::search::VISIBLE_CONVERSATION_KINDS.contains(&kind));
    let (class, label) = match entry["role"].as_str().filter(|_| conversation) {
        Some("user") => ("user", "User"),
        Some("assistant") => ("assistant", "Agent"),
        _ => ("tool", "Tool activity"),
    };
    let normalized_tools = entry["tools"]
        .as_array()
        .is_some_and(|tools| !tools.is_empty());
    let parts = entry["parts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|part| {
            if part["kind"] == "text" {
                present(&part["text"])
            } else {
                !normalized_tools && (present(&part["text"]) || present(&part["data_json"]))
            }
        });
    let mut parts = parts.peekable();
    if parts.peek().is_none() && !normalized_tools {
        return Ok(false);
    }
    write!(out, "<article class=\"{class}\"><h3>{label}</h3>")?;
    if let Some(timestamp) = entry["occurred_at"].as_str() {
        out.write_all(b"<p class=\"meta\">")?;
        escape(out, timestamp)?;
        out.write_all(b"</p>\n")?;
    }
    for part in parts {
        if class != "tool" && part["kind"] == "text" {
            message(out, &text(&part["text"]))?;
        } else {
            out.write_all(b"<details><summary>Recorded tool details</summary>\n")?;
            for key in ["text", "data_json"] {
                if present(&part[key]) {
                    code(out, &text(&part[key]))?;
                }
            }
            out.write_all(b"</details>\n")?;
        }
    }
    for value in entry["tools"].as_array().into_iter().flatten() {
        tool(out, value)?;
    }
    out.write_all(b"</article>\n")?;
    Ok(true)
}

pub(super) fn tool(out: &mut impl Write, tool: &Value) -> io::Result<()> {
    out.write_all(b"<details><summary>")?;
    escape(
        out,
        tool["tool_name"]
            .as_str()
            .filter(|name| !name.is_empty())
            .unwrap_or("Tool call"),
    )?;
    if let Some(status) = tool["status"].as_str() {
        out.write_all(b" &middot; ")?;
        escape(out, status)?;
    }
    out.write_all(b"</summary>\n")?;
    let mut recorded_body = false;
    for (key, label) in [
        ("command_text", "Command"),
        ("arguments_json", "Arguments"),
        ("result_text", "Output"),
    ] {
        if present(&tool[key]) {
            recorded_body = true;
            writeln!(out, "<p>{label}</p>")?;
            code(out, &text(&tool[key]))?;
        }
    }
    if !recorded_body {
        out.write_all(b"<p>No inputs or output were recorded.</p>\n")?;
    }
    out.write_all(b"</details>\n")
}
