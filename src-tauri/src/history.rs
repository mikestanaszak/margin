//! Local version history. Earlier copies of each note live in Margin's
//! app-data folder, never in the library, so libraries stay plain Markdown.

use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use crate::paths::{canonical_library_root, existing_library_path};

/// While a note is edited continuously, keep at most one copy per interval.
const SNAPSHOT_INTERVAL_MS: u128 = 10 * 60 * 1000;
const MAX_VERSIONS: usize = 50;

#[derive(Serialize)]
pub(crate) struct NoteVersion {
    pub(crate) id: String,
    /// Milliseconds since the Unix epoch.
    pub(crate) saved: u64,
}

pub(crate) fn history_root(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("history"))
}

fn versions_dir(root: &Path, note: &Path) -> PathBuf {
    let key: String = Sha256::digest(note.to_string_lossy().as_bytes())[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    root.join(key)
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_millis())
}

/// Versions of a note, oldest first. Version files are named `<millis>.md`.
fn versions(dir: &Path) -> Vec<(u128, PathBuf)> {
    let mut found: Vec<_> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let saved = path.file_stem()?.to_str()?.parse().ok()?;
            (path.extension()? == "md").then_some((saved, path))
        })
        .collect();
    found.sort();
    found
}

/// Keeps `content` as a version of `note`. Unless `force` is set, a copy is
/// skipped when the newest version is recent; identical content is never kept
/// twice in a row.
pub(crate) fn snapshot(root: &Path, note: &Path, content: &str, force: bool) -> Result<(), String> {
    let dir = versions_dir(root, note);
    let existing = versions(&dir);
    let now = now_ms();
    if let Some((saved, newest)) = existing.last() {
        if !force && now.saturating_sub(*saved) < SNAPSHOT_INTERVAL_MS {
            return Ok(());
        }
        if fs::read_to_string(newest).is_ok_and(|kept| kept == content) {
            return Ok(());
        }
    }
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let saved = existing.last().map_or(now, |(last, _)| now.max(last + 1));
    fs::write(dir.join(format!("{saved}.md")), content).map_err(|error| error.to_string())?;
    let excess = (existing.len() + 1).saturating_sub(MAX_VERSIONS);
    for (_, path) in existing.iter().take(excess) {
        let _ = fs::remove_file(path);
    }
    Ok(())
}

/// Carries a note's history along when the note is renamed or moved.
pub(crate) fn move_history(root: &Path, from: &Path, to: &Path) {
    let (from, to) = (versions_dir(root, from), versions_dir(root, to));
    if from != to && from.exists() && !to.exists() {
        let _ = fs::rename(from, to);
    }
}

fn managed_note_path(library_path: String, path: &str) -> Result<PathBuf, String> {
    let library = canonical_library_root(library_path)?;
    existing_library_path(&library, path)
}

#[tauri::command]
pub(crate) fn list_note_versions(
    app: AppHandle,
    path: String,
    library_path: String,
) -> Result<Vec<NoteVersion>, String> {
    let note = managed_note_path(library_path, &path)?;
    let dir = versions_dir(&history_root(&app)?, &note);
    Ok(versions(&dir)
        .into_iter()
        .rev()
        .map(|(saved, path)| NoteVersion {
            id: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into(),
            saved: saved as u64,
        })
        .collect())
}

#[tauri::command]
pub(crate) fn read_note_version(
    app: AppHandle,
    path: String,
    version: String,
    library_path: String,
) -> Result<String, String> {
    let note = managed_note_path(library_path, &path)?;
    let valid = version
        .strip_suffix(".md")
        .is_some_and(|stem| !stem.is_empty() && stem.bytes().all(|byte| byte.is_ascii_digit()));
    if !valid {
        return Err("Unknown version".into());
    }
    let raw = fs::read_to_string(versions_dir(&history_root(&app)?, &note).join(version))
        .map_err(|error| error.to_string())?;
    Ok(crate::notes::note_body(&raw))
}

/// Keeps the note as it is on disk now, so a restore can itself be undone.
#[tauri::command]
pub(crate) fn snapshot_note(
    app: AppHandle,
    path: String,
    library_path: String,
) -> Result<(), String> {
    let note = managed_note_path(library_path, &path)?;
    let raw = fs::read_to_string(&note).map_err(|error| error.to_string())?;
    snapshot(&history_root(&app)?, &note, &raw, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::temporary_library;

    #[test]
    fn snapshots_skip_recent_and_identical_copies_and_keep_a_bounded_history() {
        let root = temporary_library();
        let note = Path::new("/library/Note.md");
        let dir = versions_dir(&root, note);

        snapshot(&root, note, "one", false).unwrap();
        snapshot(&root, note, "two", false).unwrap();
        assert_eq!(versions(&dir).len(), 1, "a recent copy suppresses another");

        snapshot(&root, note, "one", true).unwrap();
        assert_eq!(
            versions(&dir).len(),
            1,
            "identical content is not kept twice"
        );

        for index in 0..MAX_VERSIONS + 5 {
            snapshot(&root, note, &format!("edit {index}"), true).unwrap();
        }
        let kept = versions(&dir);
        assert_eq!(kept.len(), MAX_VERSIONS);
        assert_eq!(
            fs::read_to_string(&kept.last().unwrap().1).unwrap(),
            format!("edit {}", MAX_VERSIONS + 4)
        );

        let renamed = Path::new("/library/Renamed.md");
        move_history(&root, note, renamed);
        assert_eq!(versions(&versions_dir(&root, renamed)).len(), MAX_VERSIONS);
        fs::remove_dir_all(&root).ok();
    }
}
