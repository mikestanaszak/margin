use crate::assets::{
    asset_directory_for_note, cleanup_unreferenced_note_assets, copy_note_assets,
    move_note_and_assets, move_note_assets, rewrite_note_asset_references,
};
use crate::history::{self, history_root};
use crate::model::{
    FolderRenamePath, FolderRenameResult, IndexWarningKind, NoteDocument, SaveNoteResult,
};
use crate::paths::{
    canonical_library_root, existing_library_path, is_markdown_path, library_folder,
    path_for_title, relative_folder_path, relative_note_id, safe_file_stem, trash_folder,
    unique_directory_path, unique_path, INTERNAL_FOLDER,
};
use chrono::Local;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;
use walkdir::WalkDir;

enum SaveNoteFailure {
    Conflict(Box<NoteDocument>),
    Error(String),
}

static TEMPORARY_FILE_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Default, Serialize, Deserialize)]
struct FrontMatter {
    title: Option<String>,
    tags: Option<Vec<String>>,
    created: Option<String>,
    updated: Option<String>,
}

fn modified_since_epoch(path: &Path) -> Duration {
    fs::metadata(path)
        .and_then(|meta| meta.modified())
        .unwrap_or(UNIX_EPOCH)
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
}

fn modified_seconds(path: &Path) -> u64 {
    modified_since_epoch(path).as_secs()
}

/// Identifies note contents, not file metadata: sync clients such as iCloud
/// and Dropbox touch modification times or rewrite identical bytes, which must
/// not look like an outside edit.
fn file_revision(contents: &str) -> String {
    let digest: String = Sha256::digest(contents.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("{}:{digest}", contents.len())
}

pub(crate) fn now_rfc3339() -> String {
    Local::now().to_rfc3339()
}

fn normalize_tags(tags: Vec<String>) -> Vec<String> {
    let mut result = Vec::new();
    for tag in tags {
        let cleaned = tag.trim();
        if !cleaned.is_empty()
            && cleaned.chars().count() <= 64
            && !result
                .iter()
                .any(|item: &String| item.eq_ignore_ascii_case(cleaned))
        {
            result.push(cleaned.to_string());
        }
    }
    result
}

fn front_matter_body(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n");
    if let Some(rest) = normalized.strip_prefix("---\n") {
        if let Some((_, body)) = rest.split_once("\n---\n") {
            return body.strip_prefix('\n').unwrap_or(body).to_string();
        }
    }
    normalized
}

fn split_front_matter_result(raw: &str) -> Result<(FrontMatter, String), serde_yaml::Error> {
    let normalized = raw.replace("\r\n", "\n");
    if let Some(rest) = normalized.strip_prefix("---\n") {
        if let Some((yaml, _)) = rest.split_once("\n---\n") {
            // The blank line after front matter is a file-format separator, not
            // part of the note body. Consuming it prevents autosave from
            // accumulating one more leading blank line on every write.
            return Ok((serde_yaml::from_str(yaml)?, front_matter_body(raw)));
        }
    }
    Ok((FrontMatter::default(), normalized))
}

/// The Markdown body of a note file, without its front matter.
pub(crate) fn note_body(raw: &str) -> String {
    split_front_matter(raw).1
}

fn split_front_matter(raw: &str) -> (FrontMatter, String) {
    split_front_matter_result(raw)
        .unwrap_or_else(|_| (FrontMatter::default(), front_matter_body(raw)))
}

/// Returns the opening fence's marker byte, run length, and remaining text.
fn fence_marker(line: &str) -> Option<(u8, usize, &str)> {
    let line = line.trim_end_matches(['\r', '\n']);
    let indentation = line
        .as_bytes()
        .iter()
        .take_while(|byte| **byte == b' ')
        .count();
    if indentation > 3 {
        return None;
    }
    let content = &line[indentation..];
    let marker = *content.as_bytes().first()?;
    if !matches!(marker, b'`' | b'~') {
        return None;
    }
    let run = content
        .as_bytes()
        .iter()
        .take_while(|byte| **byte == marker)
        .count();
    (run >= 3).then_some((marker, run, &content[run..]))
}

/// Tracks fenced code blocks line by line. `consume` returns true when the
/// line is a fence or inside fenced code, so it is literal text.
#[derive(Default)]
struct FenceTracker {
    open: Option<(u8, usize)>,
}

impl FenceTracker {
    fn consume(&mut self, line: &str) -> bool {
        let marker = fence_marker(line);
        if let Some((open_marker, open_length)) = self.open {
            if let Some((marker, length, suffix)) = marker {
                if marker == open_marker
                    && length >= open_length
                    && suffix.trim_matches([' ', '\t']).is_empty()
                {
                    self.open = None;
                }
            }
            return true;
        }
        if let Some((marker, length, suffix)) = marker {
            if marker == b'~' || !suffix.contains('`') {
                self.open = Some((marker, length));
                return true;
            }
        }
        false
    }
}

/// The first `# ` line outside fenced code is the note title.
fn title_line_index<S: AsRef<str>>(lines: &[S]) -> Option<usize> {
    let mut fences = FenceTracker::default();
    lines.iter().position(|line| {
        let line = line.as_ref();
        !fences.consume(line) && line.starts_with("# ")
    })
}

fn title_from_body(body: &str, fallback: &str) -> String {
    let lines = body.lines().collect::<Vec<_>>();
    title_line_index(&lines)
        .and_then(|index| lines[index].strip_prefix("# "))
        .map(|title| title.trim().to_string())
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| fallback.to_string())
}

pub(crate) fn body_with_title(body: &str, title: &str) -> String {
    let mut lines = body.lines().map(str::to_string).collect::<Vec<_>>();
    if let Some(index) = title_line_index(&lines) {
        lines[index] = format!("# {}", title);
    } else {
        lines.insert(0, format!("# {}", title));
        lines.insert(1, String::new());
    }
    let mut result = lines.join("\n");
    if body.ends_with('\n') {
        result.push('\n');
    }
    result
}

pub(crate) fn note_excerpt(body: &str) -> String {
    let mut fences = FenceTracker::default();
    body.lines()
        .filter(|line| !fences.consume(line))
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(|line| line.trim_start_matches(['>', '-', '*', ' ']).trim())
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(180)
        .collect()
}

fn note_document_from_parts(
    path: &Path,
    raw: &str,
    front: FrontMatter,
    body: String,
) -> NoteDocument {
    let fallback = path
        .file_stem()
        .and_then(|v| v.to_str())
        .unwrap_or("Untitled");
    NoteDocument {
        id: None,
        path: path.to_string_lossy().to_string(),
        // The visible first heading is the canonical note title. Front matter
        // remains for compatibility, but must never mask what the note says.
        title: title_from_body(&body, fallback),
        tags: normalize_tags(front.tags.unwrap_or_default()),
        body,
        updated: modified_seconds(path),
        revision: file_revision(raw),
        created: front.created,
        updated_at: front.updated,
    }
}

pub(crate) fn read_note_file(path: &Path) -> Result<NoteDocument, String> {
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let (front, body) = split_front_matter(&raw);
    Ok(note_document_from_parts(path, &raw, front, body))
}

fn read_library_note_file(library: &Path, path: &Path) -> Result<NoteDocument, String> {
    let path = existing_library_path(library, path)?;
    let mut note = read_note_file(&path)?;
    note.id = Some(relative_note_id(library, &path)?);
    Ok(note)
}

pub(crate) fn read_library_note_file_for_index(
    library: &Path,
    path: &Path,
) -> Result<(NoteDocument, Option<IndexWarningKind>), IndexWarningKind> {
    let path =
        existing_library_path(library, path).map_err(|_| IndexWarningKind::UnreadableMarkdown)?;
    let raw = fs::read_to_string(&path).map_err(|_| IndexWarningKind::UnreadableMarkdown)?;
    let (front, body, warning) = match split_front_matter_result(&raw) {
        Ok((front, body)) => (front, body, None),
        Err(_) => {
            let (front, body) = split_front_matter(&raw);
            (front, body, Some(IndexWarningKind::InvalidMetadata))
        }
    };
    let mut note = note_document_from_parts(&path, &raw, front, body);
    note.id =
        Some(relative_note_id(library, &path).map_err(|_| IndexWarningKind::UnreadableMarkdown)?);
    Ok((note, warning))
}

pub(crate) fn managed_note(library: &Path, note: NoteDocument) -> Result<NoteDocument, String> {
    read_library_note_file(library, Path::new(&note.path))
}

#[tauri::command]
pub(crate) fn read_note(path: String) -> Result<NoteDocument, String> {
    read_note_file(Path::new(&path))
}

#[tauri::command]
pub(crate) fn create_note(
    library_path: String,
    folder: Option<String>,
) -> Result<NoteDocument, String> {
    let library = canonical_library_root(library_path)?;
    let folder = library_folder(&library, folder)?;
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let path = unique_path(&folder, "Untitled");
    let now = now_rfc3339();
    let content = format!(
        "---\ntitle: Untitled\ncreated: {}\nupdated: {}\n---\n\n# Untitled\n\n",
        now, now
    );
    fs::write(&path, content).map_err(|e| e.to_string())?;
    read_library_note_file(&library, &path)
}

#[tauri::command]
pub(crate) fn create_folder(library_path: String, folder: String) -> Result<String, String> {
    let library = canonical_library_root(library_path)?;
    let destination = library_folder(&library, Some(folder))?;
    fs::create_dir_all(&destination).map_err(|e| e.to_string())?;
    relative_folder_path(&library, &destination)
}

#[tauri::command]
pub(crate) fn rename_folder(
    folder: String,
    name: String,
    library_path: String,
) -> Result<FolderRenameResult, String> {
    let library = canonical_library_root(library_path)?;
    let source = existing_library_path(&library, library_folder(&library, Some(folder))?)?;
    if relative_folder_path(&library, &source)?.is_empty() {
        return Err("Choose a folder inside the selected library".into());
    }
    if source.starts_with(library.join(INTERNAL_FOLDER)) {
        return Err("Margin's internal storage cannot be renamed".into());
    }
    if !source.is_dir() {
        return Err("Folder no longer exists".into());
    }

    let name = name.trim();
    let path = Path::new(name);
    if name.is_empty()
        || path.is_absolute()
        || !matches!(
            (path.components().next(), path.components().nth(1)),
            (Some(std::path::Component::Normal(_)), None)
        )
        || safe_file_stem(name) != name
    {
        return Err("Folder name must be a single valid folder name".into());
    }

    let parent = source.parent().ok_or("Folder has no parent")?;
    let destination = parent.join(name);
    if destination != source && destination.exists() {
        return Err("A folder with that name already exists".into());
    }

    let paths = WalkDir::new(&source)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|entry| {
            entry.file_type().is_file()
                && entry
                    .path()
                    .extension()
                    .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
        })
        .filter_map(|entry| {
            entry
                .path()
                .strip_prefix(&source)
                .ok()
                .map(|relative| FolderRenamePath {
                    from: entry.path().to_string_lossy().to_string(),
                    to: destination.join(relative).to_string_lossy().to_string(),
                })
        })
        .collect();

    if destination != source {
        fs::rename(&source, &destination).map_err(|error| error.to_string())?;
    }
    Ok(FolderRenameResult {
        folder: relative_folder_path(&library, &destination)?,
        paths,
    })
}

#[tauri::command]
pub(crate) fn restore_note_from_trash(
    path: String,
    library_path: String,
) -> Result<NoteDocument, String> {
    let library = canonical_library_root(library_path)?;
    let source = existing_library_path(&library, path)?;
    let trash = fs::canonicalize(trash_folder(&library))
        .map_err(|_| "Note is not in this library's trash")?;
    if !source.starts_with(&trash) {
        return Err("Note is not in this library's trash".into());
    }
    let relative = source
        .strip_prefix(&trash)
        .map_err(|_| "Note is not in this library's trash")?;
    let destination = available_note_path(library.join(relative))?;
    move_note_and_assets(&library, &source, &destination)?;
    read_library_note_file(&library, &destination)
}

