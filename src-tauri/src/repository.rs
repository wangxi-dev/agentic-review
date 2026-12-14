use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
    process::{Command, Output},
    sync::Arc,
};

pub type Result<T> = std::result::Result<T, String>;
pub const JSON_FILE: &str = "agentic-review.comments.json";
pub const MARKDOWN_FILE: &str = "agentic-review.comments.md";
const MAX_FILE: u64 = 5 * 1024 * 1024;
const MAX_IMAGE: u64 = 20 * 1024 * 1024;
const MAX_COMMENTS: u64 = 20 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Diff,
    Commit,
    Folder,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Context {
    pub mode: Mode,
    pub revision: Option<String>,
    pub base: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewComment {
    pub id: String,
    pub path: String,
    #[serde(default)]
    pub old_path: Option<String>,
    pub context: Context,
    pub side: String,
    pub line: Option<u32>,
    pub end_line: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quote: Option<String>,
    pub text: String,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub schema_version: u32,
    pub root: String,
    pub updated_at: String,
    pub comments: Vec<ReviewComment>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    pub initial_file: Option<String>,
    pub single_file: bool,
    pub root: String,
    pub temp_dir: String,
    pub document: Document,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub path: String,
    pub old_path: Option<String>,
    pub status: String,
    pub directory: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub ignored: bool,
}

#[derive(Serialize)]
pub struct FileSearch {
    pub files: Vec<FileEntry>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentMatch {
    pub line: u32,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentSearchFile {
    pub file: FileEntry,
    pub matches: Vec<ContentMatch>,
    pub more_matches: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentSearch {
    pub results: Vec<ContentSearchFile>,
    pub total_matches: u32,
    pub truncated: bool,
}

#[derive(Serialize)]
pub struct Snapshot {
    pub context: Context,
    pub files: Vec<FileEntry>,
}

#[derive(Serialize)]
pub struct Commit {
    pub hash: String,
    pub subject: String,
    pub author: String,
    pub date: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub old: Option<String>,
    pub new: Option<String>,
    pub old_notice: Option<String>,
    pub new_notice: Option<String>,
    pub old_image: Option<String>,
    pub new_image: Option<String>,
}

#[derive(Default)]
struct ContentPart {
    text: Option<String>,
    notice: Option<String>,
    image: Option<String>,
}

impl ContentPart {
    fn notice(message: impl Into<String>) -> Self {
        Self {
            notice: Some(message.into()),
            ..Self::default()
        }
    }
}

#[derive(Clone)]
pub struct Repository {
    pub root: PathBuf,
    pub single_file: Option<String>,
    temp_dir: Arc<tempfile::TempDir>,
}

fn output(root: &Path, args: &[&str]) -> Result<Output> {
    let mut command = Command::new("git");
    command
        .current_dir(root)
        .args([
            "--no-pager",
            "--no-replace-objects",
            "--literal-pathspecs",
            "-c",
            "core.fsmonitor=false",
        ])
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // No console window for Git commands.
    }
    command
        .output()
        .map_err(|e| format!("Cannot run Git. Install Git and ensure it is on PATH: {e}"))
}

fn git(root: &Path, args: &[&str]) -> Result<Vec<u8>> {
    let out = output(root, args)?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned());
    }
    Ok(out.stdout)
}

fn text(bytes: Vec<u8>) -> Result<String> {
    String::from_utf8(bytes).map_err(|_| {
        "Git returned a non-UTF-8 filename or metadata; this repository is not supported.".into()
    })
}

fn reserved(path: &str) -> bool {
    path.eq_ignore_ascii_case(JSON_FILE)
        || path.eq_ignore_ascii_case(MARKDOWN_FILE)
        || path.starts_with(".agentic-review-export-")
}

fn relative(path: &str) -> Result<()> {
    if path.is_empty()
        || path.contains(['\\', ':', '\0'])
        || !Path::new(path)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
        || path
            .split('/')
            .any(|p| p == "." || p == ".." || p.eq_ignore_ascii_case(".git"))
    {
        return Err("Only repository-relative file paths are allowed.".into());
    }
    Ok(())
}

fn valid_hash(value: &str) -> bool {
    (value.len() == 40 || value.len() == 64) && value.bytes().all(|b| b.is_ascii_hexdigit())
}

fn validate_context(context: &Context) -> Result<()> {
    for hash in [&context.base, &context.revision].into_iter().flatten() {
        if !valid_hash(hash) {
            return Err("Invalid review revision.".into());
        }
    }
    if context.mode == Mode::Commit && context.revision.is_none() {
        return Err("Commit mode requires a commit.".into());
    }
    Ok(())
}

fn clean_display_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    if let Some(unc) = text.strip_prefix("\\\\?\\UNC\\") {
        format!("\\\\{unc}")
    } else {
        text.strip_prefix("\\\\?\\").unwrap_or(&text).to_owned()
    }
}

