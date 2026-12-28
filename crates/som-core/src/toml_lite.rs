//! Minimal std-only TOML subset parser tailored for `data/*.toml`.
//! Supports comments, strings, ints, floats, bools, inline arrays (including multi-line),
//! and `[[array_of_tables]]` sections.

use std::collections::BTreeMap;

#[derive(Clone, Debug, PartialEq)]
pub enum TomlValue {
    Str(String),
    Int(i64),
    Float(f64),
    Bool(bool),
    Array(Vec<TomlValue>),
}

impl TomlValue {
    pub fn as_str(&self) -> Result<&str, String> {
        match self {
            TomlValue::Str(s) => Ok(s.as_str()),
            other => Err(format!("expected string, got {other:?}")),
        }
    }

    pub fn as_i64(&self) -> Result<i64, String> {
        match self {
            TomlValue::Int(i) => Ok(*i),
            other => Err(format!("expected integer, got {other:?}")),
        }
    }

    pub fn as_f64(&self) -> Result<f64, String> {
        match self {
            TomlValue::Float(f) => Ok(*f),
            TomlValue::Int(i) => Ok(*i as f64),
            other => Err(format!("expected float, got {other:?}")),
        }
    }

    pub fn as_bool(&self) -> Result<bool, String> {
        match self {
            TomlValue::Bool(b) => Ok(*b),
            other => Err(format!("expected bool, got {other:?}")),
        }
    }

    pub fn as_str_array(&self) -> Result<Vec<String>, String> {
        match self {
            TomlValue::Array(items) => items
                .iter()
                .map(|v| v.as_str().map(|s| s.to_string()))
                .collect(),
            other => Err(format!("expected string array, got {other:?}")),
        }
    }
}

pub type TomlTable = BTreeMap<String, TomlValue>;

#[derive(Clone, Debug, Default)]
pub struct TomlDoc {
    pub arrays: BTreeMap<String, Vec<TomlTable>>,
}

impl TomlDoc {
    pub fn get_array(&self, name: &str) -> &[TomlTable] {
        self.arrays.get(name).map(|v| v.as_slice()).unwrap_or(&[])
    }
}

pub fn req_str(t: &TomlTable, key: &str) -> Result<String, String> {
    t.get(key)
        .ok_or_else(|| format!("missing key '{key}'"))?
        .as_str()
        .map(|s| s.to_string())
        .map_err(|e| format!("key '{key}': {e}"))
}

pub fn req_f64(t: &TomlTable, key: &str) -> Result<f64, String> {
    t.get(key)
        .ok_or_else(|| format!("missing key '{key}'"))?
        .as_f64()
        .map_err(|e| format!("key '{key}': {e}"))
}

pub fn req_u32(t: &TomlTable, key: &str) -> Result<u32, String> {
    let v = t
        .get(key)
        .ok_or_else(|| format!("missing key '{key}'"))?
        .as_i64()
        .map_err(|e| format!("key '{key}': {e}"))?;
    if v < 0 {
        return Err(format!("key '{key}': expected non-negative integer, got {v}"));
    }
    Ok(v as u32)
}

pub fn req_u8(t: &TomlTable, key: &str) -> Result<u8, String> {
    let v = req_u32(t, key)?;
    u8::try_from(v).map_err(|_| format!("key '{key}': value {v} out of u8 range"))
}

pub fn req_bool(t: &TomlTable, key: &str) -> Result<bool, String> {
    t.get(key)
        .ok_or_else(|| format!("missing key '{key}'"))?
        .as_bool()
        .map_err(|e| format!("key '{key}': {e}"))
}

pub fn req_str_array(t: &TomlTable, key: &str) -> Result<Vec<String>, String> {
    t.get(key)
        .ok_or_else(|| format!("missing key '{key}'"))?
        .as_str_array()
        .map_err(|e| format!("key '{key}': {e}"))
}

