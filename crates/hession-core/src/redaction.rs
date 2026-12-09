//! Redaction rules shared by file exports and private sync.
use regex::Regex;
use std::sync::OnceLock;

pub fn authorization_pattern() -> &'static Regex {
    static HEADER: OnceLock<Regex> = OnceLock::new();
    HEADER.get_or_init(|| Regex::new(r#"(?i)(\b(?:proxy-)?authorization\b["']?[ \t]*[:=][ \t]*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\r\n]*)"#).expect("constant regex"))
}