impl Repository {
    pub fn open(path: &str) -> Result<Self> {
        let path = fs::canonicalize(path).map_err(|e| format!("Cannot open folder: {e}"))?;
        if !path.is_dir() {
            return Err("Choose a folder inside a Git working tree.".into());
        }
        let root = text(git(&path, &["rev-parse", "--show-toplevel"])?)?;
        let root = fs::canonicalize(root.trim_end_matches(['\r', '\n']))
            .map_err(|e| format!("Cannot open Git root: {e}"))?;
        let temp_dir = tempfile::Builder::new()
            .prefix("agentic-review-session-")
            .tempdir()
            .map_err(|e| format!("Cannot create temporary comments directory: {e}"))?;
        Ok(Self {
            root,
            single_file: None,
            temp_dir: Arc::new(temp_dir),
        })
    }

    pub fn open_single_file(target: &Path) -> Result<(Self, Opened)> {
        let folder = target.parent().ok_or("Missing parent folder")?;
        let name = target
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or("Invalid filename encoding")?
            .to_owned();
        relative(&name)?;
        let temp_dir = tempfile::Builder::new()
            .prefix("agentic-review-session-")
            .tempdir()
            .map_err(|e| format!("Cannot create temporary comments directory: {e}"))?;
        let repo = Self {
            root: folder.to_path_buf(),
            single_file: Some(name.clone()),
            temp_dir: Arc::new(temp_dir),
        };
        repo.safe_disk_path(&name)?;
        let mut opened = repo.opened()?;
        opened.initial_file = Some(name);
        opened.single_file = true;
        Ok((repo, opened))
    }

    pub fn root_string(&self) -> String {
        // Avoid the Windows verbatim path prefix in the UI and exported documents.
        clean_display_path(&self.root)
    }

    pub fn temp_dir_path(&self) -> &Path {
        self.temp_dir.path()
    }

    pub fn temp_dir_string(&self) -> String {
        clean_display_path(self.temp_dir.path())
    }

    pub fn open_target(path: &str) -> Result<(Self, Opened)> {
        let target = fs::canonicalize(path).map_err(|e| format!("Cannot open target: {e}"))?;
        if target.is_file() {
            return Self::open_single_file(&target);
        }
        let repo = Self::open(target.to_str().ok_or("Invalid path encoding")?)?;
        let opened = repo.opened()?;
        Ok((repo, opened))
    }

    pub fn opened(&self) -> Result<Opened> {
        let document = Document {
            schema_version: 1,
            root: self.root_string(),
            updated_at: String::new(),
            comments: vec![],
        };
        Ok(Opened {
            initial_file: self.single_file.clone(),
            single_file: self.single_file.is_some(),
            root: self.root_string(),
            temp_dir: self.temp_dir_string(),
            document,
        })
    }

    fn resolve(&self, revision: &str) -> Result<String> {
        if revision.is_empty()
            || revision.len() > 512
            || revision.starts_with('-')
            || revision.contains('\0')
        {
            return Err("Enter a valid commit hash, branch, or tag.".into());
        }
        Ok(text(git(
            &self.root,
            &[
                "rev-parse",
                "--verify",
                "--end-of-options",
                &format!("{revision}^{{commit}}"),
            ],
        )?)?
        .trim()
        .to_owned())
    }

    fn head(&self) -> Result<Option<String>> {
        let out = output(&self.root, &["rev-parse", "--verify", "HEAD"])?;
        if out.status.success() {
            return Ok(Some(text(out.stdout)?.trim().to_owned()));
        }
        // Only an unborn branch is an empty baseline; don't hide arbitrary Git errors.
        let symbolic = output(&self.root, &["symbolic-ref", "-q", "HEAD"])?;
        if symbolic.status.success() {
            Ok(None)
        } else {
            Err(String::from_utf8_lossy(&out.stderr).into_owned())
        }
    }

