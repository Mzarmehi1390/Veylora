use std::ffi::OsStr;
use std::path::Path;
use std::process::{Command, Stdio};

use serde::Serialize;

#[derive(Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum GitChangeStatus {
    Modified,
    Added,
    Deleted,
    Renamed,
    Untracked,
    Conflicted,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct GitChange {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
    pub status: GitChangeStatus,
    pub staged: bool,
    pub unstaged: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub is_repo: bool,
    pub branch: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub changes: Vec<GitChange>,
}

impl GitStatus {
    fn empty() -> Self {
        Self {
            is_repo: false,
            branch: None,
            ahead: 0,
            behind: 0,
            changes: Vec::new(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiff {
    pub path: String,
    pub original: String,
    pub modified: String,
    pub language: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitLogEntry {
    pub hash: String,
    pub short_hash: String,
    pub author: String,
    pub date: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refs: Option<String>,
    pub parents: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchListing {
    pub current: Option<String>,
    pub local: Vec<String>,
    pub remote: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranches {
    pub current: Option<String>,
    pub all: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStashEntry {
    pub index: u32,
    pub message: String,
    pub branch: Option<String>,
    pub date: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitFile {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
    pub status: GitChangeStatus,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitDetails {
    pub hash: String,
    pub short_hash: String,
    pub author: String,
    pub author_email: String,
    pub date: String,
    pub message: String,
    pub body: String,
    pub parents: Vec<String>,
    pub files: Vec<GitCommitFile>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitOperationResult {
    pub ok: bool,
    pub output: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameEntry {
    pub line: u32,
    pub hash: String,
    pub short_hash: String,
    pub author: String,
    pub date: String,
    pub summary: String,
}

struct GitOutput {
    stdout: String,
    stderr: String,
}

struct GitError {
    message: String,
    stdout: String,
    stderr: String,
}

impl GitError {
    fn output(&self) -> String {
        format!("{}{}", self.stdout, self.stderr)
    }
}

fn git<S: AsRef<OsStr>>(root: &str, args: &[S]) -> Result<GitOutput, GitError> {
    if crate::remote::is_virtual(root) {
        let args: Vec<String> = args
            .iter()
            .map(|arg| arg.as_ref().to_string_lossy().to_string())
            .collect();
        return match crate::remote::git_command_output(root, &args) {
            Ok((0, stdout, stderr)) => Ok(GitOutput { stdout, stderr }),
            Ok((code, stdout, stderr)) => {
                let message = if stderr.is_empty() {
                    format!("git exited with code {code}")
                } else {
                    stderr.clone()
                };
                Err(GitError {
                    message,
                    stdout,
                    stderr,
                })
            }
            Err(message) => Err(GitError {
                message: message.clone(),
                stdout: String::new(),
                stderr: message,
            }),
        };
    }
    let mut command = Command::new("git");
    command
        .args(args)
        .current_dir(root)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let output = command.output().map_err(|error| {
        let message = error.to_string();
        GitError {
            message: message.clone(),
            stdout: String::new(),
            stderr: message,
        }
    })?;
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let code = output.status.code().unwrap_or(1);
    if output.status.success() {
        Ok(GitOutput { stdout, stderr })
    } else {
        let message = if stderr.is_empty() {
            format!("git exited with code {code}")
        } else {
            stderr.clone()
        };
        Err(GitError {
            message,
            stdout,
            stderr,
        })
    }
}

pub fn status(root: Option<&str>) -> GitStatus {
    let Some(root) = root else {
        return GitStatus::empty();
    };
    let inside = git(root, &["rev-parse", "--is-inside-work-tree"])
        .map(|output| output.stdout.trim().to_string())
        .unwrap_or_default();
    if inside != "true" {
        return GitStatus::empty();
    }

    let branch = current_branch(root);

    let mut ahead = 0u32;
    let mut behind = 0u32;
    if let Ok(upstream) = git(
        root,
        &[
            "rev-list",
            "--left-right",
            "--count",
            "HEAD...@{upstream}",
        ],
    ) {
        let mut parts = upstream.stdout.split_whitespace();
        ahead = parts
            .next()
            .and_then(|value| value.parse::<u32>().ok())
            .unwrap_or(0);
        behind = parts
            .next()
            .and_then(|value| value.parse::<u32>().ok())
            .unwrap_or(0);
    }

    let mut changes: Vec<GitChange> = Vec::new();
    if let Ok(porcelain) = git(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignore-submodules=none",
        ],
    ) {
        let tokens: Vec<&str> = porcelain.stdout.split('\0').collect();
        let mut index = 0usize;
        while index < tokens.len() {
            let token = tokens[index];
            index += 1;
            if token.len() < 3 {
                continue;
            }
            let bytes = token.as_bytes();
            let x = bytes[0] as char;
            let y = bytes[1] as char;
            let file_path = &token[3..];
            let mut old_path: Option<String> = None;
            if matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C') {
                if index < tokens.len() {
                    old_path = Some(tokens[index].to_string());
                    index += 1;
                }
            }
            let staged = x != ' ' && x != '?';
            let unstaged = y != ' ' || x == '?';
            changes.push(GitChange {
                path: join_root(root, file_path),
                old_path: old_path.map(|path| join_root(root, &path)),
                status: map_status(x, y),
                staged,
                unstaged,
            });
        }
        changes.sort_by(|a, b| {
            a.path
                .to_lowercase()
                .cmp(&b.path.to_lowercase())
                .then_with(|| a.path.cmp(&b.path))
        });
    }

    GitStatus {
        is_repo: true,
        branch,
        ahead,
        behind,
        changes,
    }
}

pub fn diff(root: Option<&str>, file_path: &str, staged: bool) -> Result<GitDiff, String> {
    let Some(root) = root else {
        return Err("No workspace open".to_string());
    };
    let rel = relative_path(Some(root), file_path);
    let original: String;
    let modified: String;

    if staged {
        let head_spec = format!("HEAD:{rel}");
        let index_spec = format!(":{rel}");
        original = show(root, &head_spec);
        modified = show(root, &index_spec);
    } else {
        let tracked = git(root, &["ls-files", "--error-unmatch", "--", rel.as_str()]).is_ok();
        original = if tracked {
            let index_spec = format!(":{rel}");
            show(root, &index_spec)
        } else {
            String::new()
        };
        modified = if crate::remote::is_virtual(file_path) {
            crate::remote::read_remote_raw(file_path)
                .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
                .unwrap_or_default()
        } else if crate::remote::is_virtual(root) {
            crate::remote::read_remote_raw(&join_root(root, &rel))
                .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
                .unwrap_or_default()
        } else {
            std::fs::read(file_path)
                .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
                .unwrap_or_default()
        };
    }

    Ok(GitDiff {
        path: file_path.to_string(),
        original: normalize(&original),
        modified: normalize(&modified),
        language: language_for_path(file_path),
    })
}

fn show(root: &str, spec: &str) -> String {
    git(root, &["show", spec])
        .map(|output| output.stdout)
        .unwrap_or_default()
}

pub fn stage(root: Option<&str>, paths: &[String]) -> Result<(), String> {
    let Some(root) = root else {
        return Ok(());
    };
    if paths.is_empty() {
        return Ok(());
    }
    let rels: Vec<String> = paths
        .iter()
        .map(|path| relative_path(Some(root), path))
        .collect();
    let mut args: Vec<&str> = vec!["add", "--"];
    args.extend(rels.iter().map(String::as_str));
    git(root, &args).map(|_| ()).map_err(|error| error.message)
}

pub fn unstage(root: Option<&str>, paths: &[String]) -> Result<(), String> {
    let Some(root) = root else {
        return Ok(());
    };
    let rels: Vec<String> = paths
        .iter()
        .map(|path| relative_path(Some(root), path))
        .collect();
    let mut args: Vec<&str> = vec!["reset", "HEAD", "--"];
    args.extend(rels.iter().map(String::as_str));
    if git(root, &args).is_ok() {
        return Ok(());
    }
    let mut fallback: Vec<&str> = vec!["rm", "--cached", "-r", "--"];
    fallback.extend(rels.iter().map(String::as_str));
    git(root, &fallback)
        .map(|_| ())
        .map_err(|error| error.message)
}

pub fn discard(root: Option<&str>, paths: &[String]) -> Result<(), String> {
    let Some(root) = root else {
        return Ok(());
    };
    for file_path in paths {
        let rel = relative_path(Some(root), file_path);
        let untracked = git(root, &["status", "--porcelain", "--", rel.as_str()])
            .ok()
            .map(|output| output.stdout.starts_with("??"))
            .unwrap_or(false);
        if untracked {
            if crate::remote::is_virtual(root) {
                let target = if crate::remote::is_virtual(file_path) {
                    file_path.clone()
                } else {
                    join_root(root, &rel)
                };
                crate::remote::delete_remote_path(&target)?;
            } else {
                let path = Path::new(file_path);
                let removal = if path.is_dir() {
                    std::fs::remove_dir_all(path)
                } else {
                    std::fs::remove_file(path)
                };
                if let Err(error) = removal {
                    if error.kind() != std::io::ErrorKind::NotFound {
                        return Err(error.to_string());
                    }
                }
            }
        } else if git(root, &["restore", "--worktree", "--", rel.as_str()]).is_err() {
            git(root, &["checkout", "--", rel.as_str()]).map_err(|error| error.message)?;
        }
    }
    Ok(())
}

pub fn staged_diff(root: Option<&str>) -> String {
    let Some(root) = root else {
        return String::new();
    };
    let mut text = git(root, &["diff", "--cached", "--no-color"])
        .map(|output| output.stdout)
        .unwrap_or_default();
    // Fall back to cached stat + names when the diff is empty but changes are staged.
    if text.trim().is_empty() {
        text = git(root, &["diff", "--cached", "--stat"])
            .map(|output| output.stdout)
            .unwrap_or_default();
    }
    const MAX: usize = 24_000;
    if text.chars().count() > MAX {
        let truncated: String = text.chars().take(MAX).collect();
        return format!("{truncated}\n…(truncated)…");
    }
    text
}

pub fn commit(root: Option<&str>, message: &str) -> Result<GitOperationResult, String> {
    let Some(root) = root else {
        return Err("No workspace open".to_string());
    };
    match git(root, &["commit", "-m", message]) {
        Ok(result) => Ok(GitOperationResult {
            ok: true,
            output: format!("{}{}", result.stdout, result.stderr),
        }),
        Err(error) => Ok(GitOperationResult {
            ok: false,
            output: error.output(),
        }),
    }
}

pub fn branches(root: Option<&str>) -> GitBranches {
    let Some(root) = root else {
        return GitBranches {
            current: None,
            all: Vec::new(),
        };
    };
    let current = current_branch(root);
    let all = git(root, &["branch", "--format=%(refname:short)"])
        .map(|output| non_empty_lines(&output.stdout))
        .unwrap_or_default();
    GitBranches { current, all }
}

pub fn checkout(root: Option<&str>, branch: &str) -> Result<(), String> {
    let Some(root) = root else {
        return Ok(());
    };
    git(root, &["checkout", branch])
        .map(|_| ())
        .map_err(|error| error.message)
}

pub fn checkout_remote(root: Option<&str>, remote_branch: &str) -> GitOperationResult {
    let Some(root) = root else {
        return GitOperationResult {
            ok: false,
            output: "No workspace open".to_string(),
        };
    };
    let local = remote_branch
        .split('/')
        .skip(1)
        .collect::<Vec<_>>()
        .join("/");
    let local_ref = format!("refs/heads/{local}");
    let exists = git(
        root,
        &["rev-parse", "--verify", "--quiet", local_ref.as_str()],
    )
    .is_ok();
    if exists {
        return run_operation(
            Some(root),
            &["checkout", local.as_str()],
            &format!("Switched to branch {local}."),
        );
    }
    run_operation(
        Some(root),
        &["checkout", "-b", local.as_str(), "--track", remote_branch],
        &format!("Checked out remote branch {remote_branch}."),
    )
}

pub fn branch_listing(root: Option<&str>) -> GitBranchListing {
    let Some(root) = root else {
        return GitBranchListing {
            current: None,
            local: Vec::new(),
            remote: Vec::new(),
        };
    };
    let current = current_branch(root);
    let local = git(root, &["branch", "--format=%(refname:short)"])
        .map(|output| non_empty_lines(&output.stdout))
        .unwrap_or_default();
    let remote = git(root, &["branch", "-r", "--format=%(refname:short)"])
        .map(|output| {
            non_empty_lines(&output.stdout)
                .into_iter()
                .filter(|name| !name.ends_with("/HEAD"))
                .collect()
        })
        .unwrap_or_default();
    GitBranchListing {
        current,
        local,
        remote,
    }
}

pub fn create_branch(root: Option<&str>, name: &str, checkout_branch: bool) -> GitOperationResult {
    let success = format!("Created branch {name}.");
    if checkout_branch {
        run_operation(root, &["checkout", "-b", name], &success)
    } else {
        run_operation(root, &["branch", name], &success)
    }
}

pub fn delete_branch(root: Option<&str>, name: &str, force: bool) -> GitOperationResult {
    let flag = if force { "-D" } else { "-d" };
    run_operation(root, &["branch", flag, name], &format!("Deleted branch {name}."))
}

pub fn rename_branch(root: Option<&str>, from: &str, to: &str) -> GitOperationResult {
    run_operation(
        root,
        &["branch", "-m", from, to],
        &format!("Renamed branch {from} to {to}."),
    )
}

pub fn merge(root: Option<&str>, branch: &str) -> GitOperationResult {
    run_operation(
        root,
        &["merge", "--no-edit", branch],
        &format!("Merged {branch}."),
    )
}

pub fn fetch(root: Option<&str>) -> GitOperationResult {
    run_operation(root, &["fetch", "--all", "--prune"], "Fetched from all remotes.")
}

pub fn pull(root: Option<&str>) -> GitOperationResult {
    run_operation(root, &["pull", "--ff-only"], "Pulled from the remote.")
}

pub fn push(root: Option<&str>, set_upstream: bool) -> GitOperationResult {
    if set_upstream {
        if let Some(root_path) = root {
            if let Some(branch) = current_branch(root_path) {
                return run_operation(
                    Some(root_path),
                    &["push", "--set-upstream", "origin", branch.as_str()],
                    "Pushed to origin.",
                );
            }
        }
    }
    run_operation(root, &["push"], "Pushed to the remote.")
}

pub fn stash(root: Option<&str>, message: Option<&str>) -> GitOperationResult {
    match message.map(str::trim).filter(|value| !value.is_empty()) {
        Some(message) => run_operation(
            root,
            &["stash", "push", "--include-untracked", "-m", message],
            "Saved working directory to the stash.",
        ),
        None => run_operation(
            root,
            &["stash", "push", "--include-untracked"],
            "Saved working directory to the stash.",
        ),
    }
}

pub fn stash_list(root: Option<&str>) -> Vec<GitStashEntry> {
    let Some(root) = root else {
        return Vec::new();
    };
    let Some(result) = git(root, &["stash", "list", "--format=%gd%x00%gs%x00%ci"]).ok() else {
        return Vec::new();
    };
    result
        .stdout
        .lines()
        .filter(|line| !line.is_empty())
        .enumerate()
        .map(|(fallback, line)| {
            let mut parts = line.split('\0');
            let reference = parts.next().unwrap_or("");
            let subject = parts.next().unwrap_or("");
            let date = parts.next().unwrap_or("");
            let (branch, message) = parse_stash_subject(subject);
            GitStashEntry {
                index: stash_index(reference, fallback),
                message,
                branch,
                date: date.to_string(),
            }
        })
        .collect()
}

pub fn stash_apply(root: Option<&str>, index: u32) -> GitOperationResult {
    let reference = format!("stash@{{{index}}}");
    run_operation(
        root,
        &["stash", "apply", reference.as_str()],
        "Applied stashed changes.",
    )
}

pub fn stash_pop(root: Option<&str>, index: u32) -> GitOperationResult {
    let reference = format!("stash@{{{index}}}");
    run_operation(
        root,
        &["stash", "pop", reference.as_str()],
        "Applied and dropped stashed changes.",
    )
}

pub fn stash_drop(root: Option<&str>, index: u32) -> GitOperationResult {
    let reference = format!("stash@{{{index}}}");
    run_operation(
        root,
        &["stash", "drop", reference.as_str()],
        "Dropped stashed changes.",
    )
}

pub fn commit_details(root: Option<&str>, hash: &str) -> Option<GitCommitDetails> {
    let root = root?;
    let meta = git(
        root,
        &[
            "show",
            "-s",
            "--pretty=format:%H%x00%h%x00%an%x00%ae%x00%ad%x00%s%x00%b%x00%P",
            "--date=iso",
            hash,
        ],
    )
    .ok()?;
    let fields: Vec<&str> = meta.stdout.split('\0').collect();
    let field = |index: usize| fields.get(index).copied().unwrap_or("");
    let full_hash = if field(0).is_empty() { hash } else { field(0) };
    let short_hash = if fields.get(1).is_none() {
        hash.get(..7).unwrap_or(hash)
    } else {
        field(1)
    };

    let mut files: Vec<GitCommitFile> = Vec::new();
    if let Ok(name_status) = git(
        root,
        &[
            "show",
            "--name-status",
            "--format=",
            "-M",
            "--find-renames",
            hash,
        ],
    ) {
        for line in name_status.stdout.lines() {
            if line.trim().is_empty() {
                continue;
            }
            let mut parts = line.split('\t');
            let raw_status = parts.next().unwrap_or("");
            let first = parts.next().unwrap_or("");
            let second = parts.next().unwrap_or("");
            if first.is_empty() {
                continue;
            }
            let letter = raw_status.chars().next().unwrap_or('M');
            let renamed = letter == 'R' || letter == 'C';
            let path = join_root(root, if renamed && !second.is_empty() { second } else { first });
            files.push(GitCommitFile {
                path,
                old_path: if renamed && !second.is_empty() {
                    Some(join_root(root, first))
                } else {
                    None
                },
                status: map_commit_status(letter),
            });
        }
    }

    Some(GitCommitDetails {
        hash: full_hash.to_string(),
        short_hash: short_hash.to_string(),
        author: field(2).to_string(),
        author_email: field(3).to_string(),
        date: field(4).to_string(),
        message: field(5).to_string(),
        body: field(6).trim().to_string(),
        parents: field(7)
            .split(' ')
            .filter(|parent| !parent.is_empty())
            .map(str::to_string)
            .collect(),
        files,
    })
}

pub fn commit_file_diff(
    root: Option<&str>,
    hash: &str,
    file_path: &str,
) -> Result<GitDiff, String> {
    let Some(root) = root else {
        return Err("No workspace open".to_string());
    };
    let rel = relative_path(Some(root), file_path);
    let parent = commit_details(Some(root), hash)
        .and_then(|details| details.parents.first().cloned());
    let original = match parent {
        Some(parent) => {
            let spec = format!("{parent}:{rel}");
            show(root, &spec)
        }
        None => String::new(),
    };
    let spec = format!("{hash}:{rel}");
    let modified = show(root, &spec);
    Ok(GitDiff {
        path: file_path.to_string(),
        original: normalize(&original),
        modified: normalize(&modified),
        language: language_for_path(file_path),
    })
}

pub fn init(root: Option<&str>) -> Result<(), String> {
    let Some(root) = root else {
        return Ok(());
    };
    git(root, &["init"]).map(|_| ()).map_err(|error| error.message)
}

pub fn log(root: Option<&str>, limit: u32) -> Vec<GitLogEntry> {
    let Some(root) = root else {
        return Vec::new();
    };
    let limit_arg = format!("-n{limit}");
    let Some(result) = git(
        root,
        &[
            "log",
            limit_arg.as_str(),
            "--pretty=format:%h%x00%H%x00%an%x00%ad%x00%s%x00%D%x00%P",
            "--date=iso",
        ],
    )
    .ok() else {
        return Vec::new();
    };
    result
        .stdout
        .lines()
        .filter(|line| !line.is_empty())
        .map(|line| {
            let fields: Vec<&str> = line.split('\0').collect();
            let field = |index: usize| fields.get(index).copied().unwrap_or("");
            let refs = field(5);
            GitLogEntry {
                short_hash: field(0).to_string(),
                hash: field(1).to_string(),
                author: field(2).to_string(),
                date: field(3).to_string(),
                message: field(4).to_string(),
                refs: if refs.is_empty() {
                    None
                } else {
                    Some(refs.to_string())
                },
                parents: field(6)
                    .split(' ')
                    .filter(|parent| !parent.is_empty())
                    .map(str::to_string)
                    .collect(),
            }
        })
        .collect()
}

pub fn blame(root: Option<&str>, file_path: &str) -> Vec<BlameEntry> {
    let Some(root) = root else {
        return Vec::new();
    };
    let rel = relative_path(Some(root), file_path);
    let Some(result) = git(root, &["blame", "--porcelain", "--", rel.as_str()]).ok() else {
        return Vec::new();
    };
    if result.stdout.is_empty() {
        return Vec::new();
    }
    let lines: Vec<&str> = result.stdout.split('\n').collect();
    let mut entries: Vec<BlameEntry> = Vec::new();
    let mut index = 0usize;
    while index < lines.len() {
        let Some((hash, final_line)) = parse_blame_header(lines[index]) else {
            index += 1;
            continue;
        };
        index += 1;
        let mut author = String::new();
        let mut author_time: i64 = 0;
        let mut summary = String::new();
        while index < lines.len() && !lines[index].starts_with('\t') {
            let field = lines[index];
            if let Some(value) = field.strip_prefix("author ") {
                author = value.to_string();
            } else if let Some(value) = field.strip_prefix("author-time ") {
                author_time = value.trim().parse().unwrap_or(0);
            } else if let Some(value) = field.strip_prefix("summary ") {
                summary = value.to_string();
            }
            index += 1;
        }
        // Skip the tab-prefixed content line.
        index += 1;
        let short_hash = hash.get(..7).unwrap_or(&hash).to_string();
        entries.push(BlameEntry {
            line: final_line,
            hash,
            short_hash,
            author,
            date: if author_time != 0 {
                iso_date_from_unix(author_time)
            } else {
                String::new()
            },
            summary,
        });
    }
    entries
}

fn parse_blame_header(line: &str) -> Option<(String, u32)> {
    let mut parts = line.split(' ');
    let hash = parts.next()?;
    if hash.len() != 40 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let source_line = parts.next()?;
    let final_line = parts.next()?;
    let count = parts.next();
    if parts.next().is_some() {
        return None;
    }
    if source_line.is_empty()
        || final_line.is_empty()
        || !source_line.bytes().all(|byte| byte.is_ascii_digit())
        || !final_line.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    if let Some(count) = count {
        if count.is_empty() || !count.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
    }
    Some((hash.to_string(), final_line.parse::<u32>().ok()?))
}

fn current_branch(root: &str) -> Option<String> {
    git(root, &["rev-parse", "--abbrev-ref", "HEAD"])
        .ok()
        .and_then(|output| {
            let name = output.stdout.trim().to_string();
            if name.is_empty() {
                None
            } else {
                Some(name)
            }
        })
}

fn run_operation<S: AsRef<OsStr>>(
    root: Option<&str>,
    args: &[S],
    success_message: &str,
) -> GitOperationResult {
    let Some(root) = root else {
        return GitOperationResult {
            ok: false,
            output: "No workspace open".to_string(),
        };
    };
    match git(root, args) {
        Ok(result) => {
            let output = format!("{}{}", result.stdout, result.stderr);
            let trimmed = output.trim();
            GitOperationResult {
                ok: true,
                output: if trimmed.is_empty() {
                    success_message.to_string()
                } else {
                    trimmed.to_string()
                },
            }
        }
        Err(error) => GitOperationResult {
            ok: false,
            output: error.output(),
        },
    }
}

fn map_status(x: char, y: char) -> GitChangeStatus {
    if x == '?' || y == '?' {
        return GitChangeStatus::Untracked;
    }
    if x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D') {
        return GitChangeStatus::Conflicted;
    }
    if x == 'R' || y == 'R' || x == 'C' || y == 'C' {
        return GitChangeStatus::Renamed;
    }
    if x == 'A' || y == 'A' {
        return GitChangeStatus::Added;
    }
    if x == 'D' || y == 'D' {
        return GitChangeStatus::Deleted;
    }
    GitChangeStatus::Modified
}

fn map_commit_status(letter: char) -> GitChangeStatus {
    match letter {
        'A' => GitChangeStatus::Added,
        'D' => GitChangeStatus::Deleted,
        'R' | 'C' => GitChangeStatus::Renamed,
        'U' => GitChangeStatus::Conflicted,
        _ => GitChangeStatus::Modified,
    }
}

fn normalize(text: &str) -> String {
    text.replace("\r\n", "\n")
}

fn join_root(root: &str, relative: &str) -> String {
    if crate::remote::is_virtual(root) {
        let base = root.trim_end_matches('/');
        let rel = relative.trim_start_matches(['/', '\\']).replace('\\', "/");
        if rel.is_empty() {
            return root.to_string();
        }
        return format!("{base}/{rel}");
    }
    Path::new(root)
        .join(relative)
        .to_string_lossy()
        .to_string()
}

fn relative_path(root: Option<&str>, file_path: &str) -> String {
    let normalized = file_path.replace('\\', "/");
    let Some(root) = root else {
        return normalized;
    };
    let root_norm = root.replace('\\', "/");
    let root_trimmed = root_norm.trim_end_matches('/');
    if let Some(rest) = normalized.strip_prefix(root_trimmed) {
        if let Some(rest) = rest.strip_prefix('/') {
            return rest.to_string();
        }
        if rest.is_empty() {
            return String::new();
        }
    }
    if cfg!(windows) {
        if let Some(head) = normalized.get(..root_trimmed.len()) {
            if head.eq_ignore_ascii_case(root_trimmed) {
                if let Some(rest) = normalized.get(root_trimmed.len()..) {
                    if let Some(rest) = rest.strip_prefix('/') {
                        return rest.to_string();
                    }
                }
            }
        }
    }
    normalized
}

fn non_empty_lines(text: &str) -> Vec<String> {
    text.lines()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect()
}

fn stash_index(reference: &str, fallback: usize) -> u32 {
    if let (Some(open), Some(close)) = (reference.find('{'), reference.rfind('}')) {
        if close > open + 1 {
            if let Ok(index) = reference[open + 1..close].parse::<u32>() {
                return index;
            }
        }
    }
    fallback as u32
}

fn parse_stash_subject(subject: &str) -> (Option<String>, String) {
    let rest = subject
        .strip_prefix("WIP on ")
        .or_else(|| subject.strip_prefix("On "));
    if let Some(rest) = rest {
        if let Some((branch, message)) = rest.split_once(": ") {
            if !branch.is_empty() && !branch.contains(':') {
                return (Some(branch.to_string()), message.to_string());
            }
        }
    }
    (None, subject.to_string())
}

fn iso_date_from_unix(seconds: i64) -> String {
    let days = seconds.div_euclid(86_400);
    let z = days + 719_468;
    let era = (if z >= 0 { z } else { z - 146_096 }) / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    if month <= 2 {
        year += 1;
    }
    format!("{year:04}-{month:02}-{day:02}")
}

fn language_for_path(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let name = normalized.rsplit('/').next().unwrap_or(path);
    let lower = name.to_lowercase();
    if lower == "dockerfile" || lower == "containerfile" {
        return "dockerfile".to_string();
    }
    if lower == "makefile" || lower == "gnumakefile" {
        return "makefile".to_string();
    }
    if lower == ".gitignore" || lower == ".gitattributes" || lower == ".npmignore" {
        return "plaintext".to_string();
    }
    if lower == ".env" || lower.starts_with(".env.") {
        return "ini".to_string();
    }
    let Some(dot) = lower.rfind('.') else {
        return "plaintext".to_string();
    };
    let extension = &lower[dot + 1..];
    let language = match extension {
        "js" | "mjs" | "cjs" | "jsx" => "javascript",
        "ts" | "mts" | "cts" | "tsx" => "typescript",
        "json" | "jsonc" | "json5" => "json",
        "html" | "htm" | "vue" | "svelte" => "html",
        "css" => "css",
        "scss" => "scss",
        "less" => "less",
        "md" | "markdown" | "mdx" => "markdown",
        "py" => "python",
        "rb" => "ruby",
        "go" => "go",
        "rs" => "rust",
        "java" => "java",
        "kt" | "kts" => "kotlin",
        "c" | "h" => "c",
        "cpp" | "cc" | "cxx" | "hpp" => "cpp",
        "cs" => "csharp",
        "php" => "php",
        "swift" => "swift",
        "sh" | "bash" | "zsh" => "shell",
        "ps1" | "psm1" => "powershell",
        "bat" | "cmd" => "bat",
        "yml" | "yaml" => "yaml",
        "toml" | "ini" | "conf" => "ini",
        "xml" | "svg" => "xml",
        "sql" => "sql",
        "graphql" | "gql" => "graphql",
        "dockerfile" => "dockerfile",
        "makefile" => "makefile",
        "r" => "r",
        "lua" => "lua",
        "dart" => "dart",
        "ex" | "exs" => "elixir",
        "erl" => "erlang",
        "hs" => "haskell",
        "scala" => "scala",
        "clj" => "clojure",
        "tex" => "latex",
        "txt" | "log" | "gitignore" => "plaintext",
        "env" | "editorconfig" => "ini",
        "sol" => "solidity",
        "zig" => "zig",
        "nim" => "nim",
        "tf" | "hcl" => "hcl",
        "proto" => "proto",
        "cmake" => "cmake",
        "gradle" | "groovy" => "groovy",
        "pl" => "perl",
        "v" => "verilog",
        "asm" | "s" => "asm",
        _ => "plaintext",
    };
    language.to_string()
}
