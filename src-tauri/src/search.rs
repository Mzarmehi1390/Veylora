use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use grep_regex::RegexMatcherBuilder;
use grep_searcher::{BinaryDetection, Searcher, SearcherBuilder, Sink, SinkMatch};
use ignore::overrides::OverrideBuilder;
use ignore::{WalkBuilder, WalkState};
use regex::{Captures, Regex, RegexBuilder};
use serde::{Deserialize, Serialize};

use crate::fs_ops::{decode_text, encode_text};

const MAX_FILE_SIZE: u64 = 2 * 1024 * 1024;
const MAX_LINE_LENGTH: usize = 2000;
const MAX_MATCHES_PER_LINE: usize = 12;
const PREVIEW_RADIUS: usize = 120;
const PREVIEW_MAX: usize = 260;
const INVALID_REGEX: &str = "Invalid regular expression";

/// Directories and files the walker never descends into, matching the
/// previous search defaults.
const IGNORED_NAMES: &[&str] = &[
    "node_modules",
    ".git",
    "dist",
    "build",
    "out",
    ".next",
    "coverage",
    ".cache",
];

#[derive(Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchOptions {
    pub query: String,
    pub replace: Option<String>,
    pub is_regex: bool,
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub include: String,
    pub exclude: String,
    pub max_results: Option<usize>,
    pub preserve_case: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub line: usize,
    pub column: usize,
    pub length: usize,
    pub preview: String,
    pub match_start: usize,
    pub match_end: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchFileResult {
    pub path: String,
    pub matches: Vec<SearchMatch>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResponse {
    pub files: Vec<SearchFileResult>,
    pub total_matches: usize,
    pub total_files: usize,
    pub truncated: bool,
    pub took_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceResponse {
    pub files_changed: usize,
    pub replacements: usize,
}

pub fn empty_response() -> SearchResponse {
    SearchResponse {
        files: Vec::new(),
        total_matches: 0,
        total_files: 0,
        truncated: false,
        took_ms: 0,
    }
}

pub fn empty_replace_response() -> ReplaceResponse {
    ReplaceResponse {
        files_changed: 0,
        replacements: 0,
    }
}

struct Matchers {
    detail: Regex,
    line: grep_regex::RegexMatcher,
}

fn build_matchers(options: &SearchOptions) -> Result<Matchers, String> {
    let mut pattern = if options.is_regex {
        options.query.clone()
    } else {
        regex::escape(&options.query)
    };
    if options.whole_word {
        pattern = format!(r"\b(?:{pattern})\b");
    }
    let detail = RegexBuilder::new(&pattern)
        .case_insensitive(!options.case_sensitive)
        .build()
        .map_err(|_| INVALID_REGEX.to_string())?;
    let mut matcher_builder = RegexMatcherBuilder::new();
    matcher_builder.case_insensitive(!options.case_sensitive);
    let line = matcher_builder
        .build(&pattern)
        .map_err(|_| INVALID_REGEX.to_string())?;
    Ok(Matchers { detail, line })
}

struct SearchWalker {
    builder: WalkBuilder,
    filter: Arc<FileFilter>,
}

struct FileFilter {
    root: PathBuf,
    include: Vec<Regex>,
    exclude: Vec<Regex>,
}

impl FileFilter {
    fn allows(&self, path: &Path) -> bool {
        let Ok(relative) = path.strip_prefix(&self.root) else {
            return false;
        };
        let rel = relative.to_string_lossy().replace('\\', "/");
        if rel.is_empty() {
            return false;
        }
        if default_ignored(&rel) {
            return false;
        }
        if self.exclude.iter().any(|regex| regex.is_match(&rel)) {
            return false;
        }
        if !self.include.is_empty() && !self.include.iter().any(|regex| regex.is_match(&rel)) {
            return false;
        }
        true
    }
}

fn default_ignored(rel: &str) -> bool {
    for component in rel.split('/') {
        if IGNORED_NAMES.contains(&component) {
            return true;
        }
    }
    rel.to_ascii_lowercase().ends_with(".min.js")
}

fn compile_globs(input: &str) -> Result<Vec<Regex>, String> {
    let mut regexes = Vec::new();
    for part in input.split(|ch| ch == ',' || ch == '\n') {
        let glob = part.trim();
        if glob.is_empty() {
            continue;
        }
        let normalized = glob.replace('\\', "/");
        let has_slash = normalized.contains('/');
        let pattern = normalized.strip_prefix('/').unwrap_or(&normalized);
        let chars: Vec<char> = pattern.chars().collect();
        let mut body = String::new();
        let mut index = 0usize;
        while index < chars.len() {
            let ch = chars[index];
            if ch == '*' {
                if index + 1 < chars.len() && chars[index + 1] == '*' {
                    body.push_str(".*");
                    index += 2;
                    continue;
                }
                body.push_str("[^/]*");
            } else if ch == '?' {
                body.push_str("[^/]");
            } else {
                body.push_str(&regex::escape(&ch.to_string()));
            }
            index += 1;
        }
        let prefix = if has_slash { "^" } else { "(?:^|.*/)" };
        let regex = Regex::new(&format!("{prefix}{body}$")).map_err(|error| error.to_string())?;
        regexes.push(regex);
    }
    Ok(regexes)
}

fn build_search_walker(root: &str, options: &SearchOptions) -> Result<SearchWalker, String> {
    let mut override_builder = OverrideBuilder::new(root);
    for name in IGNORED_NAMES {
        override_builder
            .add(&format!("!{name}"))
            .map_err(|error| error.to_string())?;
    }
    let overrides = override_builder.build().map_err(|error| error.to_string())?;

    let include = compile_globs(&options.include)?;
    let exclude = compile_globs(&options.exclude)?;
    let filter = Arc::new(FileFilter {
        root: PathBuf::from(root),
        include,
        exclude,
    });

    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(false)
        .parents(false)
        .git_ignore(true)
        .git_global(false)
        .git_exclude(true)
        .ignore(true)
        .require_git(false)
        .follow_links(false)
        .max_filesize(Some(MAX_FILE_SIZE))
        .overrides(overrides);

    Ok(SearchWalker { builder, filter })
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn utf16_offset(text: &str, byte_offset: usize) -> usize {
    text[..byte_offset].encode_utf16().count()
}

fn byte_index_for_utf16(text: &str, target: usize) -> usize {
    let mut count = 0usize;
    for (byte_index, ch) in text.char_indices() {
        if count >= target {
            return byte_index;
        }
        count += ch.len_utf16();
    }
    text.len()
}

fn make_preview(line: &str, byte_start: usize, byte_len: usize) -> (String, usize, usize) {
    let start16 = utf16_offset(line, byte_start);
    let len16 = utf16_len(&line[byte_start..byte_start + byte_len]);
    let total16 = utf16_len(line);
    if total16 <= PREVIEW_MAX {
        return (line.to_string(), start16, start16 + len16);
    }
    let from16 = start16.saturating_sub(PREVIEW_RADIUS);
    let to16 = (start16 + len16 + PREVIEW_RADIUS).min(total16);
    let from_byte = byte_index_for_utf16(line, from16);
    let to_byte = byte_index_for_utf16(line, to16);
    let slice = &line[from_byte..to_byte];
    let prefix = if from16 > 0 { "…" } else { "" };
    let suffix = if to16 < total16 { "…" } else { "" };
    let prefix_len16 = utf16_len(prefix);
    let text = format!("{prefix}{slice}{suffix}");
    let start_in_preview = utf16_offset(slice, byte_start - from_byte) + prefix_len16;
    let end_in_preview = start_in_preview + len16;
    (text, start_in_preview, end_in_preview)
}

struct LineSink<'a> {
    regex: &'a Regex,
    matches: Vec<SearchMatch>,
    max_matches: usize,
    truncated: bool,
}

impl<'a> Sink for LineSink<'a> {
    type Error = io::Error;

    fn matched(&mut self, _searcher: &Searcher, mat: &SinkMatch<'_>) -> Result<bool, io::Error> {
        let line_number = mat.line_number().unwrap_or(0) as usize;
        let decoded = String::from_utf8_lossy(mat.bytes());
        let line = decoded.trim_end_matches(|ch| ch == '\r' || ch == '\n');
        if utf16_len(line) > MAX_LINE_LENGTH {
            return Ok(true);
        }
        let mut per_line = 0usize;
        for found in self.regex.find_iter(line) {
            if self.matches.len() >= self.max_matches {
                self.truncated = true;
                return Ok(false);
            }
            let byte_start = found.start();
            let byte_len = found.end() - found.start();
            let (preview, match_start, match_end) = make_preview(line, byte_start, byte_len);
            self.matches.push(SearchMatch {
                line: line_number,
                column: utf16_offset(line, byte_start) + 1,
                length: utf16_len(&line[byte_start..byte_start + byte_len]),
                preview,
                match_start,
                match_end,
            });
            per_line += 1;
            if per_line >= MAX_MATCHES_PER_LINE {
                break;
            }
        }
        if self.matches.len() >= self.max_matches {
            self.truncated = true;
            return Ok(false);
        }
        Ok(true)
    }
}

pub fn search(root: &str, options: &SearchOptions) -> Result<SearchResponse, String> {
    let started = Instant::now();
    if options.query.is_empty() {
        return Ok(empty_response());
    }
    let matchers = build_matchers(options)?;
    let max_results = options.max_results.unwrap_or(2000);
    let SearchWalker { builder, filter } = build_search_walker(root, options)?;

    let detail = Arc::new(matchers.detail);
    let line = Arc::new(matchers.line);
    let results: Arc<Mutex<Vec<SearchFileResult>>> = Arc::new(Mutex::new(Vec::new()));
    let total_matches = Arc::new(AtomicUsize::new(0));
    let truncated = Arc::new(AtomicBool::new(false));

    builder.build_parallel().run(|| {
        let detail = Arc::clone(&detail);
        let line = Arc::clone(&line);
        let results = Arc::clone(&results);
        let total_matches = Arc::clone(&total_matches);
        let truncated = Arc::clone(&truncated);
        let filter = Arc::clone(&filter);
        let mut searcher_builder = SearcherBuilder::new();
        searcher_builder.line_number(true);
        searcher_builder.binary_detection(BinaryDetection::quit(0));
        let mut searcher = searcher_builder.build();
        Box::new(move |entry| {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => return WalkState::Continue,
            };
            if !entry.file_type().map(|kind| kind.is_file()).unwrap_or(false) {
                return WalkState::Continue;
            }
            if !filter.allows(entry.path()) {
                return WalkState::Continue;
            }
            let current = total_matches.load(Ordering::Relaxed);
            if current >= max_results {
                truncated.store(true, Ordering::Relaxed);
                return WalkState::Quit;
            }
            let mut sink = LineSink {
                regex: detail.as_ref(),
                matches: Vec::new(),
                max_matches: max_results - current,
                truncated: false,
            };
            let _ = searcher.search_path(&*line, entry.path(), &mut sink);
            if sink.truncated {
                truncated.store(true, Ordering::Relaxed);
            }
            if !sink.matches.is_empty() {
                total_matches.fetch_add(sink.matches.len(), Ordering::Relaxed);
                let path = entry.path().to_string_lossy().to_string();
                if let Ok(mut files) = results.lock() {
                    files.push(SearchFileResult {
                        path,
                        matches: sink.matches,
                    });
                }
            }
            WalkState::Continue
        })
    });

    let mut files = {
        let mut guard = match results.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        std::mem::take(&mut *guard)
    };
    files.sort_by(|a, b| a.path.cmp(&b.path));
    let total_files = files.len();
    Ok(SearchResponse {
        files,
        total_files,
        total_matches: total_matches.load(Ordering::Relaxed),
        truncated: truncated.load(Ordering::Relaxed),
        took_ms: started.elapsed().as_millis() as u64,
    })
}

pub fn replace_all(root: &str, options: &SearchOptions) -> Result<ReplaceResponse, String> {
    if options.query.is_empty() {
        return Ok(empty_replace_response());
    }
    let matchers = build_matchers(options)?;
    let detail = matchers.detail;
    let replacement = options.replace.clone().unwrap_or_default();
    let translated = if options.is_regex {
        Some(translate_replacement(&replacement))
    } else {
        None
    };
    let SearchWalker { builder, filter } = build_search_walker(root, options)?;
    let mut files_changed = 0usize;
    let mut replacements = 0usize;

    for entry in builder.build() {
        let Ok(entry) = entry else {
            continue;
        };
        if !entry.file_type().map(|kind| kind.is_file()).unwrap_or(false) {
            continue;
        }
        if !filter.allows(entry.path()) {
            continue;
        }
        let path = entry.path();
        let bytes = match std::fs::read(path) {
            Ok(bytes) => bytes,
            Err(_) => continue,
        };
        let decoded = decode_text(&bytes);
        if decoded.binary {
            continue;
        }
        let source = decoded.content;
        let count = detail.find_iter(&source).count();
        if count == 0 {
            continue;
        }
        let next = match &translated {
            Some(template) => detail.replace_all(&source, template.as_str()).into_owned(),
            None => detail
                .replace_all(&source, |_: &Captures<'_>| replacement.clone())
                .into_owned(),
        };
        if next == source {
            continue;
        }
        let encoded = encode_text(&next, &decoded.eol, decoded.bom);
        if std::fs::write(path, encoded.as_bytes()).is_ok() {
            files_changed += 1;
            replacements += count;
        }
    }
    Ok(ReplaceResponse {
        files_changed,
        replacements,
    })
}

/// Translates JavaScript replacement syntax (`$1`, `$&`, `$$`) to the syntax
/// of the regex crate (`${1}`, `${0}`, `$$`).
fn translate_replacement(replacement: &str) -> String {
    let chars: Vec<char> = replacement.chars().collect();
    let mut out = String::with_capacity(replacement.len() + 8);
    let mut index = 0usize;
    while index < chars.len() {
        if chars[index] == '$' && index + 1 < chars.len() {
            let next = chars[index + 1];
            if next == '$' {
                out.push_str("$$");
                index += 2;
                continue;
            }
            if next == '&' {
                out.push_str("${0}");
                index += 2;
                continue;
            }
            if next.is_ascii_digit() {
                let mut cursor = index + 1;
                let mut digits = String::new();
                while cursor < chars.len() && chars[cursor].is_ascii_digit() && digits.len() < 2 {
                    digits.push(chars[cursor]);
                    cursor += 1;
                }
                out.push_str("${");
                out.push_str(&digits);
                out.push('}');
                index = cursor;
                continue;
            }
        }
        out.push(chars[index]);
        index += 1;
    }
    out
}