#[tauri::command]
pub(crate) fn delete_note_permanently(path: String, library_path: String) -> Result<(), String> {
    let library = canonical_library_root(library_path)?;
    let source = existing_library_path(&library, path)?;
    let trash = fs::canonicalize(trash_folder(&library))
        .map_err(|_| "Only notes in this library's trash can be permanently deleted")?;
    if !source.starts_with(&trash) {
        return Err("Only notes in this library's trash can be permanently deleted".into());
    }
    if !is_markdown_path(&source) {
        return Err("Only Markdown notes can be permanently deleted".into());
    }
    let assets = asset_directory_for_note(&source)?;
    fs::remove_file(&source).map_err(|e| e.to_string())?;
    if assets.exists() {
        fs::remove_dir_all(assets).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Permanently deletes everything in the library's trash. Symlinks are removed
/// as links and never followed.
#[tauri::command]
pub(crate) fn empty_trash(library_path: String) -> Result<(), String> {
    let library = canonical_library_root(library_path)?;
    let trash = trash_folder(&library);
    let entries = match fs::read_dir(&trash) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.to_string()),
    };
    for entry in entries {
        let path = entry.map_err(|e| e.to_string())?.path();
        let is_dir = fs::symlink_metadata(&path)
            .map_err(|e| e.to_string())?
            .is_dir();
        if is_dir {
            fs::remove_dir_all(&path)
        } else {
            fs::remove_file(&path)
        }
        .map_err(|error| format!("Could not empty the trash: {error}"))?;
    }
    Ok(())
}

fn unique_temporary_path(path: &Path) -> PathBuf {
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("note.md");
    let sequence = TEMPORARY_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    path.with_file_name(format!(
        ".{}.margin-{}-{}-{}.tmp",
        file_name,
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos(),
        sequence
    ))
}

#[derive(Debug)]
struct LinkRewrite {
    path: PathBuf,
    original: Vec<u8>,
    content: String,
}

#[derive(Debug)]
struct StagedFileUpdate {
    target: PathBuf,
    replacement: PathBuf,
    backup: PathBuf,
    original: Vec<u8>,
    committed: Vec<u8>,
    applied: bool,
    retain_backup: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum StagedUpdatePhase {
    AfterTargetMoved,
    AfterApply,
    BeforeRollbackRestore,
}

/// Returns the byte offset immediately after YAML front matter, so link repair
/// never alters a note's metadata values.
fn markdown_body_offset(content: &str) -> usize {
    let mut offset = 0;
    let mut first_line = true;
    while offset < content.len() {
        let remaining = &content[offset..];
        let Some(line_end) = remaining.find('\n') else {
            return 0;
        };
        let end = offset + line_end;
        let line = content[offset..end].trim_end_matches('\r');
        if first_line {
            if line != "---" {
                return 0;
            }
            first_line = false;
        } else if line == "---" {
            return end + 1;
        }
        offset = end + 1;
    }
    0
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum LinkTarget {
    Wiki(String),
    Markdown(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ScannedLink {
    pub(crate) target: LinkTarget,
    pub(crate) target_start: usize,
    pub(crate) target_end: usize,
}

/// Scans Markdown body text once for links that are visible to readers.
/// Targets inside fenced or inline code are intentionally excluded.
pub(crate) fn scan_markdown_links(body: &str) -> Vec<ScannedLink> {
    fn is_inside_inline_code(line: &str, offset: usize) -> bool {
        let bytes = line.as_bytes();
        let mut cursor = 0;
        let mut delimiter = None;
        while cursor < offset {
            if bytes[cursor] != b'`' {
                cursor += 1;
                continue;
            }
            let start = cursor;
            while cursor < offset && bytes[cursor] == b'`' {
                cursor += 1;
            }
            let run = cursor - start;
            match delimiter {
                Some(open) if open == run => delimiter = None,
                None => delimiter = Some(run),
                _ => {}
            }
        }
        delimiter.is_some()
    }

    let mut links = Vec::new();
    let mut fences = FenceTracker::default();
    let mut line_start = 0;

    for line in body.split_inclusive('\n') {
        if fences.consume(line) {
            line_start += line.len();
            continue;
        }

        let mut cursor = 0;
        while let Some(start_offset) = line[cursor..].find("[[") {
            let start = cursor + start_offset;
            let after_start = &line[start + 2..];
            let Some(end_offset) = after_start.find("]]") else {
                break;
            };
            let end = start + 2 + end_offset;
            if !is_inside_inline_code(line, start) {
                let target = line[start + 2..end].split('|').next().unwrap_or("").trim();
                if !target.is_empty() {
                    links.push(ScannedLink {
                        target: LinkTarget::Wiki(target.to_string()),
                        target_start: line_start + start + 2,
                        target_end: line_start + end,
                    });
                }
            }
            cursor = end + 2;
        }

        cursor = 0;
        while let Some(marker_offset) = line[cursor..].find("](") {
            let marker = cursor + marker_offset;
            let target_start = marker + 2;
            let Some(close_offset) = line[target_start..].find(')') else {
                break;
            };
            let target_end = target_start + close_offset;
            let opening = line[cursor..marker]
                .rfind('[')
                .map(|offset| cursor + offset);
            if let Some(opening) = opening {
                let nested_opening = opening > 0 && line.as_bytes()[opening - 1] == b'[';
                let closed_label = line[opening + 1..marker].contains(']');
                let inline_code = is_inside_inline_code(line, opening);
                if !nested_opening && !closed_label && !inline_code {
                    let target = &line[target_start..target_end];
                    if !target.is_empty() {
                        links.push(ScannedLink {
                            target: LinkTarget::Markdown(target.to_string()),
                            target_start: line_start + target_start,
                            target_end: line_start + target_end,
                        });
                    }
                }
            }
            cursor = target_end + 1;
        }

        line_start += line.len();
    }

    links.sort_by_key(|link| link.target_start);
    links
}

fn normalize_relative_path(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        use std::path::Component;
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    normalized
}

fn has_safe_relative_markdown_syntax(target: &str) -> bool {
    fn has_uri_scheme(path: &str) -> bool {
        let Some(separator) = path.find(':') else {
            return false;
        };
        let scheme = &path[..separator];
        scheme
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphabetic)
            && scheme
                .as_bytes()
                .iter()
                .all(|value| value.is_ascii_alphanumeric() || matches!(value, b'+' | b'-' | b'.'))
    }

    let path = target.trim();
    !path.is_empty()
        && path == target
        && !path.contains(['#', '?'])
        && !path.starts_with(['/', '\\'])
        && !path.starts_with('<')
        && !path.contains("://")
        && !has_uri_scheme(path)
        && path.get(1..2) != Some(":")
}

fn decode_percent_encoded_path_once(target: &str) -> Option<String> {
    fn hex_value(value: u8) -> Option<u8> {
        match value {
            b'0'..=b'9' => Some(value - b'0'),
            b'a'..=b'f' => Some(value - b'a' + 10),
            b'A'..=b'F' => Some(value - b'A' + 10),
            _ => None,
        }
    }

    let bytes = target.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut cursor = 0;
    while cursor < bytes.len() {
        if bytes[cursor] == b'%'
            && cursor + 2 < bytes.len()
            && hex_value(bytes[cursor + 1]).is_some()
            && hex_value(bytes[cursor + 2]).is_some()
        {
            decoded.push(hex_value(bytes[cursor + 1])? * 16 + hex_value(bytes[cursor + 2])?);
            cursor += 3;
        } else {
            decoded.push(bytes[cursor]);
            cursor += 1;
        }
    }
    String::from_utf8(decoded).ok()
}

/// Resolves a portable relative Markdown target against a canonical note ID.
/// Percent escapes are decoded once, and a path that climbs above the library
/// root is rejected instead of being lexically folded back into the library.
pub(crate) fn resolve_relative_markdown_target(source_id: &str, target: &str) -> Option<String> {
    let target = link_destination(target);
    if !has_safe_relative_markdown_syntax(target) {
        return None;
    }
    let target = decode_percent_encoded_path_once(target)?;
    if !is_rewritable_relative_markdown_target(&target) {
        return None;
    }

    let source = Path::new(source_id);
    if !is_markdown_path(source) {
        return None;
    }
    let mut resolved = PathBuf::new();
    for component in source
        .parent()?
        .components()
        .chain(Path::new(&target).components())
    {
        match component {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                if !resolved.pop() {
                    return None;
                }
            }
            std::path::Component::Normal(value) => resolved.push(value),
            std::path::Component::RootDir | std::path::Component::Prefix(_) => return None,
        }
    }
    is_markdown_path(&resolved).then(|| resolved.to_string_lossy().replace('\\', "/"))
}

pub(crate) fn note_ids_match(left: &str, right: &str) -> bool {
    let left = left.replace('\\', "/");
    let right = right.replace('\\', "/");
    if cfg!(any(target_os = "windows", target_os = "macos")) {
        use unicode_normalization::UnicodeNormalization;
        let left = left.nfc().flat_map(char::to_lowercase).collect::<String>();
        let right = right.nfc().flat_map(char::to_lowercase).collect::<String>();
        left == right
    } else {
        left == right
    }
}

fn relative_markdown_path(from_file: &Path, target: &Path) -> Option<String> {
    let from = from_file.parent()?;
    let from_parts: Vec<_> = from
        .components()
        .filter_map(|component| match component {
            std::path::Component::Normal(value) => Some(value),
            _ => None,
        })
        .collect();
    let target_parts: Vec<_> = target
        .components()
        .filter_map(|component| match component {
            std::path::Component::Normal(value) => Some(value),
            _ => None,
        })
        .collect();
    let shared = from_parts
        .iter()
        .zip(&target_parts)
        .take_while(|(left, right)| left == right)
        .count();
    let mut parts = Vec::new();
    parts.extend(std::iter::repeat_n(
        "..".to_string(),
        from_parts.len() - shared,
    ));
    parts.extend(
        target_parts[shared..]
            .iter()
            .map(|part| part.to_string_lossy().to_string()),
    );
    (!parts.is_empty()).then(|| parts.join("/"))
}

fn is_rewritable_relative_markdown_target(target: &str) -> bool {
    has_safe_relative_markdown_syntax(target) && is_markdown_path(Path::new(target))
}

/// A link destination without the `<...>` that lets it contain spaces.
fn link_destination(target: &str) -> &str {
    target
        .strip_prefix('<')
        .and_then(|inner| inner.strip_suffix('>'))
        .unwrap_or(target)
}

/// Escapes the characters that would end a link destination or change its
/// meaning, so a filename with spaces or parentheses stays a working link.
fn encode_link_destination(path: &str) -> String {
    let mut encoded = String::with_capacity(path.len());
    for character in path.chars() {
        if character.is_ascii_control()
            || matches!(character, ' ' | '(' | ')' | '<' | '>' | '%' | '#' | '?')
        {
            encoded.push_str(&format!("%{:02X}", character as u32));
        } else {
            encoded.push(character);
        }
    }
    encoded
}

fn rewrite_markdown_links(body: &str, source: &Path, old_path: &Path, new_path: &Path) -> String {
    let source_parent = match source.parent() {
        Some(parent) => parent,
        None => return body.to_string(),
    };
    let old_path = normalize_relative_path(old_path);
    let mut output = String::with_capacity(body.len());
    let mut cursor = 0;

    for link in scan_markdown_links(body) {
        let LinkTarget::Markdown(target) = link.target else {
            continue;
        };
        let destination = link_destination(&target);
        if !has_safe_relative_markdown_syntax(destination) {
            continue;
        }
        let Some(decoded) = decode_percent_encoded_path_once(destination) else {
            continue;
        };
        let resolved = normalize_relative_path(&source_parent.join(&decoded));
        if is_markdown_path(Path::new(&decoded)) && resolved == old_path {
            if let Some(replacement) = relative_markdown_path(source, new_path) {
                output.push_str(&body[cursor..link.target_start]);
                output.push_str(&encode_link_destination(&replacement));
                cursor = link.target_end;
            }
        }
    }
    output.push_str(&body[cursor..]);
    output
}

/// A title change that `[[wiki links]]` should follow. Wiki links resolve by
/// title, case-insensitively, so they are only rewritten when the old title
/// named exactly one note.
pub(crate) struct TitleRename<'a> {
    pub(crate) old: &'a str,
    pub(crate) new: &'a str,
}

fn titles_match(left: &str, right: &str) -> bool {
    left.to_lowercase() == right.to_lowercase()
}

/// Rewrites `[[Old]]` and `[[Old|label]]` to the new title, keeping labels,
/// spacing, and links inside code untouched.
fn rewrite_wiki_links(body: &str, rename: &TitleRename) -> String {
    let mut output = String::with_capacity(body.len());
    let mut cursor = 0;
    for link in scan_markdown_links(body) {
        let LinkTarget::Wiki(target) = link.target else {
            continue;
        };
        if !titles_match(&target, rename.old) {
            continue;
        }
        let inner = &body[link.target_start..link.target_end];
        let name = inner.split('|').next().unwrap_or("");
        let start = link.target_start + (name.len() - name.trim_start().len());
        output.push_str(&body[cursor..start]);
        output.push_str(rename.new);
        cursor = start + name.trim().len();
    }
    output.push_str(&body[cursor..]);
    output
}

fn plan_link_rewrites(
    library: &Path,
    old_path: &Path,
    new_path: &Path,
    title_rename: Option<&TitleRename>,
) -> Result<Vec<LinkRewrite>, String> {
    let mut notes = Vec::new();
    for entry in WalkDir::new(library)
        .min_depth(1)
        .into_iter()
        .filter_entry(|entry| entry.file_name() != INTERNAL_FOLDER)
    {
        let entry = entry.map_err(|error| error.to_string())?;
        if !entry.file_type().is_file() || !is_markdown_path(entry.path()) {
            continue;
        }
        let content = fs::read_to_string(entry.path()).map_err(|error| error.to_string())?;
        notes.push((entry.path().to_path_buf(), content));
    }

    let title_rename = title_rename.filter(|rename| {
        !titles_match(rename.old, rename.new)
            && notes
                .iter()
                .filter(|(path, content)| {
                    let fallback = path.file_stem().and_then(|v| v.to_str()).unwrap_or("");
                    let body = &content[markdown_body_offset(content)..];
                    titles_match(&title_from_body(body, fallback), rename.old)
                })
                .count()
                == 1
    });

    let mut rewrites = Vec::new();
    for (path, content) in notes {
        let body_offset = markdown_body_offset(&content);
        let mut rewritten_body =
            rewrite_markdown_links(&content[body_offset..], &path, old_path, new_path);
        if let Some(rename) = title_rename {
            rewritten_body = rewrite_wiki_links(&rewritten_body, rename);
        }
        if rewritten_body != content[body_offset..] {
            rewrites.push(LinkRewrite {
                original: content.as_bytes().to_vec(),
                content: format!("{}{}", &content[..body_offset], rewritten_body),
                path,
            });
        }
    }
    Ok(rewrites)
}

/// Removes a completed transaction's temporary files after every replacement
/// has either committed or been successfully restored.
fn discard_staged_file_updates(updates: &[StagedFileUpdate]) {
    for update in updates {
        let _ = fs::remove_file(&update.replacement);
        let _ = fs::remove_file(&update.backup);
    }
}

/// A failed restore must retain its backup: it is the user's only recoverable
/// copy of the original note. The caller receives that path in the error.
fn cleanup_after_rollback(updates: &[StagedFileUpdate]) {
    for update in updates {
        let _ = fs::remove_file(&update.replacement);
        if !update.applied && !update.retain_backup {
            let _ = fs::remove_file(&update.backup);
        }
    }
}

fn stage_file_updates(rewrites: Vec<LinkRewrite>) -> Result<Vec<StagedFileUpdate>, String> {
    let mut updates = Vec::with_capacity(rewrites.len());
    for rewrite in rewrites {
        let current = match fs::read(&rewrite.path) {
            Ok(content) => content,
            Err(error) => {
                discard_staged_file_updates(&updates);
                return Err(error.to_string());
            }
        };
        if current != rewrite.original {
            discard_staged_file_updates(&updates);
            return Err(format!(
                "{} changed outside Margin before link repair could be staged",
                rewrite.path.display()
            ));
        }
        let backup = unique_temporary_path(&rewrite.path);
        let replacement = unique_temporary_path(&rewrite.path);
        let committed = rewrite.content.into_bytes();
        if let Err(error) =
            fs::write(&backup, &rewrite.original).and_then(|_| fs::write(&replacement, &committed))
        {
            let _ = fs::remove_file(&backup);
            let _ = fs::remove_file(&replacement);
            discard_staged_file_updates(&updates);
            return Err(error.to_string());
        }
        updates.push(StagedFileUpdate {
            target: rewrite.path,
            replacement,
            backup,
            original: rewrite.original,
            committed,
            applied: false,
            retain_backup: false,
        });
    }
    Ok(updates)
}

fn rollback_staged_file_updates(
    updates: &mut [StagedFileUpdate],
    fail_restore_for_index: Option<usize>,
) -> Result<(), String> {
    let mut no_hook = |_, _, _: &mut [StagedFileUpdate]| Ok(());
    rollback_staged_file_updates_with_hook(updates, fail_restore_for_index, &mut no_hook)
}

fn rollback_staged_file_updates_with_hook<F>(
    updates: &mut [StagedFileUpdate],
    fail_restore_for_index: Option<usize>,
    hook: &mut F,
) -> Result<(), String>
where
    F: FnMut(StagedUpdatePhase, usize, &mut [StagedFileUpdate]) -> Result<(), String>,
{
    let mut errors = Vec::new();
    for index in (0..updates.len()).rev() {
        if !updates[index].applied {
            continue;
        }
        if fail_restore_for_index == Some(index) {
            updates[index].retain_backup = true;
            errors.push(format!(
                "Could not restore {}; recovery copy retained at {}",
                updates[index].target.display(),
                updates[index].backup.display()
            ));
            continue;
        }

        let current_recovery = unique_temporary_path(&updates[index].target);
        let moved_current = match fs::rename(&updates[index].target, &current_recovery) {
            Ok(()) => true,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
            Err(error) => {
                updates[index].retain_backup = true;
                errors.push(format!(
                    "Could not move {} aside for safe restoration: {}; original recovery copy retained at {}",
                    updates[index].target.display(),
                    error,
                    updates[index].backup.display()
                ));
                continue;
            }
        };

        if let Err(error) = hook(StagedUpdatePhase::BeforeRollbackRestore, index, updates) {
            updates[index].retain_backup = true;
            errors.push(format!(
                "{}; original recovery copy retained at {}{}",
                error,
                updates[index].backup.display(),
                if moved_current {
                    format!(
                        "; current content retained at {}",
                        current_recovery.display()
                    )
                } else {
                    String::new()
                }
            ));
            continue;
        }

        let backup = updates[index].backup.clone();
        let target = updates[index].target.clone();
        if let Err(error) = transfer_file_no_clobber(&backup, &target, false) {
            updates[index].retain_backup = true;
            errors.push(format!(
                "Could not restore {} without overwriting another edit: {}; original recovery copy retained at {}{}",
                target.display(),
                error,
                backup.display(),
                if moved_current {
                    format!("; current content retained at {}", current_recovery.display())
                } else {
                    String::new()
                }
            ));
            continue;
        }

        updates[index].applied = false;
        if moved_current {
            match fs::read(&current_recovery) {
                Ok(content) if content == updates[index].committed => {
                    let _ = fs::remove_file(&current_recovery);
                }
                _ => errors.push(format!(
                    "{} changed outside Margin during rollback; external edit retained at {}",
                    target.display(),
                    current_recovery.display()
                )),
            }
        }
    }
    cleanup_after_rollback(updates);
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("; "))
    }
}