    pub fn commits(&self) -> Result<Vec<Commit>> {
        if self.single_file.is_some() {
            return Ok(vec![]);
        }
        if self.head()?.is_none() {
            return Ok(vec![]);
        }
        let log = text(git(
            &self.root,
            &[
                "log",
                "-200",
                "--format=%H%x00%s%x00%an%x00%aI%x00",
                "HEAD",
                "--",
            ],
        )?)?;
        let fields: Vec<_> = log.split('\0').collect();
        Ok(fields
            .as_chunks::<4>()
            .0
            .iter()
            .map(|f| Commit {
                hash: f[0].trim_start_matches('\n').to_owned(),
                subject: f[1].to_owned(),
                author: f[2].to_owned(),
                date: f[3].to_owned(),
            })
            .collect())
    }

    pub fn snapshot(&self, mode: Mode, revision: Option<String>) -> Result<Snapshot> {
        if let Some(file) = &self.single_file {
            return Ok(Snapshot {
                context: Context {
                    mode: Mode::Folder,
                    base: None,
                    revision: None,
                },
                files: vec![FileEntry {
                    path: file.clone(),
                    old_path: None,
                    status: String::new(),
                    directory: false,
                    ignored: false,
                }],
            });
        }
        let (base, revision) = if mode == Mode::Commit {
            let rev = self.resolve(revision.as_deref().unwrap_or("HEAD"))?;
            let parents = text(git(
                &self.root,
                &["rev-list", "--parents", "-n", "1", &rev, "--"],
            )?)?;
            (
                parents.split_whitespace().nth(1).map(str::to_owned),
                Some(rev),
            )
        } else {
            (self.head()?, None)
        };
        let context = Context {
            mode,
            base,
            revision,
        };
        // Status summarizes untracked directories instead of enumerating every file inside.
        let working_status = if context.mode == Mode::Diff {
            parse_working_status(&text(git(
                &self.root,
                &[
                    "status",
                    "--porcelain=v1",
                    "-z",
                    "--untracked-files=normal",
                    "--",
                ],
            )?)?)?
        } else {
            vec![]
        };
        if context.mode == Mode::Diff && !working_status.iter().any(|entry| entry.status != "?") {
            return Ok(Snapshot {
                context,
                files: working_status
                    .into_iter()
                    .filter(|entry| !reserved(&entry.path))
                    .collect(),
            });
        }
        let mut entries = BTreeMap::new();
        if context.mode == Mode::Folder {
            return Ok(Snapshot {
                context,
                files: self.folder_entries("", false)?,
            });
        } else if let Some(base) = &context.base {
            let mut args = vec![
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "--name-status",
                "-z",
                "--find-renames",
                base,
            ];
            if let Some(rev) = &context.revision {
                args.push(rev);
            }
            args.push("--");
            let raw = text(git(&self.root, &args)?)?;
            for entry in parse_status(&raw)? {
                entries.insert(entry.path.clone(), entry);
            }
        } else if let Some(rev) = &context.revision {
            let raw = text(git(
                &self.root,
                &["ls-tree", "-r", "--name-only", "-z", rev, "--"],
            )?)?;
            for path in raw.split('\0').filter(|p| !p.is_empty()) {
                entries.insert(
                    path.to_owned(),
                    FileEntry {
                        path: path.to_owned(),
                        old_path: None,
                        status: "A".into(),
                        directory: false,
                        ignored: false,
                    },
                );
            }
        } else {
            // Unborn repositories have no HEAD; staged entries come directly from status.
            for entry in &working_status {
                entries.insert(entry.path.clone(), entry.clone());
            }
        }
        for entry in working_status
            .into_iter()
            .filter(|entry| entry.status == "?")
        {
            entries.entry(entry.path.clone()).or_insert(entry);
        }
        Ok(Snapshot {
            context,
            files: entries
                .into_values()
                .filter(|f| !reserved(&f.path))
                .collect(),
        })
    }

