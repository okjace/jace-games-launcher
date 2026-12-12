//! Runs Windows games on Linux with Proton (Valve's Wine-based compatibility layer).
//! Uses the Proton versions Steam has installed (Steam → Library → Tools → Proton), plus
//! custom ones like GE-Proton in compatibilitytools.d. Each game gets its own Windows folder
//! ("prefix") in the launcher's data, so games don't mix their files and settings.

use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize, Clone, Debug)]
pub struct Proton {
    pub name: String,
    pub path: String,
}

/// Every Proton found, newest first (Experimental, then by version number; custom builds count too).
pub fn versions() -> Vec<Proton> {
    let mut dirs: Vec<PathBuf> = vec![];
    for root in crate::steam::steam_roots() {
        dirs.push(root.join("compatibilitytools.d"));
        for lib in crate::steam::library_folders(&root) {
            dirs.push(lib.join("steamapps/common"));
        }
    }
    if let Some(h) = dirs::home_dir() {
        dirs.push(h.join(".steam/root/compatibilitytools.d"));
    }
    let mut out: Vec<Proton> = vec![];
    for d in dirs {
        let Ok(entries) = std::fs::read_dir(&d) else { continue };
        for e in entries.flatten() {
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            if p.join("proton").is_file() && name.to_lowercase().contains("proton") {
                let path = std::fs::canonicalize(&p).unwrap_or(p).to_string_lossy().to_string();
                if !out.iter().any(|x| x.path == path) {
                    out.push(Proton { name, path });
                }
            }
        }
    }
    out.sort_by(|a, b| rank(&b.name).partial_cmp(&rank(&a.name)).unwrap_or(std::cmp::Ordering::Equal));
    out
}

/// Higher is newer: "Proton - Experimental" first, then the version number in the name.
fn rank(name: &str) -> f64 {
    if name.to_lowercase().contains("experimental") {
        return 1e9;
    }
    let digits: String = name.chars().skip_while(|c| !c.is_ascii_digit()).take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-').collect();
    let mut parts = digits.split(|c| c == '.' || c == '-').filter_map(|p| p.parse::<f64>().ok());
    let major = parts.next().unwrap_or(0.0);
    let minor = parts.next().unwrap_or(0.0);
    major * 1000.0 + minor
}

/// Is this a Windows program (that needs Proton on Linux)?
pub fn is_windows_program(target: &str) -> bool {
    let t = target.to_lowercase();
    t.ends_with(".exe") || t.ends_with(".bat") || t.ends_with(".msi")
}

/// The Proton to use: the one the game picked (if it's still there), else the newest.
/// "off" means don't use Proton for this game.
pub fn pick(choice: Option<&str>) -> Option<Proton> {
    if choice == Some("off") {
        return None;
    }
    let all = versions();
    choice.and_then(|c| all.iter().find(|p| p.path == c || p.name == c).cloned()).or_else(|| all.into_iter().next())
}

/// The command that runs `program` with Proton, in the game's own prefix.
pub fn command(proton: &Proton, program: &str, game_id: &str, data: &Path) -> std::process::Command {
    let safe: String = game_id.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' }).collect();
    let prefix = data.join("proton-prefixes").join(safe);
    let _ = std::fs::create_dir_all(&prefix);
    let mut cmd = std::process::Command::new(Path::new(&proton.path).join("proton"));
    cmd.arg("run").arg(program);
    cmd.env("STEAM_COMPAT_DATA_PATH", &prefix);
    if let Some(root) = crate::steam::steam_roots().into_iter().next() {
        cmd.env("STEAM_COMPAT_CLIENT_INSTALL_PATH", root);
    } else {
        // Proton only needs this set; without Steam it points at the launcher's data.
        cmd.env("STEAM_COMPAT_CLIENT_INSTALL_PATH", data);
    }
    cmd
}

/// Where prefixes live: set once at startup from the app's data folder.
pub static DATA: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ranks_newest_first() {
        assert!(rank("Proton - Experimental") > rank("Proton 9.0 (Beta)"));
        assert!(rank("Proton 9.0") > rank("Proton 8.0"));
        assert!(rank("GE-Proton10-4") > rank("Proton 9.0"));
        assert!(rank("Proton 8.0") > rank("Proton 7.0"));
        assert!(is_windows_program("C:/x/Game.EXE") && !is_windows_program("/x/game.sh"));
    }
}