/// Replacements are all staged before the first file changes. If any commit
/// fails, every already-applied replacement is restored from its same-folder
/// backup before the error reaches the caller.
fn apply_staged_file_updates(
    updates: &mut [StagedFileUpdate],
    fail_before_index: Option<usize>,
    fail_restore_for_index: Option<usize>,
) -> Result<(), String> {
    apply_staged_file_updates_with_hook(
        updates,
        fail_before_index,
        fail_restore_for_index,
        |_, _, _| Ok(()),
    )
}

fn apply_staged_file_updates_with_hook<F>(
    updates: &mut [StagedFileUpdate],
    fail_before_index: Option<usize>,
    fail_restore_for_index: Option<usize>,
    mut hook: F,
) -> Result<(), String>
where
    F: FnMut(StagedUpdatePhase, usize, &mut [StagedFileUpdate]) -> Result<(), String>,
{
    for index in 0..updates.len() {
        if fail_before_index == Some(index) {
            let rollback =
                rollback_staged_file_updates_with_hook(updates, fail_restore_for_index, &mut hook);
            return Err(match rollback {
                Ok(()) => "A staged link repair could not be applied".into(),
                Err(rollback_error) => format!(
                    "A staged link repair could not be applied; rollback failed: {}",
                    rollback_error
                ),
            });
        }
        let displaced = unique_temporary_path(&updates[index].target);
        if let Err(error) = fs::rename(&updates[index].target, &displaced) {
            let rollback =
                rollback_staged_file_updates_with_hook(updates, fail_restore_for_index, &mut hook);
            return Err(match rollback {
                Ok(()) => error.to_string(),
                Err(rollback_error) => format!("{}; rollback failed: {}", error, rollback_error),
            });
        }
        let displaced_bytes = fs::read(&displaced);
        if !displaced_bytes
            .as_ref()
            .is_ok_and(|content| content.as_slice() == updates[index].original.as_slice())
        {
            let target = updates[index].target.clone();
            let restore = transfer_file_no_clobber(&displaced, &target, false);
            if restore.is_err() {
                updates[index].retain_backup = true;
            }
            let mut error = format!(
                "{} changed outside Margin before link repair could be applied",
                target.display()
            );
            if let Err(restore_error) = restore {
                error.push_str(&format!(
                    "; changed content retained at {} and original recovery copy retained at {}: {}",
                    displaced.display(),
                    updates[index].backup.display(),
                    restore_error
                ));
            }
            let rollback =
                rollback_staged_file_updates_with_hook(updates, fail_restore_for_index, &mut hook);
            return Err(match rollback {
                Ok(()) => error,
                Err(rollback_error) => format!("{}; rollback failed: {}", error, rollback_error),
            });
        }

        if let Err(error) = hook(StagedUpdatePhase::AfterTargetMoved, index, updates) {
            updates[index].retain_backup = true;
            let rollback =
                rollback_staged_file_updates_with_hook(updates, fail_restore_for_index, &mut hook);
            return Err(match rollback {
                Ok(()) => format!(
                    "{}; original content retained at {}",
                    error,
                    displaced.display()
                ),
                Err(rollback_error) => format!(
                    "{}; original content retained at {}; rollback failed: {}",
                    error,
                    displaced.display(),
                    rollback_error
                ),
            });
        }

        let replacement = updates[index].replacement.clone();
        let target = updates[index].target.clone();
        let result = transfer_file_no_clobber(&replacement, &target, false);
        if result.is_ok() {
            updates[index].applied = true;
            let _ = fs::remove_file(&displaced);
        } else {
            updates[index].retain_backup = true;
        };
        if let Err(error) = result {
            let rollback =
                rollback_staged_file_updates_with_hook(updates, fail_restore_for_index, &mut hook);
            let error = format!(
                "Could not install link repair for {} without overwriting another edit: {}; original content retained at {} and recovery copy retained at {}",
                target.display(),
                error,
                displaced.display(),
                updates[index].backup.display()
            );
            return Err(match rollback {
                Ok(()) => error,
                Err(rollback_error) => format!("{}; rollback failed: {}", error, rollback_error),
            });
        }
        if let Err(error) = hook(StagedUpdatePhase::AfterApply, index, updates) {
            let rollback =
                rollback_staged_file_updates_with_hook(updates, fail_restore_for_index, &mut hook);
            return Err(match rollback {
                Ok(()) => error,
                Err(rollback_error) => format!("{}; rollback failed: {}", error, rollback_error),
            });
        }
    }
    Ok(())
}