    /// Read only immediate children; never descend into a directory to populate the tree.
    pub fn folder_entries(&self, directory: &str, include_ignored: bool) -> Result<Vec<FileEntry>> {
        if let Some(file) = &self.single_file {
            return Ok(if directory.is_empty() {
                vec![FileEntry {
                    path: file.clone(),
                    old_path: None,
                    status: String::new(),
                    directory: false,
                    ignored: false,
                }]
            } else {
                vec![]
            });
        }
        let disk = if directory.is_empty() {
            self.root.clone()
        } else {
            self.safe_disk_path(directory)?
        };
        let mut entries = vec![];
        for entry in fs::read_dir(disk).map_err(|e| format!("Cannot list folder: {e}"))? {
            let entry = entry.map_err(|e| e.to_string())?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| "Non-UTF-8 filename.")?;
            let path = if directory.is_empty() {
                name
            } else {
                format!("{directory}/{name}")
            };
            if relative(&path).is_err() || reserved(&path) {
                continue;
            }
            let kind = entry.file_type().map_err(|e| e.to_string())?;
            if kind.is_symlink() {
                continue;
            }
            entries.push(FileEntry {
                path,
                old_path: None,
                status: String::new(),
                directory: kind.is_dir(),
                ignored: false,
            });
        }
        if !entries.is_empty() {
            // One Git process for all immediate children. Git keeps tracked ignored files visible.
            let mut command = Command::new("git");
            command
                .current_dir(&self.root)
                .args(["check-ignore", "--stdin", "-z"])
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped());
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x08000000);
            }
            let mut child = command.spawn().map_err(|e| e.to_string())?;
            let input: Vec<u8> = entries
                .iter()
                .flat_map(|e| e.path.bytes().chain(std::iter::once(0)))
                .collect();
            // Write concurrently so a large ignored listing cannot fill both pipes and deadlock.
            let mut stdin = child.stdin.take().ok_or("Cannot check ignored paths.")?;
            let writer = std::thread::spawn(move || stdin.write_all(&input));
            let out = child.wait_with_output().map_err(|e| e.to_string())?;
            writer
                .join()
                .map_err(|_| "Cannot check ignored paths.")?
                .map_err(|e| e.to_string())?;
            if !out.status.success() && out.status.code() != Some(1) {
                return Err(String::from_utf8_lossy(&out.stderr).into_owned());
            }
            let ignored = text(out.stdout)?;
            let ignored: std::collections::HashSet<_> = ignored.split('\0').collect();
            let mut visible = vec![];
            for mut entry in entries {
                if ignored.contains(entry.path.as_str()) {
                    // An ignored directory can still contain tracked files.
                    let has_tracked = entry.directory
                        && !git(
                            &self.root,
                            &["ls-files", "--cached", "-z", "--", &entry.path],
                        )?
                        .is_empty();
                    if !has_tracked {
                        if !include_ignored {
                            continue;
                        }
                        entry.ignored = true;
                    }
                }
                visible.push(entry);
            }
            entries = visible;
        }
        entries.sort_by(|a, b| b.directory.cmp(&a.directory).then(a.path.cmp(&b.path)));
        Ok(entries)
    }

    pub fn search_files(&self, query: &str) -> Result<FileSearch> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(FileSearch {
                files: vec![],
                truncated: false,
            });
        }
        if let Some(file) = &self.single_file {
            let matches = file.to_lowercase().contains(&query.to_lowercase());
            return Ok(FileSearch {
                files: if matches {
                    vec![FileEntry {
                        path: file.clone(),
                        old_path: None,
                        status: String::new(),
                        directory: false,
                        ignored: false,
                    }]
                } else {
                    vec![]
                },
                truncated: false,
            });
        }
        if query.len() > 512 {
            return Err("Search is limited to 512 characters.".into());
        }
        let glob = query.contains(['*', '?']);
        let pattern = if glob {
            format!(
                "^{}$",
                query
                    .chars()
                    .map(|ch| match ch {
                        '*' => ".*".to_owned(),
                        '?' => ".".to_owned(),
                        _ => regex::escape(&ch.to_string()),
                    })
                    .collect::<String>()
            )
        } else {
            regex::escape(query)
        };
        let matcher = regex::RegexBuilder::new(&pattern)
            .case_insensitive(true)
            .build()
            .map_err(|e| e.to_string())?;
        let mut files = vec![];
        let mut paths = self.working_files()?;
        paths.sort();
        paths.dedup();
        for path in paths {
            let target = if glob && !query.contains('/') {
                path.rsplit('/').next().unwrap_or(&path)
            } else {
                &path
            };
            if reserved(&path) || !matcher.is_match(target) {
                continue;
            }
            // Only stat matching results, never every file in the repository.
            if !self.root.join(&path).is_file() {
                continue;
            }
            if files.len() == 500 {
                return Ok(FileSearch {
                    files,
                    truncated: true,
                });
            }
            files.push(FileEntry {
                path,
                old_path: None,
                status: String::new(),
                directory: false,
                ignored: false,
            });
        }
        Ok(FileSearch {
            files,
            truncated: false,
        })
    }

    pub fn search_content(&self, query: &str, context: &Context) -> Result<ContentSearch> {
        const MAX_FILES: usize = 200;
        const MAX_TOTAL_MATCHES: u32 = 500;
        const MAX_MATCHES_PER_FILE: usize = 20;

        let query = query.trim();
        if query.is_empty() {
            return Ok(ContentSearch {
                results: vec![],
                total_matches: 0,
                truncated: false,
            });
        }
        if query.len() > 512 {
            return Err("Search is limited to 512 characters.".into());
        }
        if self.single_file.is_none() {
            validate_context(context)?;
        }
        let matcher = regex::RegexBuilder::new(&regex::escape(query))
            .case_insensitive(true)
            .build()
            .map_err(|e| e.to_string())?;

        let entries: Vec<FileEntry> = if let Some(file) = &self.single_file {
            vec![FileEntry {
                path: file.clone(),
                old_path: None,
                status: String::new(),
                directory: false,
                ignored: false,
            }]
        } else {
            match context.mode {
                Mode::Folder => {
                    let mut paths = self.working_files()?;
                    paths.sort();
                    paths.dedup();
                    paths
                        .into_iter()
                        .filter(|p| !reserved(p))
                        .map(|path| FileEntry {
                            path,
                            old_path: None,
                            status: String::new(),
                            directory: false,
                            ignored: false,
                        })
                        .collect()
                }
                Mode::Diff => {
                    let snap = self.snapshot(Mode::Diff, None)?;
                    let mut expanded = vec![];
                    for entry in snap.files {
                        if entry.directory {
                            let raw = text(git(
                                &self.root,
                                &[
                                    "ls-files",
                                    "--others",
                                    "--exclude-standard",
                                    "-z",
                                    "--",
                                    &entry.path,
                                ],
                            )?)?;
                            for path in raw.split('\0').filter(|p| !p.is_empty() && !reserved(p)) {
                                expanded.push(FileEntry {
                                    path: path.to_owned(),
                                    old_path: None,
                                    status: "?".into(),
                                    directory: false,
                                    ignored: false,
                                });
                            }
                        } else {
                            expanded.push(entry);
                        }
                    }
                    expanded
                }
                Mode::Commit => {
                    let snap = self.snapshot(Mode::Commit, context.revision.clone())?;
                    snap.files
                        .into_iter()
                        .filter(|e| !e.directory)
                        .collect()
                }
            }
        };

        let mut results = vec![];
        let mut total_matches: u32 = 0;
        let mut truncated = false;

        for file in entries {
            if image_mime(&file.path).is_some() {
                continue;
            }
            let part = if self.single_file.is_some() || context.mode == Mode::Folder {
                self.disk_content(&file.path)?
            } else if context.mode == Mode::Commit {
                if file.status == "D" {
                    self.blob_content(
                        context.base.as_deref(),
                        file.old_path.as_deref().unwrap_or(&file.path),
                    )?
                } else {
                    self.blob_content(context.revision.as_deref(), &file.path)?
                }
            } else if file.status == "D" {
                self.blob_content(
                    context.base.as_deref(),
                    file.old_path.as_deref().unwrap_or(&file.path),
                )?
            } else {
                self.disk_content(&file.path)?
            };
            let Some(text_content) = part.text else {
                continue;
            };

            let mut file_matches = vec![];
            let mut more_matches: u32 = 0;
            for (index, raw_line) in text_content.lines().enumerate() {
                let Some(found) = matcher.find(raw_line) else {
                    continue;
                };
                total_matches += 1;
                if file_matches.len() < MAX_MATCHES_PER_FILE {
                    file_matches.push(ContentMatch {
                        line: (index + 1) as u32,
                        text: match_snippet(raw_line, found.start(), found.end()),
                    });
                } else {
                    more_matches += 1;
                }
                if total_matches >= MAX_TOTAL_MATCHES {
                    truncated = true;
                    break;
                }
            }

            if !file_matches.is_empty() {
                results.push(ContentSearchFile {
                    file,
                    matches: file_matches,
                    more_matches,
                });
                if truncated || results.len() >= MAX_FILES {
                    if results.len() >= MAX_FILES {
                        truncated = true;
                    }
                    break;
                }
            }
        }

        Ok(ContentSearch {
            results,
            total_matches,
            truncated,
        })
    }

    fn working_files(&self) -> Result<Vec<String>> {
        let raw = text(git(
            &self.root,
            &[
                "ls-files",
                "--cached",
                "--others",
                "--exclude-standard",
                "-z",
                "--",
            ],
        )?)?;
        Ok(raw
            .split('\0')
            .filter(|p| !p.is_empty())
            .map(str::to_owned)
            .collect())
    }

    fn safe_disk_path(&self, path: &str) -> Result<PathBuf> {
        relative(path)?;
        let mut current = self.root.clone();
        for part in Path::new(path).components() {
            current.push(part);
            match fs::symlink_metadata(&current) {
                Ok(meta) => {
                    if meta.file_type().is_symlink() {
                        return Err("Symbolic links are not opened or overwritten.".into());
                    }
                    let canonical = fs::canonicalize(&current).map_err(|e| e.to_string())?;
                    if !canonical.starts_with(&self.root) {
                        return Err("Path escapes the opened repository.".into());
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
                Err(e) => return Err(e.to_string()),
            }
        }
        Ok(self.root.join(path))
    }

    fn disk_content(&self, path: &str) -> Result<ContentPart> {
        let disk_path = match self.safe_disk_path(path) {
            Ok(path) => path,
            Err(e) => return Ok(ContentPart::notice(e)),
        };
        let meta = match fs::metadata(&disk_path) {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(ContentPart::default()),
            Err(e) => return Err(format!("Cannot read file: {e}")),
        };
        if !meta.is_file() {
            return Ok(ContentPart::notice("Directory or submodule — no preview."));
        }
        if meta.len() > preview_limit(path) {
            return Ok(ContentPart::notice(size_notice(path)));
        }
        Ok(decode_content(
            fs::read(disk_path).map_err(|e| e.to_string())?,
            path,
        ))
    }

    fn blob_content(&self, revision: Option<&str>, path: &str) -> Result<ContentPart> {
        relative(path)?;
        let Some(rev) = revision else {
            return Ok(ContentPart::default());
        };
        let listing = text(git(&self.root, &["ls-tree", "-z", rev, "--", path])?)?;
        let Some(record) = listing
            .split('\0')
            .find(|r| r.split_once('\t').is_some_and(|(_, p)| p == path))
        else {
            return Ok(ContentPart::default());
        };
        let metadata: Vec<_> = record
            .split_once('\t')
            .unwrap()
            .0
            .split_whitespace()
            .collect();
        if metadata.len() != 3 {
            return Err("Invalid Git tree entry.".into());
        }
        if metadata[1] != "blob" || !matches!(metadata[0], "100644" | "100755") {
            return Ok(ContentPart::notice(
                "Symbolic link, directory, or submodule — no preview.",
            ));
        }
        let size = text(git(&self.root, &["cat-file", "-s", metadata[2]])?)?
            .trim()
            .parse::<u64>()
            .map_err(|e| e.to_string())?;
        if size > preview_limit(path) {
            return Ok(ContentPart::notice(size_notice(path)));
        }
        Ok(decode_content(
            git(&self.root, &["cat-file", "blob", metadata[2]])?,
            path,
        ))
    }

    pub fn content(
        &self,
        path: &str,
        old_path: Option<&str>,
        context: &Context,
    ) -> Result<FileContent> {
        relative(path)?;
        if self.single_file.is_some() {
            let new = self.disk_content(path)?;
            return Ok(FileContent {
                old: None,
                new: new.text,
                old_notice: None,
                new_notice: new.notice,
                old_image: None,
                new_image: new.image,
            });
        }
        validate_context(context)?;
        let old = if context.mode == Mode::Folder {
            ContentPart::default()
        } else {
            self.blob_content(context.base.as_deref(), old_path.unwrap_or(path))?
        };
        let new = if context.mode == Mode::Commit {
            self.blob_content(context.revision.as_deref(), path)?
        } else {
            self.disk_content(path)?
        };
        Ok(FileContent {
            old: old.text,
            new: new.text,
            old_notice: old.notice,
            new_notice: new.notice,
            old_image: old.image,
            new_image: new.image,
        })
    }

    pub fn save(&self, document: &Document) -> Result<Vec<String>> {
        if document.root != self.root_string() {
            return Err("Repository changed; refusing to save comments for another folder.".into());
        }
        validate_document(document)?;
        let mut json = serde_json::to_vec_pretty(document).map_err(|e| e.to_string())?;
        json.push(b'\n');
        if json.len() as u64 > MAX_COMMENTS {
            return Err("Comments exceed the 20 MiB limit.".into());
        }
        let markdown = render_markdown(document);
        let dir = self.temp_dir_path();
        for (name, bytes) in [
            (JSON_FILE, json.as_slice()),
            (MARKDOWN_FILE, markdown.as_bytes()),
        ] {
            let mut temp = tempfile::Builder::new()
                .prefix(".agentic-review-export-")
                .tempfile_in(dir)
                .map_err(|e| format!("Cannot create temporary comments file: {e}"))?;
            temp.write_all(bytes)
                .and_then(|_| temp.as_file().sync_all())
                .map_err(|e| e.to_string())?;
            temp.persist(dir.join(name))
                .map_err(|e| format!("Cannot save {name}: {e}"))?;
        }
        let display_dir = PathBuf::from(self.temp_dir_string());
        Ok(vec![
            display_dir.join(JSON_FILE).display().to_string(),
            display_dir.join(MARKDOWN_FILE).display().to_string(),
        ])
    }
}

fn image_mime(path: &str) -> Option<&'static str> {
    match path.rsplit('.').next()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

fn preview_limit(path: &str) -> u64 {
    if image_mime(path).is_some() {
        MAX_IMAGE
    } else {
        MAX_FILE
    }
}

fn size_notice(path: &str) -> &'static str {
    if image_mime(path).is_some() {
        "Image exceeds the 20 MiB preview limit."
    } else {
        "File exceeds the 5 MiB preview limit."
    }
}