pub fn parse_toml(input: &str) -> Result<TomlDoc, String> {
    let mut doc = TomlDoc::default();
    let mut current_section: Option<(String, usize)> = None;
    let lines: Vec<&str> = input.lines().collect();
    let mut i = 0;

    while i < lines.len() {
        let raw_line = strip_comment(lines[i]).trim();
        i += 1;
        if raw_line.is_empty() {
            continue;
        }
        if raw_line.starts_with("[[") && raw_line.ends_with("]]") {
            let name = raw_line[2..raw_line.len() - 2].trim().to_string();
            let list = doc.arrays.entry(name.clone()).or_default();
            list.push(TomlTable::new());
            current_section = Some((name, list.len() - 1));
            continue;
        }

        let (key, val_start) = raw_line
            .split_once('=')
            .ok_or_else(|| format!("line {i}: expected key = value, got '{raw_line}'"))?;
        let key = key.trim().to_string();
        let mut val_str = val_start.trim().to_string();

        // Accumulate multi-line arrays
        if val_str.starts_with('[') && !has_balanced_brackets(&val_str) {
            while i < lines.len() && !has_balanced_brackets(&val_str) {
                let next_part = strip_comment(lines[i]).trim();
                i += 1;
                if !next_part.is_empty() {
                    val_str.push(' ');
                    val_str.push_str(next_part);
                }
            }
            if !has_balanced_brackets(&val_str) {
                return Err(format!("unclosed array for key '{key}'"));
            }
        }

        let value = parse_value(&val_str).map_err(|e| format!("line {i} ('{key}'): {e}"))?;
        let (sec, idx) = current_section
            .as_ref()
            .ok_or_else(|| format!("line {i}: key '{key}' outside [[section]]"))?;
        doc.arrays.get_mut(sec).unwrap()[*idx].insert(key, value);
    }

    Ok(doc)
}

fn strip_comment(line: &str) -> &str {
    let mut in_quotes = false;
    let mut escaped = false;
    for (idx, ch) in line.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' && in_quotes {
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
        } else if ch == '#' && !in_quotes {
            return &line[..idx];
        }
    }
    line
}

fn has_balanced_brackets(s: &str) -> bool {
    let mut depth = 0i32;
    let mut in_quotes = false;
    let mut escaped = false;
    for ch in s.chars() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' && in_quotes {
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
        } else if !in_quotes {
            if ch == '[' {
                depth += 1;
            } else if ch == ']' {
                depth -= 1;
            }
        }
    }
    depth == 0
}

fn parse_value(s: &str) -> Result<TomlValue, String> {
    let s = s.trim();
    if s.starts_with('"') && s.ends_with('"') && s.len() >= 2 {
        let inner = &s[1..s.len() - 1];
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars();
        while let Some(c) = chars.next() {
            if c == '\\' {
                match chars.next() {
                    Some('n') => out.push('\n'),
                    Some('t') => out.push('\t'),
                    Some('"') => out.push('"'),
                    Some('\\') => out.push('\\'),
                    Some(other) => {
                        out.push('\\');
                        out.push(other);
                    }
                    None => out.push('\\'),
                }
            } else {
                out.push(c);
            }
        }
        return Ok(TomlValue::Str(out));
    }
    if s == "true" {
        return Ok(TomlValue::Bool(true));
    }
    if s == "false" {
        return Ok(TomlValue::Bool(false));
    }
    if s.starts_with('[') && s.ends_with(']') {
        let inner = s[1..s.len() - 1].trim();
        if inner.is_empty() {
            return Ok(TomlValue::Array(Vec::new()));
        }
        let mut items = Vec::new();
        let mut start = 0;
        let mut in_quotes = false;
        let mut escaped = false;
        let mut depth = 0i32;
        for (idx, ch) in inner.char_indices() {
            if escaped {
                escaped = false;
                continue;
            }
            if ch == '\\' && in_quotes {
                escaped = true;
                continue;
            }
            if ch == '"' {
                in_quotes = !in_quotes;
            } else if !in_quotes {
                if ch == '[' {
                    depth += 1;
                } else if ch == ']' {
                    depth -= 1;
                } else if ch == ',' && depth == 0 {
                    let elem = inner[start..idx].trim();
                    if !elem.is_empty() {
                        items.push(parse_value(elem)?);
                    }
                    start = idx + 1;
                }
            }
        }
        let tail = inner[start..].trim();
        if !tail.is_empty() {
            items.push(parse_value(tail)?);
        }
        return Ok(TomlValue::Array(items));
    }
    let clean = s.replace('_', "");
    if clean.contains('.') {
        clean
            .parse::<f64>()
            .map(TomlValue::Float)
            .map_err(|_| format!("invalid float '{s}'"))
    } else {
        clean
            .parse::<i64>()
            .map(TomlValue::Int)
            .map_err(|_| format!("invalid integer '{s}'"))
    }
}