fn transfer_file_no_clobber(
    source: &Path,
    destination: &Path,
    force_portable_fallback: bool,
) -> Result<(), String> {
    if !force_portable_fallback && fs::hard_link(source, destination).is_ok() {
        return fs::remove_file(source).map_err(|error| error.to_string());
    }

    let mut input = fs::File::open(source).map_err(|error| error.to_string())?;
    let mut output = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
        .map_err(|error| error.to_string())?;
    let copied = std::io::copy(&mut input, &mut output)
        .and_then(|_| output.sync_all())
        .and_then(|_| fs::remove_file(source));
    if let Err(error) = copied {
        drop(output);
        let _ = fs::remove_file(destination);
        return Err(error.to_string());
    }
    Ok(())
}

fn rename_file_safely(source: &Path, destination: &Path) -> Result<(), String> {
    rename_file_safely_with_options(source, destination, false, || Ok(()))
}

#[cfg(test)]
fn rename_file_safely_with_hook<F>(
    source: &Path,
    destination: &Path,
    before_case_commit: F,
) -> Result<(), String>
where
    F: FnOnce() -> Result<(), String>,
{
    rename_file_safely_with_options(source, destination, false, before_case_commit)
}

#[cfg(test)]
fn rename_file_safely_with_forced_link_failure(
    source: &Path,
    destination: &Path,
) -> Result<(), String> {
    rename_file_safely_with_options(source, destination, true, || Ok(()))
}

fn rename_file_safely_with_options<F>(
    source: &Path,
    destination: &Path,
    force_portable_fallback: bool,
    before_case_commit: F,
) -> Result<(), String>
where
    F: FnOnce() -> Result<(), String>,
{
    if source == destination {
        return Ok(());
    }
    let case_only = source.parent() == destination.parent()
        && source
            .file_name()
            .zip(destination.file_name())
            .is_some_and(|(left, right)| left != right && left.eq_ignore_ascii_case(right));
    if !case_only {
        return fs::rename(source, destination).map_err(|error| error.to_string());
    }
    let intermediate = unique_temporary_path(source);
    fs::rename(source, &intermediate).map_err(|error| error.to_string())?;
    let restore_source = |cause: String| -> Result<(), String> {
        match transfer_file_no_clobber(&intermediate, source, force_portable_fallback) {
            Ok(()) => Err(cause),
            Err(error) => Err(format!(
                "{}; source could not be restored without overwriting another file: {}; recovery copy retained at {}",
                cause,
                error,
                intermediate.display()
            )),
        }
    };
    if let Err(error) = before_case_commit() {
        return restore_source(error);
    }
    if let Err(error) =
        transfer_file_no_clobber(&intermediate, destination, force_portable_fallback)
    {
        return restore_source(format!(
            "Could not rename without replacing an existing note: {}",
            error
        ));
    }
    Ok(())
}

fn save_note_checked(
    note: NoteDocument,
    library: Option<&Path>,
) -> Result<NoteDocument, SaveNoteFailure> {
    let path = PathBuf::from(&note.path);
    let mut previous_title = None;
    if path.exists() {
        let disk = read_note_file(&path).map_err(SaveNoteFailure::Error)?;
        if note.revision.is_empty() || note.revision != disk.revision {
            return Err(SaveNoteFailure::Conflict(Box::new(disk)));
        }
        previous_title = Some(disk.title);
    } else if !note.revision.is_empty() {
        return Err(SaveNoteFailure::Error(
            "The note no longer exists on disk".into(),
        ));
    }
    let created = note.created.or_else(|| Some(now_rfc3339()));
    // A note without a heading takes its title from its filename, as it does
    // when read, so saving it must not rename the file.
    let heading = title_from_body(&note.body, "");
    let title = if heading.is_empty() {
        path.file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or("Untitled")
            .to_string()
    } else {
        heading.clone()
    };
    let front = FrontMatter {
        title: Some(title.clone()),
        tags: {
            let tags = normalize_tags(note.tags);
            if tags.is_empty() {
                None
            } else {
                Some(tags)
            }
        },
        created,
        updated: Some(now_rfc3339()),
    };
    let destination = if heading.is_empty() {
        path.clone()
    } else {
        path_for_title(&path, &title).map_err(SaveNoteFailure::Error)?
    };
    let body = if destination != path {
        rewrite_note_asset_references(&note.body, &path, &destination)
    } else {
        note.body.clone()
    };
    let yaml =
        serde_yaml::to_string(&front).map_err(|error| SaveNoteFailure::Error(error.to_string()))?;
    let content = format!("---\n{}---\n\n{}", yaml, body);
    if destination == path {
        let temporary = unique_temporary_path(&path);
        fs::write(&temporary, content)
            .map_err(|error| SaveNoteFailure::Error(error.to_string()))?;
        fs::rename(&temporary, &path).map_err(|error| {
            let _ = fs::remove_file(&temporary);
            SaveNoteFailure::Error(error.to_string())
        })?;
    } else {
        let mut rewrites = match library {
            Some(library) if path.starts_with(library) && destination.starts_with(library) => {
                let title_rename = previous_title.as_deref().map(|old| TitleRename {
                    old,
                    new: title.as_str(),
                });
                plan_link_rewrites(library, &path, &destination, title_rename.as_ref())
                    .map_err(SaveNoteFailure::Error)?
            }
            _ => Vec::new(),
        };
        // Replace the old on-disk source plan with the new note body so self
        // links are repaired without discarding the edit being saved.
        rewrites.retain(|rewrite| rewrite.path != path);
        let source_body_offset = markdown_body_offset(&content);
        let rewritten_source_body =
            rewrite_markdown_links(&content[source_body_offset..], &path, &path, &destination);
        rewrites.push(LinkRewrite {
            path: path.clone(),
            original: fs::read(&path).map_err(|error| SaveNoteFailure::Error(error.to_string()))?,
            content: format!(
                "{}{}",
                &content[..source_body_offset],
                rewritten_source_body
            ),
        });

        let mut staged = stage_file_updates(rewrites).map_err(SaveNoteFailure::Error)?;
        if let Err(error) = apply_staged_file_updates(&mut staged, None, None) {
            return Err(SaveNoteFailure::Error(error));
        }
        let managed_library =
            library.filter(|root| path.starts_with(root) && destination.starts_with(root));
        let assets_moved = managed_library.is_some_and(|_| {
            asset_directory_for_note(&path).is_ok_and(|directory| directory.exists())
        });
        if assets_moved {
            if let Err(error) = move_note_assets(managed_library.unwrap(), &path, &destination) {
                let rollback = rollback_staged_file_updates(&mut staged, None);
                let message = match rollback {
                    Ok(()) => error,
                    Err(rollback_error) => {
                        format!("{}; rollback failed: {}", error, rollback_error)
                    }
                };
                return Err(SaveNoteFailure::Error(message));
            }
        }
        if let Err(error) = rename_file_safely(&path, &destination) {
            if assets_moved {
                let _ = move_note_assets(managed_library.unwrap(), &destination, &path);
            }
            let rollback = rollback_staged_file_updates(&mut staged, None);
            let message = match rollback {
                Ok(()) => error,
                Err(rollback_error) => format!("{}; rollback failed: {}", error, rollback_error),
            };
            return Err(SaveNoteFailure::Error(message));
        }
        discard_staged_file_updates(&staged);
    }
    let saved = read_note_file(&destination).map_err(SaveNoteFailure::Error)?;
    if let Some(library) = library {
        cleanup_unreferenced_note_assets(library, &destination, &saved.body)
            .map_err(SaveNoteFailure::Error)?;
    }
    Ok(saved)
}

pub(crate) fn save_note_document(note: NoteDocument) -> Result<NoteDocument, String> {
    match save_note_checked(note, None) {
        Ok(saved) => Ok(saved),
        Err(SaveNoteFailure::Conflict(_)) => {
            Err("The note changed on disk before it could be saved".into())
        }
        Err(SaveNoteFailure::Error(message)) => Err(message),
    }
}

#[tauri::command]
pub(crate) fn save_note(
    app: tauri::AppHandle,
    note: NoteDocument,
    library_path: String,
) -> SaveNoteResult {
    save_note_with_history(note, library_path, history_root(&app).ok().as_deref())
}

pub(crate) fn save_note_with_history(
    note: NoteDocument,
    library_path: String,
    history: Option<&Path>,
) -> SaveNoteResult {
    let result = (|| -> Result<NoteDocument, SaveNoteFailure> {
        let library = canonical_library_root(library_path).map_err(SaveNoteFailure::Error)?;
        let path = existing_library_path(&library, &note.path).map_err(SaveNoteFailure::Error)?;
        if !is_markdown_path(&path) {
            return Err(SaveNoteFailure::Error(
                "Only Markdown notes can be saved".into(),
            ));
        }
        let mut note = note;
        note.path = path.to_string_lossy().to_string();
        // History is a safety net: failing to keep a copy never blocks a save.
        if let (Some(root), Ok(previous)) = (history, fs::read_to_string(&path)) {
            let _ = history::snapshot(root, &path, &previous, false);
        }
        let saved = save_note_checked(note, Some(&library))?;
        if let Some(root) = history {
            history::move_history(root, &path, Path::new(&saved.path));
        }
        managed_note(&library, saved).map_err(SaveNoteFailure::Error)
    })();
    match result {
        Ok(note) => SaveNoteResult::Saved { note },
        Err(SaveNoteFailure::Conflict(disk)) => SaveNoteResult::Conflict { disk: *disk },
        Err(SaveNoteFailure::Error(message)) => SaveNoteResult::Error { message },
    }
}

#[cfg(test)]
fn rename_note(path: String, name: String, library_path: String) -> Result<NoteDocument, String> {
    let library = canonical_library_root(library_path)?;
    let path = existing_library_path(&library, path)?;
    if !is_markdown_path(&path) {
        return Err("Only Markdown notes can be renamed".into());
    }
    let mut note = read_library_note_file(&library, &path)?;
    note.body = body_with_title(&note.body, name.trim_end_matches(".md").trim());
    let saved = match save_note_checked(note, Some(&library)) {
        Ok(note) => note,
        Err(SaveNoteFailure::Conflict(_)) => {
            return Err("The note changed on disk before it could be saved".into())
        }
        Err(SaveNoteFailure::Error(message)) => return Err(message),
    };
    managed_note(&library, saved)
}

#[tauri::command]
pub(crate) fn duplicate_note(path: String, library_path: String) -> Result<NoteDocument, String> {
    let library = canonical_library_root(library_path)?;
    let source = existing_library_path(&library, path)?;
    if !is_markdown_path(&source) {
        return Err("Only Markdown notes can be duplicated".into());
    }
    let parent = source.parent().ok_or("Note has no parent folder")?;
    let original = read_library_note_file(&library, &source)?;
    let copy_title = format!("{} copy", original.title);
    let destination = unique_path(parent, &copy_title);
    fs::copy(&source, &destination).map_err(|e| e.to_string())?;
    if let Err(error) = copy_note_assets(&library, &source, &destination) {
        let _ = fs::remove_file(&destination);
        return Err(error);
    }
    let mut copy = read_library_note_file(&library, &destination)?;
    copy.body = rewrite_note_asset_references(
        &body_with_title(&copy.body, &copy_title),
        &source,
        &destination,
    );
    let saved = match save_note_checked(copy, Some(&library)) {
        Ok(note) => note,
        Err(error) => {
            let _ = fs::remove_file(&destination);
            if let Ok(assets) = asset_directory_for_note(&destination) {
                let _ = fs::remove_dir_all(assets);
            }
            return match error {
                SaveNoteFailure::Conflict(_) => {
                    Err("The note changed on disk before it could be saved".into())
                }
                SaveNoteFailure::Error(message) => Err(message),
            };
        }
    };
    managed_note(&library, saved)
}

/// Imports a standalone Markdown file as a new note without changing the
/// original. This is used when Margin is selected as the system Markdown
/// opener and the opened file is outside the active library.
#[tauri::command]
pub(crate) fn import_markdown_file(
    source_path: String,
    library_path: String,
    folder: Option<String>,
) -> Result<NoteDocument, String> {
    let source = fs::canonicalize(source_path).map_err(|_| "Choose an existing Markdown file")?;
    if !source.is_file() || !is_markdown_path(&source) {
        return Err("Choose an existing Markdown file".into());
    }
    let library = canonical_library_root(library_path)?;
    if source.starts_with(&library) {
        return read_library_note_file(&library, &source);
    }
    let destination_folder = library_folder(&library, folder)?;
    fs::create_dir_all(&destination_folder).map_err(|error| error.to_string())?;
    let source_note = read_note_file(&source)?;
    let destination = unique_path(&destination_folder, &source_note.title);
    fs::copy(&source, &destination).map_err(|error| error.to_string())?;
    read_library_note_file(&library, &destination)
}