fn decode_content(bytes: Vec<u8>, path: &str) -> ContentPart {
    if bytes.len() as u64 > preview_limit(path) {
        return ContentPart::notice(size_notice(path));
    }
    if let Some(mime) = image_mime(path) {
        // Never expose arbitrary bytes as an active document or trust just the extension.
        let valid = match mime {
            "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
            "image/jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
            "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
            _ => false,
        };
        return if valid {
            ContentPart {
                image: Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes))),
                ..ContentPart::default()
            }
        } else {
            ContentPart::notice("Invalid image header: expected PNG, JPEG, or WebP data matching the file extension.")
        };
    }
    if bytes.contains(&0) {
        return ContentPart::notice("Binary file — no text preview.");
    }
    match String::from_utf8(bytes) {
        Ok(value) => ContentPart {
            text: Some(value),
            ..ContentPart::default()
        },
        Err(_) => ContentPart::notice("Non-UTF-8 file — no text preview."),
    }
}

fn parse_working_status(raw: &str) -> Result<Vec<FileEntry>> {
    let mut fields = raw.split('\0').filter(|field| !field.is_empty());
    let mut entries = vec![];
    while let Some(record) = fields.next() {
        let flags = record.get(..2).ok_or("Invalid Git status entry.")?;
        let path = record.get(3..).ok_or("Invalid Git status path.")?;
        let old_path = if flags.contains(['R', 'C']) {
            Some(
                fields
                    .next()
                    .ok_or("Invalid Git status rename.")?
                    .to_owned(),
            )
        } else {
            None
        };
        let directory = flags == "??" && path.ends_with('/');
        entries.push(FileEntry {
            path: path.trim_end_matches('/').to_owned(),
            old_path,
            status: if flags == "??" {
                "?".into()
            } else {
                flags
                    .chars()
                    .find(|ch| *ch != ' ')
                    .ok_or("Invalid Git status flags.")?
                    .to_string()
            },
            directory,
            ignored: false,
        });
    }
    Ok(entries)
}

