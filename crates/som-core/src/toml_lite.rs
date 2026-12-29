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
    u32::try_from(v).map_err(|_| format!("key '{key}': value {v} out of u32 range"))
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

pub fn opt_str(t: &TomlTable, key: &str) -> Result<Option<String>, String> {
    match t.get(key) {
        Some(v) => v
            .as_str()
            .map(|s| Some(s.to_string()))
            .map_err(|e| format!("key '{key}': {e}")),
        None => Ok(None),
    }
}

pub fn opt_f64(t: &TomlTable, key: &str, default: f64) -> Result<f64, String> {
    match t.get(key) {
        Some(v) => v.as_f64().map_err(|e| format!("key '{key}': {e}")),
        None => Ok(default),
    }
}

pub fn opt_u32(t: &TomlTable, key: &str, default: u32) -> Result<u32, String> {
    match t.get(key) {
        Some(v) => {
            let n = v.as_i64().map_err(|e| format!("key '{key}': {e}"))?;
            u32::try_from(n).map_err(|_| format!("key '{key}': value {n} out of u32 range"))
        }
        None => Ok(default),
    }
}

pub fn opt_u8(t: &TomlTable, key: &str, default: u8) -> Result<u8, String> {
    let v = opt_u32(t, key, default as u32)?;
    u8::try_from(v).map_err(|_| format!("key '{key}': value {v} out of u8 range"))
}

pub fn opt_bool(t: &TomlTable, key: &str, default: bool) -> Result<bool, String> {
    match t.get(key) {
        Some(v) => v.as_bool().map_err(|e| format!("key '{key}': {e}")),
        None => Ok(default),
    }
}

pub fn opt_str_array(t: &TomlTable, key: &str) -> Result<Option<Vec<String>>, String> {
    match t.get(key) {
        Some(v) => v
            .as_str_array()
            .map(Some)
            .map_err(|e| format!("key '{key}': {e}")),
        None => Ok(None),
    }
}

pub fn opt_u32_some(t: &TomlTable, key: &str) -> Result<Option<u32>, String> {
    match t.get(key) {
        Some(v) => {
            let n = v.as_i64().map_err(|e| format!("key '{key}': {e}"))?;
            u32::try_from(n)
                .map(Some)
                .map_err(|_| format!("key '{key}': value {n} out of u32 range"))
        }
        None => Ok(None),
    }
}

pub fn opt_u8_some(t: &TomlTable, key: &str) -> Result<Option<u8>, String> {
    match opt_u32_some(t, key)? {
        Some(v) => u8::try_from(v)
            .map(Some)
            .map_err(|_| format!("key '{key}': value {v} out of u8 range")),
        None => Ok(None),
    }
}

pub fn opt_bool_some(t: &TomlTable, key: &str) -> Result<Option<bool>, String> {
    match t.get(key) {
        Some(v) => v
            .as_bool()
            .map(Some)
            .map_err(|e| format!("key '{key}': {e}")),
        None => Ok(None),
    }
}

pub fn parse_toml(input: &str) -> Result<TomlDoc, String> {
    let mut doc = TomlDoc::default();
    let mut current_section: Option<(String, usize)> = None;
    let lines: Vec<&str> = input.lines().collect();
    let mut i = 0;

    while i < lines.len() {
        let start_line = i + 1;
        let raw_line = strip_comment(lines[i]).trim();
        i += 1;
        if raw_line.is_empty() {
            continue;
        }
        if raw_line.starts_with("[[") && raw_line.ends_with("]]") {
            let inner = raw_line[2..raw_line.len() - 2].trim();
            if inner.is_empty()
                || inner.contains('[')
                || inner.contains(']')
                || !inner
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
            {
                return Err(format!("line {start_line}: invalid section header '{raw_line}'"));
            }
            let name = inner.to_string();
            let list = doc.arrays.entry(name.clone()).or_default();
            list.push(TomlTable::new());
            current_section = Some((name, list.len() - 1));
            continue;
        }

        let (key, val_start) = raw_line
            .split_once('=')
            .ok_or_else(|| format!("line {start_line}: expected key = value, got '{raw_line}'"))?;
        let key = key.trim().to_string();
        if key.is_empty()
            || !key
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            return Err(format!("line {start_line}: invalid key '{key}'"));
        }
        let mut val_str = val_start.trim().to_string();

        // Accumulate multi-line arrays
        if val_str.starts_with('[') {
            loop {
                match check_bracket_balance(&val_str) {
                    BracketState::Balanced => break,
                    BracketState::Malformed => {
                        return Err(format!(
                            "line {start_line} ('{key}'): mismatched brackets in array"
                        ));
                    }
                    BracketState::Unclosed => {
                        if i >= lines.len() {
                            return Err(format!(
                                "line {start_line} ('{key}'): unclosed array for key '{key}'"
                            ));
                        }
                        let next_part = strip_comment(lines[i]).trim();
                        i += 1;
                        if !next_part.is_empty() {
                            val_str.push(' ');
                            val_str.push_str(next_part);
                        }
                    }
                }
            }
        }

        let value =
            parse_value(&val_str).map_err(|e| format!("line {start_line} ('{key}'): {e}"))?;
        let (sec, idx) = current_section
            .as_ref()
            .ok_or_else(|| format!("line {start_line}: key '{key}' outside [[section]]"))?;
        let table = &mut doc.arrays.get_mut(sec).unwrap()[*idx];
        if table.contains_key(&key) {
            return Err(format!("line {start_line}: duplicate key '{key}'"));
        }
        table.insert(key, value);
    }

    Ok(doc)
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
enum BracketState {
    Balanced,
    Unclosed,
    Malformed,
}