#[tauri::command]
pub(crate) fn move_note_to_folder(
    path: String,
    folder: Option<String>,
    library_path: String,
) -> Result<NoteDocument, String> {
    let library = canonical_library_root(library_path)?;
    let source = existing_library_path(&library, path)?;
    if !source.is_file() || !is_markdown_path(&source) {
        return Err("Note is outside the selected library".into());
    }
    let destination_folder = library_folder(&library, folder)?;
    fs::create_dir_all(&destination_folder).map_err(|error| error.to_string())?;
    let stem = source
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("Untitled");
    let requested = destination_folder.join(format!("{}.md", safe_file_stem(stem)));
    let destination = if requested == source {
        requested
    } else if requested.exists() {
        unique_path(&destination_folder, stem)
    } else {
        requested
    };
    if destination != source {
        move_note_and_assets(&library, &source, &destination)?;
    }
    read_library_note_file(&library, &destination)
}

#[tauri::command]
pub(crate) fn reveal_note_in_file_manager(
    app: AppHandle,
    path: String,
    library_path: String,
) -> Result<(), String> {
    let library = canonical_library_root(library_path)?;
    let note = existing_library_path(&library, path)?;
    if !note.is_file() || !is_markdown_path(&note) {
        return Err("Note is outside the selected library".into());
    }
    app.opener()
        .reveal_item_in_dir(&note)
        .map_err(|error| format!("Could not reveal note: {error}"))
}

#[tauri::command]
pub(crate) fn move_note_to_trash(path: String, library_path: String) -> Result<(), String> {
    let library = canonical_library_root(library_path)?;
    let source = existing_library_path(&library, path)?;
    relative_note_id(&library, &source)?;
    let trash = trash_folder(&library);
    let relative = source
        .strip_prefix(&library)
        .map_err(|_| "Note is outside the selected library")?;
    let destination = available_note_path(trash.join(relative))?;
    move_note_and_assets(&library, &source, &destination)
}

/// Creates `requested`'s folder and returns `requested`, or a numbered
/// sibling when a note already exists there.
fn available_note_path(requested: PathBuf) -> Result<PathBuf, String> {
    let parent = requested.parent().ok_or("Note has no parent folder")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    if !requested.exists() {
        return Ok(requested);
    }
    let stem = requested
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("Untitled");
    Ok(unique_path(parent, stem))
}