fn parse_status(raw: &str) -> Result<Vec<FileEntry>> {
    let mut fields = raw.split('\0').filter(|p| !p.is_empty());
    let mut entries = vec![];
    while let Some(status) = fields.next() {
        let path = fields.next().ok_or("Invalid Git change list.")?;
        let rename = status.starts_with(['R', 'C']);
        let (path, old_path) = if rename {
            (
                fields.next().ok_or("Invalid Git rename entry.")?,
                Some(path.to_owned()),
            )
        } else {
            (path, None)
        };
        entries.push(FileEntry {
            path: path.to_owned(),
            old_path,
            status: status.chars().take(1).collect(),
            directory: false,
            ignored: false,
        });
    }
    Ok(entries)
}

fn validate_document(doc: &Document) -> Result<()> {
    if doc.schema_version != 1 {
        return Err("Unsupported comment schema version.".into());
    }
    if doc.comments.len() > 10000 {
        return Err("Too many comments (maximum 10,000).".into());
    }
    let mut ids = std::collections::HashSet::new();
    for c in &doc.comments {
        relative(&c.path)?;
        if let Some(path) = &c.old_path {
            relative(path)?;
        }
        validate_context(&c.context)?;
        if c.id.is_empty()
            || !ids.insert(&c.id)
            || c.text.trim().is_empty()
            || c.text.len() > 100000
            || c.quote
                .as_ref()
                .is_some_and(|quote| quote.trim().is_empty() || quote.len() > 100000)
            || !matches!(c.status.as_str(), "open" | "resolved")
            || !matches!(c.side.as_str(), "old" | "new")
            || c.line == Some(0)
            || c.end_line
                .is_some_and(|n| c.line.is_none_or(|start| n < start))
        {
            return Err("Invalid comment: check ID, text, status, side, and line range.".into());
        }
    }
    Ok(())
}

