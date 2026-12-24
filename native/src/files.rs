//! What is in a folder. Node can't tell which files are hidden, and asks for each file separately.

use crate::Fallible;
use serde_json::{json, Value};
use std::os::windows::fs::MetadataExt;

const HIDDEN_OR_SYSTEM: u32 = 2 | 4;

pub fn list(folder: &str) -> Fallible<Value> {
    let mut all = vec![];
    for entry in std::fs::read_dir(folder)?.flatten() {
        // This comes with the name, without another look at the disk.
        let Ok(data) = entry.metadata() else { continue };
        let link = data.file_type().is_symlink();
        let is_folder = data.is_dir() || link && std::fs::metadata(entry.path()).is_ok_and(|m| m.is_dir());
        all.push(json!({
            "name": entry.file_name().to_string_lossy(),
            "folder": is_folder,
            "size": if is_folder { 0 } else { data.file_size() },
            // From steps of 100 ns since 1601 to milliseconds since 1970.
            "changed": (data.last_write_time() / 10_000) as i64 - 11_644_473_600_000,
            "hidden": data.file_attributes() & HIDDEN_OR_SYSTEM != 0,
        }));
    }
    Ok(json!(all))
}
