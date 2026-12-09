//! User-visible text from prompts that may contain provider context.
use std::sync::OnceLock;

const HIDDEN: &[&str] = &[
    "system-reminder",
    "environment_context",
    "user_instructions",
    "local-command-stdout",
    "local-command-stderr",
    "local-command-caveat",
    "fork-boilerplate",
    "additional_metadata",
    "user_settings_change",
    "command-name",
    "command-message",
    "command-args",
];

pub fn user_text(raw: &str) -> String {
    project(raw, false)
}

pub fn user_text_prefix(raw: &str, truncated: bool) -> String {
    project(raw, truncated)
}

fn project(raw: &str, truncated: bool) -> String {
    static TAGS: OnceLock<regex::Regex> = OnceLock::new();
    let tags = TAGS.get_or_init(|| {
        regex::Regex::new(r"<(/?)([[:alpha:]][[:alnum:]_-]*)(?:[ \t][^<>\r\n]*?)?(/?)>")
            .expect("valid prompt tag pattern")
    });
    let mut text = String::new();
    let mut hidden: Vec<&str> = Vec::new();
    let mut cursor = 0;
    for capture in tags.captures_iter(raw) {
        let whole = capture.get(0).expect("whole tag");
        let name = capture.get(2).expect("tag name").as_str();
        let close = &capture[1] == "/";
        let empty = &capture[3] == "/" || whole.as_str().ends_with("/>");
        let lower = name.to_ascii_lowercase();
        let hide = HIDDEN.contains(&lower.as_str());
        if !hidden.is_empty() {
            if close
                && hidden
                    .last()
                    .is_some_and(|tag| tag.eq_ignore_ascii_case(name))
            {
                hidden.pop();
            } else if hide && !close && !empty {
                hidden.push(name);
            }
            cursor = whole.end();
        } else if hide || matches!(lower.as_str(), "user_request" | "pasted_content") {
            text.push_str(&raw[cursor..whole.start()]);
            cursor = whole.end();
            if hide && !close && !empty {
                hidden.push(name);
            }
        }
    }
    if hidden.is_empty() {
        let tail = &raw[cursor..];
        // A bounded preview can end in a partial tag.
        let tail = tail
            .rsplit_once('<')
            .filter(|(_, suffix)| {
                if !truncated || suffix.contains('>') {
                    return false;
                }
                let name = suffix
                    .trim_start_matches('/')
                    .split(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '-' | '_'))
                    .next()
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                !name.is_empty()
                    && HIDDEN
                        .iter()
                        .chain(["user_request", "pasted_content"].iter())
                        .any(|known| known.starts_with(&name))
            })
            .map_or(tail, |(visible, _)| visible);
        text.push_str(tail);
    }
    text
}

#[cfg(test)]
mod tests {
    #[test]
    fn projects_wrapped_and_truncated_prompts() {
        assert_eq!(super::user_text("<environment_context>private</environment_context><USER_REQUEST>visible</USER_REQUEST><system-reminder>secret"), "visible");
        assert_eq!(super::user_text("<user_instructions>private<ADDITIONAL_METADATA>nested</ADDITIONAL_METADATA></user_instructions>"), "");
    }
    #[test]
    fn preserves_literal_less_than_and_recognizes_partial_provider_tags() {
        assert_eq!(super::user_text("Why is x < y?"), "Why is x < y?");
        assert_eq!(
            super::user_text_prefix("Visible <environment_con", true),
            "Visible "
        );
    }
}