fn floor_char_boundary(s: &str, mut index: usize) -> usize {
    if index >= s.len() {
        return s.len();
    }
    while index > 0 && !s.is_char_boundary(index) {
        index -= 1;
    }
    index
}

fn ceil_char_boundary(s: &str, mut index: usize) -> usize {
    if index >= s.len() {
        return s.len();
    }
    while index < s.len() && !s.is_char_boundary(index) {
        index += 1;
    }
    index
}

fn match_snippet(line: &str, match_start: usize, match_end: usize) -> String {
    let trimmed = line.trim();
    const MAX_LEN: usize = 160;
    if trimmed.len() <= MAX_LEN {
        return trimmed.to_owned();
    }
    let lead = line.len() - line.trim_start().len();
    let rel_start = match_start.saturating_sub(lead).min(trimmed.len());
    let rel_end = match_end.saturating_sub(lead).min(trimmed.len());
    let context_before = 48;
    let start = floor_char_boundary(trimmed, rel_start.saturating_sub(context_before));
    let target_end = (start + MAX_LEN).max(rel_end).min(trimmed.len());
    let end = ceil_char_boundary(trimmed, target_end);
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.push_str(&trimmed[start..end]);
    if end < trimmed.len() {
        out.push('…');
    }
    out
}

fn md_escape(value: &str) -> String {
    let mut result = String::new();
    for ch in value.chars() {
        match ch {
            '&' => result.push_str("&amp;"),
            '<' => result.push_str("&lt;"),
            '>' => result.push_str("&gt;"),
            '\r' | '\n' => result.push(' '),
            '\\' | '`' | '*' | '_' | '[' | ']' | '#' | '|' => {
                result.push('\\');
                result.push(ch);
            }
            _ => result.push(ch),
        }
    }
    result
}

