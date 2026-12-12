//! Finds the games installed with Steam: reads Steam's libraryfolders.vdf for every
//! library folder, then each steamapps/appmanifest_<id>.acf for the game's name.
//! Nothing is changed in Steam; games start through steam://rungameid/<id>.

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Serialize, Clone, Debug)]
pub struct SteamGame {
    pub appid: String,
    pub name: String,
    pub folder: String,
}

/// Where Steam usually lives on each system.
pub(crate) fn steam_roots() -> Vec<PathBuf> {
    let mut out = vec![];
    if cfg!(target_os = "windows") {
        for var in ["ProgramFiles(x86)", "ProgramFiles"] {
            if let Ok(p) = std::env::var(var) {
                out.push(PathBuf::from(p).join("Steam"));
            }
        }
        out.push(PathBuf::from("C:\\Steam"));
    } else if cfg!(target_os = "macos") {
        if let Some(h) = dirs::home_dir() {
            out.push(h.join("Library/Application Support/Steam"));
        }
    } else if let Some(h) = dirs::home_dir() {
        out.push(h.join(".steam/steam"));
        out.push(h.join(".local/share/Steam"));
        out.push(h.join(".var/app/com.valvesoftware.Steam/.local/share/Steam"));
        out.push(h.join("snap/steam/common/.local/share/Steam"));
    }
    out.into_iter().filter(|p| p.join("steamapps").is_dir()).collect()
}

/// Every "key" "value" pair in a VDF text (Valve's KeyValues), flattened. Good enough
/// for the two keys we need ("path" and "name"/"appid"/"installdir").
fn pairs(text: &str) -> Vec<(String, String)> {
    let mut tokens = vec![];
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '"' {
            let mut s = String::new();
            while let Some(c) = chars.next() {
                match c {
                    '\\' => {
                        if let Some(n) = chars.next() {
                            s.push(n);
                        }
                    }
                    '"' => break,
                    _ => s.push(c),
                }
            }
            tokens.push(Some(s));
        } else if c == '{' || c == '}' {
            tokens.push(None);
        }
    }
    let mut out = vec![];
    let mut i = 0;
    while i + 1 < tokens.len() {
        match (&tokens[i], &tokens[i + 1]) {
            (Some(k), Some(v)) => {
                out.push((k.to_lowercase(), v.clone()));
                i += 2;
            }
            _ => i += 1,
        }
    }
    out
}

pub(crate) fn library_folders(root: &Path) -> Vec<PathBuf> {
    let mut out = vec![root.to_path_buf()];
    let vdf = root.join("steamapps/libraryfolders.vdf");
    if let Ok(text) = fs::read_to_string(vdf) {
        for (k, v) in pairs(&text) {
            if k == "path" {
                out.push(PathBuf::from(v));
            }
        }
    }
    out.sort();
    out.dedup();
    out
}

/// Tools and runtimes Steam installs that aren't games.
fn is_tool(name: &str, appid: &str) -> bool {
    let n = name.to_lowercase();
    appid == "228980"
        || n.starts_with("steamworks common")
        || n.starts_with("proton")
        || n.starts_with("steam linux runtime")
        || n.contains("redistributable")
        || n.ends_with(" sdk")
        || n.ends_with(" dedicated server")
}

pub fn scan() -> Vec<SteamGame> {
    let mut games: Vec<SteamGame> = vec![];
    for root in steam_roots() {
        for lib in library_folders(&root) {
            let Ok(entries) = fs::read_dir(lib.join("steamapps")) else { continue };
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                if !name.starts_with("appmanifest_") || !name.ends_with(".acf") {
                    continue;
                }
                let Ok(text) = fs::read_to_string(e.path()) else { continue };
                let kv = pairs(&text);
                let get = |key: &str| kv.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone()).unwrap_or_default();
                let (appid, title, dir) = (get("appid"), get("name"), get("installdir"));
                if appid.is_empty() || title.is_empty() || is_tool(&title, &appid) || games.iter().any(|g| g.appid == appid) {
                    continue;
                }
                games.push(SteamGame { appid, name: title, folder: lib.join("steamapps/common").join(dir).to_string_lossy().to_string() });
            }
        }
    }
    games.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    games
}

/// A Steam game's content rating from its store page: "mature" for 18+/sexual content,
/// "violent" for strong violence or gore, "everyone" otherwise. None if Steam can't say.
pub fn rating(appid: &str) -> Option<String> {
    if !appid.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let mut res = ureq::get("https://store.steampowered.com/api/appdetails").query("appids", appid).call().ok()?;
    let v: serde_json::Value = res.body_mut().read_json().ok()?;
    let data = v.get(appid)?.get("data")?;
    let age = match data.get("required_age") {
        Some(serde_json::Value::Number(n)) => n.as_u64().unwrap_or(0),
        Some(serde_json::Value::String(s)) => s.trim_end_matches('+').parse().unwrap_or(0),
        _ => 0,
    };
    let ids: Vec<u64> = data.get("content_descriptors").and_then(|c| c.get("ids")).and_then(|i| i.as_array()).map(|a| a.iter().filter_map(|x| x.as_u64()).collect()).unwrap_or_default();
    // Steam's notes: 1 some nudity/sexual, 2 frequent violence/gore, 3 adult only sexual, 4 frequent nudity/sexual, 5 general mature.
    Some(if age >= 18 || ids.iter().any(|i| [1, 3, 4].contains(i)) {
        "mature".into()
    } else if ids.iter().any(|i| [2, 5].contains(i)) || age >= 16 {
        "violent".into()
    } else {
        "everyone".into()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_manifest() {
        let acf = r#""AppState" { "appid" "620" "name" "Portal 2" "installdir" "Portal 2" }"#;
        let kv = pairs(acf);
        assert!(kv.contains(&("appid".into(), "620".into())));
        assert!(kv.contains(&("name".into(), "Portal 2".into())));
    }
    #[test]
    fn reads_library_paths() {
        let vdf = "\"libraryfolders\"\n{\n \"0\" { \"path\" \"D:\\\\SteamLibrary\" \"apps\" { \"620\" \"1\" } }\n}";
        let kv = pairs(vdf);
        assert!(kv.contains(&("path".into(), "D:\\SteamLibrary".into())));
    }
}