#[tauri::command]
pub(crate) fn move_folder_to_trash(folder: String, library_path: String) -> Result<(), String> {
    if folder.trim().is_empty() {
        return Err("Choose a folder to delete".into());
    }
    let library = canonical_library_root(library_path)?;
    let source = existing_library_path(&library, library_folder(&library, Some(folder))?)?;
    if source.starts_with(library.join(INTERNAL_FOLDER)) {
        return Err("Margin's internal storage cannot be moved".into());
    }
    if !source.is_dir() {
        return Err("Folder no longer exists".into());
    }
    let relative = source
        .strip_prefix(&library)
        .map_err(|_| "Folder is outside the selected library")?;
    let requested = trash_folder(&library).join(relative);
    let parent = requested.parent().ok_or("Folder has no parent")?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let destination = unique_directory_path(&requested)?;
    fs::rename(source, destination).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::{
        apply_staged_file_updates, apply_staged_file_updates_with_hook, body_with_title,
        create_folder, create_note, delete_note_permanently, duplicate_note, empty_trash,
        import_markdown_file, move_folder_to_trash, move_note_to_folder, move_note_to_trash,
        normalize_tags, plan_link_rewrites, read_library_note_file, read_note_file,
        rename_file_safely, rename_file_safely_with_forced_link_failure,
        rename_file_safely_with_hook, rename_folder, rename_note, resolve_relative_markdown_target,
        restore_note_from_trash, save_note_document, save_note_with_history, scan_markdown_links,
        split_front_matter, stage_file_updates, title_from_body, LinkRewrite, LinkTarget,
        StagedUpdatePhase,
    };
    #[cfg(unix)]
    use crate::library::load_library;
    use crate::{
        model::SaveNoteResult,
        paths::{
            existing_library_path, library_folder, path_for_title, relative_note_id, safe_file_stem,
        },
        test_support::{copy_example_library, temporary_library},
    };
    use std::{
        fs,
        path::{Path, PathBuf},
    };

    #[test]
    fn markdown_link_scanner_requires_well_formed_links_and_skips_code() {
        let links = scan_markdown_links(
            "See [[Alpha]] and [Beta](../Work/Beta.md).\n\
             A malformed marker ](../Work/Malformed.md) is not a link.\n\
             `[[Inline wiki]]` and `[Inline](../Work/Inline.md)` are code.\n\
             ``[[Double wiki]] [Double](../Work/Double.md)`` is code.\n\
             ```md\n\
             [[Fenced wiki]]\n\
             [Fenced](../Work/Fenced.md)\n\
             ```\n",
        );

        assert_eq!(
            links
                .into_iter()
                .map(|link| link.target)
                .collect::<Vec<_>>(),
            [
                LinkTarget::Wiki("Alpha".into()),
                LinkTarget::Markdown("../Work/Beta.md".into())
            ]
        );

        assert!(scan_markdown_links(
            "```md\n[[First-line fenced]]\n[First-line](First-line.md)\n```\n"
        )
        .is_empty());
    }

    #[test]
    fn excerpts_skip_fenced_code() {
        assert_eq!(
            super::note_excerpt("# T\n\n```bash\nnpm install\n```\n~~~\nmore\n~~~\nProse here.\n"),
            "Prose here."
        );
    }

    #[test]
    fn titles_ignore_headings_inside_fenced_code() {
        let body = "```bash\n# install dependencies\n```\n\n# Real title\n";
        assert_eq!(title_from_body(body, "Fallback"), "Real title");
        assert_eq!(
            body_with_title(body, "Renamed"),
            "```bash\n# install dependencies\n```\n\n# Renamed\n"
        );

        let code_only = "~~~\n# not a title\n~~~\n";
        assert_eq!(title_from_body(code_only, "Fallback"), "Fallback");
        assert_eq!(
            body_with_title(code_only, "Named"),
            "# Named\n\n~~~\n# not a title\n~~~\n"
        );
    }

    #[test]
    fn markdown_link_scanner_matches_fence_marker_and_opener_length() {
        let links = scan_markdown_links(
            "````md\n\
             ```\n\
             [[Hidden short close]]\n\
             [Hidden short](Hidden-short.md)\n\
             ````\n\
             [[Visible after four]] [Visible four](Visible-four.md)\n\
             ```md\n\
             ~~~\n\
             [[Hidden tilde close]]\n\
             [Hidden tilde](Hidden-tilde.md)\n\
             ```\n\
             [[Visible after backtick]] [Visible backtick](Visible-backtick.md)\n\
             ~~~md\n\
             ```\n\
             [[Hidden backtick close]]\n\
             [Hidden backtick](Hidden-backtick.md)\n\
             ~~~\n\
             [[Visible after tilde]] [Visible tilde](Visible-tilde.md)\n",
        );

        assert_eq!(
            links
                .into_iter()
                .map(|link| link.target)
                .collect::<Vec<_>>(),
            [
                LinkTarget::Wiki("Visible after four".into()),
                LinkTarget::Markdown("Visible-four.md".into()),
                LinkTarget::Wiki("Visible after backtick".into()),
                LinkTarget::Markdown("Visible-backtick.md".into()),
                LinkTarget::Wiki("Visible after tilde".into()),
                LinkTarget::Markdown("Visible-tilde.md".into()),
            ]
        );
    }

    #[test]
    fn relative_markdown_resolver_rejects_non_local_targets() {
        for target in [
            "../Work/Alpha.md?view=preview",
            "\\\\server\\share\\Alpha.md",
            "C:\\Work\\Alpha.md",
            "custom+scheme:Alpha.md",
        ] {
            assert_eq!(
                resolve_relative_markdown_target("Reference/Links.md", target),
                None,
                "{target} must not resolve as a local note"
            );
        }
    }

    #[test]
    fn metadata_and_portable_filenames_handle_edge_cases() {
        assert_eq!(
            normalize_tags(vec![
                " Work ".into(),
                "work".into(),
                "".into(),
                "\u{00e9}".repeat(65),
                "Planning".into(),
            ]),
            ["Work", "Planning"]
        );
        assert_eq!(safe_file_stem("  plan: launch?  "), "plan- launch-");
        assert_eq!(safe_file_stem("CON"), "Note-CON");
        assert_eq!(safe_file_stem("con.txt"), "Note-con.txt");
        assert_eq!(safe_file_stem("e\u{301}"), "\u{00e9}");
        assert_eq!(safe_file_stem("A\u{0000}B"), "A-B");
        assert_eq!(safe_file_stem("..."), "Untitled");
        let long_name = safe_file_stem(&"\u{00e9}".repeat(200));
        assert!(long_name.len() <= 240);
        assert!(long_name.is_char_boundary(long_name.len()));
        assert_eq!(
            body_with_title("Intro only\n", "Named"),
            "# Named\n\nIntro only\n"
        );
        assert_eq!(body_with_title("# Old\n\nBody", "New"), "# New\n\nBody");

        let raw = "---\r\ntags: [one, two]\r\n---\r\n\r\n# Windows newlines\r\n";
        let (front, body) = split_front_matter(raw);
        assert_eq!(front.tags.unwrap(), ["one", "two"]);
        assert_eq!(body, "# Windows newlines\n");
    }

    #[test]
    fn parses_multiple_tags_and_excludes_separator_blank_line() {
        let raw = "---\ntags:\n  - ideas\n  - product\n---\n\n# A note\n\nBody";
        let (front, body) = split_front_matter(raw);
        assert_eq!(front.tags.unwrap(), vec!["ideas", "product"]);
        assert_eq!(body, "# A note\n\nBody");
    }

    #[test]
    fn preserves_one_intentional_leading_body_newline() {
        let raw = "---\ntitle: Example\n---\n\n\nBody";
        let (_, body) = split_front_matter(raw);
        assert_eq!(body, "\nBody");
    }

    #[test]
    fn note_workflows_keep_titles_and_filenames_together() {
        let library = temporary_library();
        fs::create_dir_all(&library).unwrap();
        let library_path = library.to_string_lossy().to_string();

        let result = (|| -> Result<(), String> {
            let legacy = library.join("legacy.md");
            fs::write(
                &legacy,
                "---\ntitle: Old metadata title\n---\n\n# Actual heading\n",
            )
            .map_err(|error| error.to_string())?;
            assert_eq!(read_note_file(&legacy)?.title, "Actual heading");
            fs::remove_file(&legacy).map_err(|error| error.to_string())?;

            let mut note = create_note(library_path.clone(), None)?;
            assert!(note.path.ends_with("Untitled.md"));

            note.title = "Ignored metadata title".into();
            note.tags = vec!["work".into(), "planning".into()];
            note.body = "# Project plan\n\n- [ ] Start here".into();
            let saved = save_note_document(note)?;
            assert_eq!(saved.title, "Project plan");
            assert!(saved.path.ends_with("Project plan.md"));
            assert!(PathBuf::from(&saved.path).exists());
            assert!(!library.join("Untitled.md").exists());

            let mut same_title = create_note(library_path.clone(), None)?;
            same_title.body = "# Project plan\n".into();
            let collision = save_note_document(same_title)?;
            assert!(collision.path.ends_with("Project plan-1.md"));

            let mut resaved = read_note_file(Path::new(&collision.path))?;
            resaved.body = "# Project plan\n\nSecond save\n".into();
            let resaved = save_note_document(resaved)?;
            assert!(resaved.path.ends_with("Project plan-1.md"));
            assert!(!library.join("Project plan-2.md").exists());

            let duplicate = duplicate_note(saved.path.clone(), library_path.clone())?;
            assert_eq!(duplicate.title, "Project plan copy");
            assert!(duplicate.path.ends_with("Project plan copy.md"));

            let renamed = rename_note(
                duplicate.path,
                "Project archive".into(),
                library_path.clone(),
            )?;
            assert_eq!(renamed.title, "Project archive");
            assert!(renamed.path.ends_with("Project archive.md"));

            move_note_to_trash(renamed.path, library_path.clone())?;
            assert!(library
                .join(".markdown-notes")
                .join("trash")
                .join("Project archive.md")
                .exists());

            let indexed = fs::read_dir(&library)
                .map_err(|error| error.to_string())?
                .filter_map(Result::ok)
                .filter(|entry| {
                    entry.path().is_file()
                        && entry
                            .path()
                            .extension()
                            .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
                })
                .count();
            assert_eq!(indexed, 2);
            let library_root = fs::canonicalize(&library).map_err(|error| error.to_string())?;
            let project =
                read_library_note_file(&library_root, &library_root.join("Project plan.md"))?;
            assert_eq!(project.title, "Project plan");
            assert_eq!(project.tags, ["work", "planning"]);
            Ok(())
        })();

        fs::remove_dir_all(&library).ok();
        result.unwrap();
    }

    #[test]
    fn stale_save_returns_the_external_disk_version() {
        let library = temporary_library();
        fs::create_dir_all(&library).unwrap();
        let library_path = library.to_string_lossy().to_string();
        let result = (|| -> Result<(), String> {
            let mut note = create_note(library_path.clone(), None)?;
            note.body = "# Before\n\nOriginal body\n".into();
            let saved = save_note_document(note)?;
            let mut stale = saved.clone();
            stale.body = "# Mine\n\nUnsaved local change\n".into();
            let saved_modified = fs::metadata(&saved.path)
                .and_then(|metadata| metadata.modified())
                .map_err(|error| error.to_string())?;

            fs::write(&saved.path, "# On disk\n\nExternal change\n")
                .map_err(|error| error.to_string())?;
            fs::OpenOptions::new()
                .write(true)
                .open(&saved.path)
                .and_then(|file| file.set_times(fs::FileTimes::new().set_modified(saved_modified)))
                .map_err(|error| error.to_string())?;

            match save_note_with_history(stale, library_path, None) {
                SaveNoteResult::Conflict { disk } => {
                    assert_eq!(disk.title, "On disk");
                    assert!(disk.body.contains("External change"));
                }
                SaveNoteResult::Saved { .. } => {
                    return Err("stale save overwrote the external change".into());
                }
                SaveNoteResult::Error { message } => return Err(message),
            }
            Ok(())
        })();
        fs::remove_dir_all(&library).ok();
        result.unwrap();
    }

    #[test]
    fn sync_touching_a_note_is_not_a_conflict() {
        let library = temporary_library();
        fs::create_dir_all(&library).unwrap();
        let library_path = library.to_string_lossy().to_string();
        let result = (|| -> Result<(), String> {
            let mut note = create_note(library_path.clone(), None)?;
            note.body = "# Synced\n\nOriginal body\n".into();
            let saved = save_note_document(note)?;
            // A sync client rewrites the same bytes with a new timestamp.
            let raw = fs::read(&saved.path).map_err(|error| error.to_string())?;
            fs::write(&saved.path, &raw).map_err(|error| error.to_string())?;
            fs::OpenOptions::new()
                .write(true)
                .open(&saved.path)
                .and_then(|file| {
                    file.set_times(fs::FileTimes::new().set_modified(
                        std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000),
                    ))
                })
                .map_err(|error| error.to_string())?;
            assert_eq!(
                read_note_file(Path::new(&saved.path))?.revision,
                saved.revision
            );

            let mut edited = saved.clone();
            edited.body = "# Synced\n\nStill typing\n".into();
            match save_note_with_history(edited, library_path, None) {
                SaveNoteResult::Saved { note } => assert!(note.body.contains("Still typing")),
                SaveNoteResult::Conflict { .. } => {
                    return Err("an unchanged sync rewrite raised a conflict".into());
                }
                SaveNoteResult::Error { message } => return Err(message),
            }
            Ok(())
        })();
        fs::remove_dir_all(&library).ok();
        result.unwrap();
    }

    #[test]
    fn folders_are_real_directories_and_trash_restores_them() {
        let library = temporary_library();
        fs::create_dir_all(&library).unwrap();
        let library_path = library.to_string_lossy().to_string();
        let result = (|| -> Result<(), String> {
            assert_eq!(
                create_folder(library_path.clone(), "Work/Planning".into())?,
                "Work/Planning"
            );
            let mut note = create_note(library_path.clone(), Some("Work/Planning".into()))?;
            note.body = "# Sprint\n".into();
            let saved = save_note_document(note)?;
            assert!(
                PathBuf::from(&saved.path)
                    .ends_with(Path::new("Work").join("Planning").join("Sprint.md")),
                "{}",
                saved.path
            );
            assert!(library.join("Work").is_dir());
            assert!(library.join("Work").join("Planning").is_dir());

            let renamed_folder = rename_folder(
                "Work/Planning".into(),
                "Roadmap".into(),
                library_path.clone(),
            )?;
            assert_eq!(renamed_folder.folder, "Work/Roadmap");
            assert_eq!(renamed_folder.paths.len(), 1);
            assert!(PathBuf::from(&renamed_folder.paths[0].to)
                .ends_with(Path::new("Work").join("Roadmap").join("Sprint.md")));
            let saved = read_note_file(Path::new(&renamed_folder.paths[0].to))?;

            assert_eq!(
                create_folder(library_path.clone(), "Inbox".into())?,
                "Inbox"
            );
            let mut inbox_note = create_note(library_path.clone(), Some("Inbox".into()))?;
            inbox_note.body = "# Triage item\n".into();
            save_note_document(inbox_note)?;
            let renamed_top_level =
                rename_folder("Inbox".into(), "Triage".into(), library_path.clone())?;
            assert_eq!(renamed_top_level.folder, "Triage");
            assert_eq!(renamed_top_level.paths.len(), 1);
            assert!(Path::new(&renamed_top_level.paths[0].to)
                .ends_with(Path::new("Triage").join("Triage item.md")));

            move_note_to_trash(saved.path, library_path.clone())?;
            let trashed_path = library
                .join(".markdown-notes")
                .join("trash")
                .join("Work")
                .join("Roadmap")
                .join("Sprint.md");
            assert!(trashed_path.exists());
            let trashed_path =
                fs::canonicalize(&trashed_path).map_err(|error| error.to_string())?;
            let restored = restore_note_from_trash(
                trashed_path.to_string_lossy().to_string(),
                library_path.clone(),
            )?;
            assert!(
                PathBuf::from(&restored.path)
                    .ends_with(Path::new("Work").join("Roadmap").join("Sprint.md")),
                "{}",
                restored.path
            );
            move_note_to_trash(restored.path, library_path.clone())?;
            assert!(trashed_path.exists());
            let trashed_path =
                fs::canonicalize(&trashed_path).map_err(|error| error.to_string())?;
            delete_note_permanently(
                trashed_path.to_string_lossy().to_string(),
                library_path.clone(),
            )?;
            assert!(!trashed_path.exists());

            create_folder(library_path.clone(), "Archive/Completed".into())?;
            let mut archived = create_note(library_path.clone(), Some("Archive/Completed".into()))?;
            archived.body = "# Completed work\n".into();
            save_note_document(archived)?;
            move_folder_to_trash("Archive".into(), library_path.clone())?;
            assert!(!library.join("Archive").exists());
            assert!(library
                .join(".markdown-notes")
                .join("trash")
                .join("Archive")
                .join("Completed")
                .join("Completed work.md")
                .exists());

            empty_trash(library_path.clone())?;
            let trash = library.join(".markdown-notes").join("trash");
            assert_eq!(fs::read_dir(&trash).map_err(|e| e.to_string())?.count(), 0);
            assert!(library.join("Triage").join("Triage item.md").exists());
            Ok(())
        })();
        fs::remove_dir_all(&library).ok();
        result.unwrap();
    }

    #[test]
    fn saving_a_note_without_a_heading_keeps_its_filename() {
        let library = temporary_library();
        fs::create_dir_all(&library).unwrap();
        let path = library.join("meeting-2024-03.md");
        let result = (|| -> Result<(), String> {
            fs::write(&path, "Agenda and notes\n").map_err(|error| error.to_string())?;
            let mut note = read_note_file(&path)?;
            assert_eq!(note.title, "meeting-2024-03");
            note.body = "Agenda and notes, edited\n".into();
            let saved = save_note_document(note)?;
            assert_eq!(saved.title, "meeting-2024-03");
            assert_eq!(Path::new(&saved.path), path);
            assert!(!library.join("Untitled.md").exists());
            Ok(())
        })();
        fs::remove_dir_all(&library).ok();
        result.unwrap();
    }

    #[test]
    fn filename_renames_repair_only_unambiguous_relative_markdown_links() {
        let library = temporary_library();
        fs::create_dir_all(library.join("Projects")).unwrap();
        fs::create_dir_all(library.join("Reference")).unwrap();
        let library_path = library.to_string_lossy().to_string();
        let old_path = library.join("Projects").join("Old title.md");
        let links_path = library.join("Reference").join("Links.md");
        let result = (|| -> Result<(), String> {
            fs::write(
                &old_path,
                "---\ntags: [project]\n---\n\n# Old title\n\n[self](Old title.md)\n",
            )
            .map_err(|error| error.to_string())?;
            let links_source = "---\r\nlink: ../Projects/Old title.md\r\n---\r\n\r\n# Links\r\n\r\n[relative](../Projects/Old title.md)\r\n[encoded](../Projects/Old%20title.md)\r\n[angle](<../Projects/Old title.md>)\r\n[external](https://example.com/Old title.md)\r\n[anchor](../Projects/Old title.md#part)\r\n[absolute](/Projects/Old title.md)\r\n[missing](../Projects/Missing.md)\r\n](../Projects/Old title.md)\r\n`[code](../Projects/Old title.md)`\r\n";
            fs::write(&links_path, links_source).map_err(|error| error.to_string())?;

            let canonical_old_path =
                fs::canonicalize(&old_path).map_err(|error| error.to_string())?;
            let mut note = read_note_file(&canonical_old_path)?;
            note.body = "# New title\n\n[self](Old title.md)\n".into();
            let saved = match save_note_with_history(note, library_path.clone(), None) {
                SaveNoteResult::Saved { note } => note,
                SaveNoteResult::Conflict { .. } => return Err("unexpected save conflict".into()),
                SaveNoteResult::Error { message } => return Err(message),
            };
            assert!(saved.path.ends_with("New title.md"));
            assert!(!old_path.exists());

            let renamed = fs::read_to_string(&saved.path).map_err(|error| error.to_string())?;
            assert!(renamed.contains("[self](New%20title.md)"));
            let links = fs::read_to_string(&links_path).map_err(|error| error.to_string())?;
            assert!(links.starts_with("---\r\nlink: ../Projects/Old title.md\r\n---\r\n\r\n"));
            assert!(links.contains("[relative](../Projects/New%20title.md)"));
            assert!(links.contains("[encoded](../Projects/New%20title.md)"));
            assert!(links.contains("[angle](../Projects/New%20title.md)"));
            assert!(links.contains("[external](https://example.com/Old title.md)"));
            assert!(links.contains("[anchor](../Projects/Old title.md#part)"));
            assert!(links.contains("[absolute](/Projects/Old title.md)"));
            assert!(links.contains("[missing](../Projects/Missing.md)"));
            assert!(links
                .lines()
                .any(|line| line == "](../Projects/Old title.md)"));
            assert!(links.contains("`[code](../Projects/Old title.md)`"));
            Ok(())
        })();
        fs::remove_dir_all(&library).ok();
        result.unwrap();
    }

    #[test]
    fn title_renames_repair_unambiguous_wiki_links() {
        let library = temporary_library();
        fs::create_dir_all(&library).unwrap();
        let library_path = library.to_string_lossy().to_string();
        let old_path = library.join("Old title.md");
        let links_path = library.join("Links.md");
        let result = (|| -> Result<(), String> {
            fs::write(&old_path, "# Old title\n").map_err(|error| error.to_string())?;
            fs::write(
                &links_path,
                "# Links\n\n[[Old title]] [[ old TITLE | label]] [[Old title extra]]\n`[[Old title]]`\n",
            )
            .map_err(|error| error.to_string())?;

            let mut note =
                read_note_file(&fs::canonicalize(&old_path).map_err(|e| e.to_string())?)?;
            note.body = "# New title\n".into();
            match save_note_with_history(note, library_path, None) {
                SaveNoteResult::Saved { .. } => {}
                SaveNoteResult::Conflict { .. } => return Err("unexpected conflict".into()),
                SaveNoteResult::Error { message } => return Err(message),
            }

            let links = fs::read_to_string(&links_path).map_err(|error| error.to_string())?;
            assert_eq!(
                links,
                "# Links\n\n[[New title]] [[ New title | label]] [[Old title extra]]\n`[[Old title]]`\n"
            );
            Ok(())
        })();
        fs::remove_dir_all(&library).ok();
        result.unwrap();
    }

    #[test]
    fn title_renames_leave_ambiguous_wiki_links_alone() {
        let library = temporary_library();
        fs::create_dir_all(library.join("Other")).unwrap();
        let library_path = library.to_string_lossy().to_string();
        let old_path = library.join("Shared.md");
        let links_path = library.join("Links.md");
        let result = (|| -> Result<(), String> {
            fs::write(&old_path, "# Shared\n").map_err(|error| error.to_string())?;
            fs::write(library.join("Other").join("Shared.md"), "# Shared\n")
                .map_err(|error| error.to_string())?;
            fs::write(&links_path, "# Links\n\n[[Shared]]\n").map_err(|error| error.to_string())?;

            let mut note =
                read_note_file(&fs::canonicalize(&old_path).map_err(|e| e.to_string())?)?;
            note.body = "# Renamed\n".into();
            match save_note_with_history(note, library_path, None) {
                SaveNoteResult::Saved { .. } => {}
                SaveNoteResult::Conflict { .. } => return Err("unexpected conflict".into()),
                SaveNoteResult::Error { message } => return Err(message),
            }

            let links = fs::read_to_string(&links_path).map_err(|error| error.to_string())?;
            assert_eq!(links, "# Links\n\n[[Shared]]\n");
            Ok(())
        })();
        fs::remove_dir_all(&library).ok();
        result.unwrap();
    }

    #[test]
    fn filename_renames_repair_relative_markdown_extension_links() {
        let library = temporary_library();
        fs::create_dir_all(library.join("Projects")).unwrap();
        fs::create_dir_all(library.join("Reference")).unwrap();
        let library_path = library.to_string_lossy().to_string();
        let old_path = library.join("Projects").join("Old title.markdown");
        let links_path = library.join("Reference").join("Links.markdown");
        let result = (|| -> Result<(), String> {
            fs::write(&old_path, "# Old title\n\n[self](Old title.markdown)\n")
                .map_err(|error| error.to_string())?;
            fs::write(
                &links_path,
                "# Links\n\n[relative](../Projects/Old title.markdown)\n",
            )
            .map_err(|error| error.to_string())?;

            let canonical_old_path =
                fs::canonicalize(&old_path).map_err(|error| error.to_string())?;
            let mut note = read_note_file(&canonical_old_path)?;
            note.body = "# New title\n\n[self](Old title.markdown)\n".into();
            let saved = match save_note_with_history(note, library_path.clone(), None) {
                SaveNoteResult::Saved { note } => note,
                SaveNoteResult::Conflict { .. } => return Err("unexpected save conflict".into()),
                SaveNoteResult::Error { message } => return Err(message),
            };
            assert!(saved.path.ends_with("New title.md"));
            assert!(!old_path.exists());

            let renamed = fs::read_to_string(&saved.path).map_err(|error| error.to_string())?;
            assert!(renamed.contains("[self](New%20title.md)"));
            let links = fs::read_to_string(&links_path).map_err(|error| error.to_string())?;
            assert!(links.contains("[relative](../Projects/New%20title.md)"));
            Ok(())
        })();
        fs::remove_dir_all(&library).ok();
        result.unwrap();
    }

    #[test]
    fn explicit_renames_repair_relative_markdown_links() {
        let library = temporary_library();
        fs::create_dir_all(library.join("Projects")).unwrap();
        fs::create_dir_all(library.join("Reference")).unwrap();
        let library_path = library.to_string_lossy().to_string();
        let old_path = library.join("Projects").join("Old title.md");
        let links_path = library.join("Reference").join("Links.md");
        let result = (|| -> Result<(), String> {
            fs::write(&old_path, "# Old title\n").map_err(|error| error.to_string())?;
            fs::write(
                &links_path,
                "# Links\n\n[relative](../Projects/Old title.md)\n",
            )
            .map_err(|error| error.to_string())?;
            let canonical_old_path =
                fs::canonicalize(&old_path).map_err(|error| error.to_string())?;

            let renamed = rename_note(
                canonical_old_path.to_string_lossy().to_string(),
                "New title".into(),
                library_path,
            )?;
            assert!(renamed.path.ends_with("New title.md"));
            assert!(!old_path.exists());
            let links = fs::read_to_string(&links_path).map_err(|error| error.to_string())?;
            assert!(links.contains("[relative](../Projects/New%20title.md)"));
            Ok(())
        })();
        fs::remove_dir_all(&library).ok();
        result.unwrap();
    }

    #[test]
    fn staged_link_repair_failure_rolls_back_every_previously_written_file() {
        let library = temporary_library();
        fs::create_dir_all(&library).unwrap();
        let first = library.join("First.md");
        let second = library.join("Second.md");
        fs::write(&first, "# First\noriginal\n").unwrap();
        fs::write(&second, "# Second\noriginal\n").unwrap();

        let result = (|| -> Result<(), String> {
            let mut staged = stage_file_updates(vec![
                LinkRewrite {
                    path: first.clone(),
                    original: fs::read(&first).map_err(|error| error.to_string())?,
                    content: "# First\nrewritten\n".into(),
                },
                LinkRewrite {
                    path: second.clone(),
                    original: fs::read(&second).map_err(|error| error.to_string())?,
                    content: "# Second\nrewritten\n".into(),
                },
            ])?;
            // Simulate a failure after the first atomic replacement. The helper
            // must restore that write before reporting the error.
            assert!(apply_staged_file_updates(&mut staged, Some(1), None).is_err());
            assert_eq!(
                fs::read_to_string(&first).map_err(|error| error.to_string())?,
                "# First\noriginal\n"
            );
            assert_eq!(
                fs::read_to_string(&second).map_err(|error| error.to_string())?,
                "# Second\noriginal\n"
            );
            Ok(())
        })();
        fs::remove_dir_all(&library).ok();
        result.unwrap();
    }

    #[test]
    fn staged_link_repair_rejects_an_external_edit_before_replacement() {
        let library = temporary_library();
        fs::create_dir_all(&library).unwrap();
        let first = library.join("First.md");
        let second = library.join("Second.md");
        fs::write(&first, "# First\noriginal\n").unwrap();
        fs::write(&second, "# Second\noriginal\n").unwrap();

        let result = (|| -> Result<(), String> {
            let mut staged = stage_file_updates(vec![
                LinkRewrite {
                    path: first.clone(),
                    original: fs::read(&first).map_err(|error| error.to_string())?,
                    content: "# First\nrewritten\n".into(),
                },
                LinkRewrite {
                    path: second.clone(),
                    original: fs::read(&second).map_err(|error| error.to_string())?,
                    content: "# Second\nrewritten\n".into(),
                },
            ])?;
            fs::write(&second, "# Second\nexternal\n").map_err(|error| error.to_string())?;

            let error = apply_staged_file_updates(&mut staged, None, None)
                .expect_err("the external edit must reject the transaction");

            assert!(error.contains("changed outside Margin"));
            assert_eq!(
                fs::read_to_string(&first).map_err(|error| error.to_string())?,
                "# First\noriginal\n"
            );
            assert_eq!(
                fs::read_to_string(&second).map_err(|error| error.to_string())?,
                "# Second\nexternal\n"
            );
            Ok(())
        })();
        fs::remove_dir_all(&library).ok();
        result.unwrap();
    }

    #[test]
    fn rollback_preserves_an_external_edit_made_after_replacement() {
        let library = temporary_library();
        fs::create_dir_all(&library).unwrap();
        let first = library.join("First.md");
        let second = library.join("Second.md");
        fs::write(&first, "# First\noriginal\n").unwrap();
        fs::write(&second, "# Second\noriginal\n").unwrap();

        let result = (|| -> Result<(), String> {
            let mut staged = stage_file_updates(vec![
                LinkRewrite {
                    path: first.clone(),
                    original: fs::read(&first).map_err(|error| error.to_string())?,
                    content: "# First\nrewritten\n".into(),
                },
                LinkRewrite {
                    path: second.clone(),
                    original: fs::read(&second).map_err(|error| error.to_string())?,
                    content: "# Second\nrewritten\n".into(),
                },
            ])?;

            let error = apply_staged_file_updates_with_hook(
                &mut staged,
                Some(1),
                None,
                |phase, index, _| {
                    if phase == StagedUpdatePhase::AfterApply && index == 0 {
                        fs::write(&first, "# First\nexternal after commit\n")
                            .map_err(|error| error.to_string())?;
                    }
                    Ok(())
                },
            )
            .expect_err("the simulated second replacement must fail");

            assert!(error.contains("external edit retained at"));
            assert_eq!(
                fs::read_to_string(&first).map_err(|error| error.to_string())?,
                "# First\noriginal\n"
            );
            let recovery_files = fs::read_dir(&library)
                .map_err(|error| error.to_string())?
                .filter_map(Result::ok)
                .filter_map(|entry| {
                    let content = fs::read_to_string(entry.path()).ok()?;
                    (content == "# First\nexternal after commit\n").then_some(entry.path())
                })
                .collect::<Vec<_>>();
            assert_eq!(recovery_files.len(), 1);
            fs::remove_file(&recovery_files[0]).map_err(|error| error.to_string())?;
            Ok(())
        })();
        fs::remove_dir_all(&library).ok();
        result.unwrap();
    }

    #[test]
    fn staged_apply_never_clobbers_an_edit_after_the_target_is_moved() {
        let library = temporary_library();
        fs::create_dir_all(&library).unwrap();
        let note = library.join("Race.md");
        fs::write(&note, "original").unwrap();

        let mut staged = stage_file_updates(vec![LinkRewrite {
            path: note.clone(),
            original: fs::read(&note).unwrap(),
            content: "replacement".into(),
        }])
        .unwrap();
        let error = apply_staged_file_updates_with_hook(&mut staged, None, None, |phase, _, _| {
            if phase == StagedUpdatePhase::AfterTargetMoved {
                fs::write(&note, "external").map_err(|error| error.to_string())?;
            }
            Ok(())
        })
        .expect_err("the late external target must reject installation");

        assert_eq!(fs::read_to_string(&note).unwrap(), "external");
        let recovery = fs::read_dir(&library)
            .unwrap()
            .filter_map(Result::ok)
            .find(|entry| fs::read_to_string(entry.path()).ok().as_deref() == Some("original"))
            .expect("the original target must be retained")
            .path();
        assert!(error.contains(recovery.to_string_lossy().as_ref()));
        fs::remove_dir_all(&library).ok();
    }

    #[test]
    fn rollback_never_clobbers_an_edit_created_before_restore() {
        let library = temporary_library();
        fs::create_dir_all(&library).unwrap();
        let first = library.join("First.md");
        let second = library.join("Second.md");
        fs::write(&first, "first original").unwrap();
        fs::write(&second, "second original").unwrap();

        let mut staged = stage_file_updates(vec![
            LinkRewrite {
                path: first.clone(),
                original: fs::read(&first).unwrap(),
                content: "first replacement".into(),
            },
            LinkRewrite {
                path: second.clone(),
                original: fs::read(&second).unwrap(),
                content: "second replacement".into(),
            },
        ])
        .unwrap();
        let original_backup = staged[0].backup.clone();
        let error =
            apply_staged_file_updates_with_hook(&mut staged, Some(1), None, |phase, index, _| {
                if phase == StagedUpdatePhase::BeforeRollbackRestore && index == 0 {
                    fs::write(&first, "external").map_err(|error| error.to_string())?;
                }
                Ok(())
            })
            .expect_err("the simulated second update must roll back");

        assert_eq!(fs::read_to_string(&first).unwrap(), "external");
        assert_eq!(
            fs::read_to_string(&original_backup).unwrap(),
            "first original"
        );
        assert!(error.contains(original_backup.to_string_lossy().as_ref()));
        fs::remove_dir_all(&library).ok();
    }

    #[test]
    fn link_repair_staging_rejects_an_edit_after_planning() {
        let library = temporary_library();
        fs::create_dir_all(&library).unwrap();
        let old_path = library.join("Old.md");
        let new_path = library.join("New.md");
        let links = library.join("Links.md");
        fs::write(&old_path, "# Old\n").unwrap();
        fs::write(&links, "# Links\n\n[Old](Old.md)\n").unwrap();

        let result = (|| -> Result<(), String> {
            let rewrites = plan_link_rewrites(&library, &old_path, &new_path, None)?;
            fs::write(&links, "# Links\n\nexternal\n").map_err(|error| error.to_string())?;

            let error =
                stage_file_updates(rewrites).expect_err("the external edit must reject staging");

            assert!(error.contains("changed outside Margin"));
            assert_eq!(
                fs::read_to_string(&links).map_err(|error| error.to_string())?,
                "# Links\n\nexternal\n"
            );
            Ok(())
        })();
        fs::remove_dir_all(&library).ok();
        result.unwrap();
    }

    #[test]
    fn failed_link_repair_rollback_retains_the_recovery_copy() {
        let library = temporary_library();
        fs::create_dir_all(&library).unwrap();
        let first = library.join("First.md");
        let second = library.join("Second.md");
        fs::write(&first, "# First\noriginal\n").unwrap();
        fs::write(&second, "# Second\noriginal\n").unwrap();

        let result = (|| -> Result<(), String> {
            let mut staged = stage_file_updates(vec![
                LinkRewrite {
                    path: first.clone(),
                    original: fs::read(&first).map_err(|error| error.to_string())?,
                    content: "# First\nrewritten\n".into(),
                },
                LinkRewrite {
                    path: second.clone(),
                    original: fs::read(&second).map_err(|error| error.to_string())?,
                    content: "# Second\nrewritten\n".into(),
                },
            ])?;
            let recovery_copy = staged[0].backup.clone();

            // Simulate a failure after the first replacement and an inability
            // to restore it. The original content must remain recoverable.
            let error = apply_staged_file_updates(&mut staged, Some(1), Some(0))
                .expect_err("the simulated rollback must fail");
            assert!(error.contains(recovery_copy.to_string_lossy().as_ref()));
            assert_eq!(
                fs::read_to_string(&first).map_err(|error| error.to_string())?,
                "# First\nrewritten\n"
            );
            assert_eq!(
                fs::read_to_string(&recovery_copy).map_err(|error| error.to_string())?,
                "# First\noriginal\n"
            );
            assert_eq!(
                fs::read_to_string(&second).map_err(|error| error.to_string())?,
                "# Second\noriginal\n"
            );
            fs::remove_file(&recovery_copy).map_err(|error| error.to_string())?;
            Ok(())
        })();
        fs::remove_dir_all(&library).ok();
        result.unwrap();
    }

    #[test]
    fn case_only_filename_renames_keep_the_requested_spelling() {
        let library = temporary_library();
        fs::create_dir_all(&library).unwrap();
        let source = library.join("case.md");
        fs::write(&source, "# case\n").unwrap();
        let result = (|| -> Result<(), String> {
            let destination = path_for_title(&source, "Case")?;
            rename_file_safely(&source, &destination)?;
            assert!(destination.exists());
            assert_eq!(
                destination.file_name().and_then(|name| name.to_str()),
                Some("Case.md")
            );
            Ok(())
        })();
        fs::remove_dir_all(&library).ok();
        result.unwrap();
    }

    #[test]
    fn case_only_filename_rename_never_clobbers_a_late_destination() {
        let library = temporary_library();
        fs::create_dir_all(&library).unwrap();
        let source = library.join("Race.md");
        let destination = library.join("race.md");
        fs::write(&source, "source").unwrap();

        let result = rename_file_safely_with_hook(&source, &destination, || {
            fs::write(&destination, "external").map_err(|error| error.to_string())
        });

        let error = result.expect_err("the late destination must reject the rename");
        assert_eq!(fs::read_to_string(&destination).unwrap(), "external");
        if fs::read_to_string(&source).unwrap() != "source" {
            let recovery = fs::read_dir(&library)
                .unwrap()
                .filter_map(Result::ok)
                .find(|entry| fs::read_to_string(entry.path()).ok().as_deref() == Some("source"))
                .expect("the original note must remain recoverable")
                .path();
            assert!(error.contains(recovery.to_string_lossy().as_ref()));
        }
        fs::remove_dir_all(&library).ok();
    }

    #[test]
    fn case_only_filename_rename_falls_back_when_hard_links_are_unavailable() {
        let library = temporary_library();
        fs::create_dir_all(&library).unwrap();
        let source = library.join("Portable.md");
        let destination = library.join("portable.md");
        fs::write(&source, "source").unwrap();

        rename_file_safely_with_forced_link_failure(&source, &destination).unwrap();

        assert_eq!(fs::read_to_string(&destination).unwrap(), "source");
        let stored_name = fs::read_dir(&library)
            .unwrap()
            .filter_map(Result::ok)
            .find(|entry| fs::read_to_string(entry.path()).ok().as_deref() == Some("source"))
            .and_then(|entry| entry.file_name().into_string().ok());
        assert_eq!(stored_name.as_deref(), Some("portable.md"));
        fs::remove_dir_all(&library).ok();
    }

    #[test]
    fn file_operations_reject_paths_outside_the_selected_library() {
        let library = temporary_library();
        let outside = temporary_library();
        fs::create_dir_all(&library).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let library_path = library.to_string_lossy().to_string();
        let outside_note = outside.join("Outside.md");
        fs::write(&outside_note, "# Outside\n").unwrap();
        let inside_note = library.join("Inside.md");
        fs::write(&inside_note, "# Inside\n").unwrap();

        assert!(library_folder(&library, Some("../outside".into())).is_err());
        assert!(library_folder(&library, Some(outside.to_string_lossy().to_string())).is_err());
        assert!(create_folder(library_path.clone(), "../outside".into()).is_err());
        assert!(move_note_to_folder(
            outside_note.to_string_lossy().to_string(),
            None,
            library_path.clone()
        )
        .is_err());
        assert!(move_note_to_trash(
            outside_note.to_string_lossy().to_string(),
            library_path.clone()
        )
        .is_err());
        assert!(restore_note_from_trash(
            inside_note.to_string_lossy().to_string(),
            library_path.clone()
        )
        .is_err());
        let mut outside_document = read_note_file(&outside_note).unwrap();
        outside_document.body = "# Attempted external write\n".into();
        assert!(matches!(
            save_note_with_history(outside_document, library_path.clone(), None),
            SaveNoteResult::Error { .. }
        ));
        assert!(rename_note(
            outside_note.to_string_lossy().to_string(),
            "Renamed outside".into(),
            library_path.clone(),
        )
        .is_err());
        assert!(duplicate_note(
            outside_note.to_string_lossy().to_string(),
            library_path.clone(),
        )
        .is_err());
        assert!(
            delete_note_permanently(inside_note.to_string_lossy().to_string(), library_path)
                .is_err()
        );

        fs::remove_dir_all(&library).ok();
        fs::remove_dir_all(&outside).ok();
    }

    #[test]
    fn permanently_deletes_markdown_extension_notes() {
        let library = temporary_library();
        let trash = library.join(".markdown-notes").join("trash");
        fs::create_dir_all(&trash).unwrap();
        let note = trash.join("Legacy.markdown");
        fs::write(&note, "# Legacy\n").unwrap();
        let note_path = fs::canonicalize(&note).unwrap();

        delete_note_permanently(
            note_path.to_string_lossy().to_string(),
            library.to_string_lossy().to_string(),
        )
        .unwrap();
        assert!(!note.exists());

        fs::remove_dir_all(&library).ok();
    }

    #[test]
    fn managed_notes_have_canonical_relative_ids_and_reject_escaped_paths() {
        let library = temporary_library();
        let outside = temporary_library();
        fs::create_dir_all(library.join("Work")).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let note = library.join("Work").join("Plan.md");
        let escaped = outside.join("Outside.md");
        fs::write(&note, "# Plan\n").unwrap();
        fs::write(&escaped, "# Outside\n").unwrap();

        let root = fs::canonicalize(&library).unwrap();
        let note = fs::canonicalize(&note).unwrap();
        assert_eq!(relative_note_id(&root, &note).unwrap(), "Work/Plan.md");
        assert_eq!(
            read_library_note_file(&root, &note).unwrap().id.as_deref(),
            Some("Work/Plan.md")
        );
        assert!(existing_library_path(&root, &escaped).is_err());

        fs::remove_dir_all(&library).ok();
        fs::remove_dir_all(&outside).ok();
    }

    #[cfg(unix)]
    #[test]
    fn managed_operations_reject_symlinks_inside_libraries() {
        use std::os::unix::fs::symlink;

        let library = temporary_library();
        let outside = temporary_library();
        fs::create_dir_all(&library).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let target = outside.join("Outside.md");
        fs::write(&target, "# Outside\n").unwrap();
        let link = library.join("Linked.md");
        symlink(&target, &link).unwrap();

        let root = fs::canonicalize(&library).unwrap();
        assert!(existing_library_path(&root, &link).is_err());
        assert!(load_library(root.to_string_lossy().to_string())
            .unwrap()
            .is_empty());

        fs::remove_dir_all(&library).ok();
        fs::remove_dir_all(&outside).ok();
    }

    #[test]
    fn move_and_restore_disambiguate_existing_destinations() {
        let library = copy_example_library().unwrap();
        let library_path = library.to_string_lossy().to_string();
        let result = (|| -> Result<(), String> {
            let mut duplicate = create_note(library_path.clone(), Some("Personal".into()))?;
            duplicate.body = "# Project Alpha\n".into();
            let duplicate = save_note_document(duplicate)?;
            let moved =
                move_note_to_folder(duplicate.path, Some("Work".into()), library_path.clone())?;
            assert!(moved.path.ends_with("Project Alpha-1.md"));

            fs::write(library.join("Deleted note.md"), "# Existing deletion\n")
                .map_err(|error| error.to_string())?;
            let trashed = library
                .join(".markdown-notes")
                .join("trash")
                .join("Deleted note.md");
            let trashed = fs::canonicalize(trashed).map_err(|error| error.to_string())?;
            let restored =
                restore_note_from_trash(trashed.to_string_lossy().to_string(), library_path)?;
            assert!(restored.path.ends_with("Deleted note-1.md"));
            Ok(())
        })();
        fs::remove_dir_all(&library).ok();
        result.unwrap();
    }

    #[test]
    fn importing_an_opened_markdown_file_preserves_the_source() {
        let library = temporary_library();
        let outside = temporary_library();
        fs::create_dir_all(&library).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let source = outside.join("Outside.markdown");
        fs::write(&source, "# Imported source\n\nKeep the original untouched.").unwrap();

        let imported = import_markdown_file(
            source.to_string_lossy().to_string(),
            library.to_string_lossy().to_string(),
            Some("Inbox".into()),
        )
        .unwrap();
        assert!(Path::new(&imported.path).ends_with(Path::new("Inbox").join("Imported source.md")));
        assert_eq!(
            fs::read_to_string(&source).unwrap(),
            "# Imported source\n\nKeep the original untouched."
        );
        assert!(import_markdown_file(
            outside
                .join("not-markdown.txt")
                .to_string_lossy()
                .to_string(),
            library.to_string_lossy().to_string(),
            None,
        )
        .is_err());

        fs::remove_dir_all(&library).ok();
        fs::remove_dir_all(&outside).ok();
    }
}