pub fn render_markdown(doc: &Document) -> String {
    let mut result = format!("# Review comments\n\nRepository: {}\n\nUpdated: {}\n\n{} comment(s). Line numbers refer to the recorded review snapshot, not necessarily the current working tree.\n", md_escape(&doc.root), md_escape(&doc.updated_at), doc.comments.len());
    for c in &doc.comments {
        let mode = match c.context.mode {
            Mode::Diff => "Git diff",
            Mode::Commit => "Git commit",
            Mode::Folder => "Full folder",
        };
        let anchor = c
            .line
            .map(|n| {
                c.end_line
                    .filter(|end| *end != n)
                    .map(|end| format!("L{n}–L{end}"))
                    .unwrap_or(format!("L{n}"))
            })
            .unwrap_or(
                if c.quote.is_some() {
                    "HTML selection"
                } else {
                    "File"
                }
                .into(),
            );
        result.push_str(&format!("\n## {} — {} ({})\n\n- Status: {}\n- Review: {}\n- Anchor: {} ({})\n- Revision: {}\n- Base: {}\n- ID: {}\n- Created: {}\n- Updated: {}\n\n", md_escape(&c.path), anchor, c.side, c.status, mode, anchor, c.side, c.context.revision.as_deref().unwrap_or("working tree"), c.context.base.as_deref().unwrap_or("empty tree"), md_escape(&c.id), md_escape(&c.created_at), md_escape(&c.updated_at)));
        if let Some(old_path) = &c.old_path {
            result.push_str(&format!("Previous path: {}\n\n", md_escape(old_path)));
        }
        if let Some(quote) = &c.quote {
            result.push_str("Selected HTML text:\n\n");
            result.push_str(&literal_text(quote));
            result.push('\n');
        }
        result.push_str(&literal_text(&c.text));
    }
    result
}

// Literal fenced text preserves arbitrary Markdown/HTML and even nested fences.
fn literal_text(text: &str) -> String {
    let fence = "`".repeat(
        text.split(|ch| ch != '`')
            .map(str::len)
            .max()
            .unwrap_or(0)
            .max(2)
            + 1,
    );
    format!("{fence}text\n{text}\n{fence}\n")
}