fn strip_comment(line: &str) -> &str {
    let mut in_double = false;
    let mut in_single = false;
    let mut escaped = false;
    for (idx, ch) in line.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' && in_double {
            escaped = true;
            continue;
        }
        if ch == '"' && !in_single {
            in_double = !in_double;
        } else if ch == '\'' && !in_double {
            in_single = !in_single;
        } else if ch == '#' && !in_double && !in_single {
            return &line[..idx];
        }
    }
    line
}

fn check_bracket_balance(s: &str) -> BracketState {
    let mut depth = 0i32;
    let mut in_double = false;
    let mut in_single = false;
    let mut escaped = false;
    for ch in s.chars() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' && in_double {
            escaped = true;
            continue;
        }
        if ch == '"' && !in_single {
            in_double = !in_double;
        } else if ch == '\'' && !in_double {
            in_single = !in_single;
        } else if !in_double && !in_single {
            if ch == '[' {
                depth += 1;
            } else if ch == ']' {
                depth -= 1;
                if depth < 0 {
                    return BracketState::Malformed;
                }
            }
        }
    }
    if in_double || in_single || depth > 0 {
        BracketState::Unclosed
    } else {
        BracketState::Balanced
    }
}

fn valid_toml_number_underscores(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.is_empty() || bytes[0] == b'_' || bytes[bytes.len() - 1] == b'_' {
        return false;
    }
    for w in bytes.windows(2) {
        if w[0] == b'_' && w[1] == b'_' {
            return false;
        }
        if (w[0] == b'_' && !w[1].is_ascii_digit()) || (w[1] == b'_' && !w[0].is_ascii_digit()) {
            return false;
        }
    }
    true
}

fn parse_value(s: &str) -> Result<TomlValue, String> {
    let s = s.trim();
    if s.is_empty() {
        return Err("empty value".into());
    }
    if let Some(rest) = s.strip_prefix('"') {
        let mut out = String::with_capacity(s.len());
        let mut chars = rest.chars();
        let mut closed = false;
        while let Some(c) = chars.next() {
            if c == '\\' {
                match chars.next() {
                    Some('n') => out.push('\n'),
                    Some('r') => out.push('\r'),
                    Some('t') => out.push('\t'),
                    Some('b') => out.push('\u{0008}'),
                    Some('f') => out.push('\u{000C}'),
                    Some('"') => out.push('"'),
                    Some('\\') => out.push('\\'),
                    Some(other) => return Err(format!("invalid escape sequence '\\{other}'")),
                    None => return Err("unterminated escape sequence in string".into()),
                }
            } else if c == '"' {
                closed = true;
                break;
            } else {
                out.push(c);
            }
        }
        if !closed || chars.next().is_some() {
            return Err(format!("malformed quoted string '{s}'"));
        }
        return Ok(TomlValue::Str(out));
    }
    if s.starts_with('\'') {
        if s.len() < 2 || !s.ends_with('\'') || s[1..s.len() - 1].contains('\'') {
            return Err(format!("malformed literal string '{s}'"));
        }
        return Ok(TomlValue::Str(s[1..s.len() - 1].to_string()));
    }
    if s == "true" {
        return Ok(TomlValue::Bool(true));
    }
    if s == "false" {
        return Ok(TomlValue::Bool(false));
    }
    if s.starts_with('[') && s.ends_with(']') {
        if check_bracket_balance(s) != BracketState::Balanced {
            return Err(format!("mismatched brackets in '{s}'"));
        }
        let inner = s[1..s.len() - 1].trim();
        if inner.is_empty() {
            return Ok(TomlValue::Array(Vec::new()));
        }
        let mut items = Vec::new();
        let mut start = 0;
        let mut in_double = false;
        let mut in_single = false;
        let mut escaped = false;
        let mut depth = 0i32;
        for (idx, ch) in inner.char_indices() {
            if escaped {
                escaped = false;
                continue;
            }
            if ch == '\\' && in_double {
                escaped = true;
                continue;
            }
            if ch == '"' && !in_single {
                in_double = !in_double;
            } else if ch == '\'' && !in_double {
                in_single = !in_single;
            } else if !in_double && !in_single {
                if ch == '[' {
                    depth += 1;
                } else if ch == ']' {
                    depth -= 1;
                } else if ch == ',' && depth == 0 {
                    let elem = inner[start..idx].trim();
                    if elem.is_empty() {
                        return Err("empty array element before comma".into());
                    }
                    items.push(parse_value(elem)?);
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
    if !valid_toml_number_underscores(s) {
        return Err(format!("invalid number '{s}'"));
    }
    let clean = s.replace('_', "");
    let is_float = clean.contains('.') || clean.contains('e') || clean.contains('E');
    if is_float {
        if clean.starts_with('.') || clean.ends_with('.') || clean.contains("..") {
            return Err(format!("invalid float '{s}'"));
        }
        let val = clean
            .parse::<f64>()
            .map_err(|_| format!("invalid float '{s}'"))?;
        if !val.is_finite() {
            return Err(format!("non-finite float '{s}'"));
        }
        Ok(TomlValue::Float(val))
    } else {
        clean
            .parse::<i64>()
            .map(TomlValue::Int)
            .map_err(|_| format!("invalid integer '{s}'"))
    }
}
