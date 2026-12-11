//! Updates: checks GitHub for a newer release, then downloads and installs it.
//! - Linux: the new AppImage replaces the running one, then the launcher restarts.
//! - Windows: the new setup file opens (it updates the installed copy), and this one quits.
//! - macOS: the new app replaces this one in its Applications folder, then restarts.

use serde::Serialize;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const REPO: &str = "okjace/jace-games-launcher";

#[derive(Serialize, Clone)]
pub struct Update {
    pub current: String,
    pub latest: String,
    pub available: bool,
    pub notes: String,
    pub page: String,
    /// The file for this computer (None if this system has none in the release).
    pub file: Option<String>,
}

fn file_for_this_computer() -> &'static str {
    if cfg!(target_os = "windows") {
        "JaceGamesLauncher-windows-x64-setup.exe"
    } else if cfg!(target_os = "macos") {
        if std::env::consts::ARCH == "aarch64" {
            "JaceGamesLauncher-macos-arm64.dmg"
        } else {
            "JaceGamesLauncher-macos-x64.dmg"
        }
    } else {
        "JaceGamesLauncher-linux-x86_64.AppImage"
    }
}

fn newer(a: &str, b: &str) -> bool {
    let parse = |s: &str| s.trim_start_matches('v').split('.').map(|p| p.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    let (x, y) = (parse(a), parse(b));
    for i in 0..3 {
        let (p, q) = (x.get(i).copied().unwrap_or(0), y.get(i).copied().unwrap_or(0));
        if p != q {
            return p > q;
        }
    }
    false
}

pub fn check() -> Result<Update, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let mut res = ureq::get(&format!("https://api.github.com/repos/{REPO}/releases/latest"))
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "Jace-Games-Launcher")
        .call()
        .map_err(|e| format!("Couldn't check for updates: {e}"))?;
    let v: serde_json::Value = res.body_mut().read_json().map_err(|e| e.to_string())?;
    let latest = v.get("tag_name").and_then(|t| t.as_str()).unwrap_or("").trim_start_matches('v').to_string();
    let want = file_for_this_computer();
    let file = v.get("assets").and_then(|a| a.as_array()).and_then(|a| a.iter().find(|x| x.get("name").and_then(|n| n.as_str()) == Some(want))).and_then(|x| x.get("browser_download_url")).and_then(|u| u.as_str()).map(String::from);
    Ok(Update {
        available: !latest.is_empty() && newer(&latest, &current),
        current,
        latest,
        notes: v.get("body").and_then(|b| b.as_str()).unwrap_or("").chars().take(2000).collect(),
        page: v.get("html_url").and_then(|u| u.as_str()).unwrap_or("https://github.com/okjace/jace-games-launcher/releases/latest").to_string(),
        file,
    })
}

fn emit(app: &AppHandle, state: &str, got: u64, total: u64, error: Option<String>) {
    let _ = app.emit("update-progress", serde_json::json!({ "state": state, "got": got, "total": total, "error": error }));
}

fn download(app: &AppHandle, url: &str, to: &Path) -> Result<(), String> {
    let mut res = ureq::get(url).header("User-Agent", "Jace-Games-Launcher").call().map_err(|e| format!("Download failed: {e}"))?;
    let total: u64 = res.headers().get("content-length").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).unwrap_or(0);
    let mut out = fs::File::create(to).map_err(|e| e.to_string())?;
    let mut reader = res.body_mut().with_config().limit(1024 * 1024 * 1024).reader();
    let mut buf = vec![0u8; 256 * 1024];
    let (mut got, mut last) = (0u64, Instant::now());
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("Download stopped: {e}"))?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        got += n as u64;
        if last.elapsed() > Duration::from_millis(250) {
            last = Instant::now();
            emit(app, "downloading", got, total, None);
        }
    }
    out.flush().map_err(|e| e.to_string())
}

/// Downloads and installs the update (in the background; progress comes as "update-progress").
pub fn install(app: AppHandle) {
    std::thread::spawn(move || {
        let result = (|| -> Result<(), String> {
            let u = check()?;
            if !u.available {
                return Err("You already have the newest version.".into());
            }
            let url = u.file.ok_or("This update doesn't have a file for this computer yet.")?;
            let dir = std::env::temp_dir().join("jace-games-launcher-update");
            let _ = fs::create_dir_all(&dir);
            let file = dir.join(file_for_this_computer());
            emit(&app, "downloading", 0, 0, None);
            download(&app, &url, &file)?;
            emit(&app, "installing", 0, 0, None);
            apply(&file)?;
            emit(&app, "restarting", 0, 0, None);
            std::thread::sleep(Duration::from_millis(600));
            app.exit(0);
            Ok(())
        })();
        if let Err(e) = result {
            emit(&app, "error", 0, 0, Some(e));
        }
    });
}

fn apply(file: &Path) -> Result<(), String> {
    if cfg!(target_os = "windows") {
        // The setup file updates the installed copy (its wizard says "Update").
        Command::new(file).spawn().map_err(|e| format!("Couldn't start the update: {e}"))?;
        return Ok(());
    }
    if cfg!(target_os = "macos") {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let bundle: PathBuf = exe.ancestors().find(|p| p.extension().map(|e| e == "app").unwrap_or(false)).map(|p| p.to_path_buf()).ok_or("Couldn't find the app to update.")?;
        let mount = std::env::temp_dir().join("jace-games-launcher-mount");
        let _ = fs::create_dir_all(&mount);
        let ok = Command::new("hdiutil").arg("attach").arg("-nobrowse").arg("-quiet").arg("-mountpoint").arg(&mount).arg(file).status().map(|s| s.success()).unwrap_or(false);
        if !ok {
            return Err("Couldn't open the update.".into());
        }
        let new_app = fs::read_dir(&mount).ok().and_then(|d| d.flatten().map(|e| e.path()).find(|p| p.extension().map(|e| e == "app").unwrap_or(false)));
        let copied = match &new_app {
            Some(src) => {
                let tmp = bundle.with_extension("app-new");
                let _ = fs::remove_dir_all(&tmp);
                let ok = Command::new("ditto").arg(src).arg(&tmp).status().map(|s| s.success()).unwrap_or(false);
                ok && {
                    let old = bundle.with_extension("app-old");
                    let _ = fs::remove_dir_all(&old);
                    fs::rename(&bundle, &old).is_ok() && fs::rename(&tmp, &bundle).is_ok() && {
                        let _ = fs::remove_dir_all(&old);
                        true
                    }
                }
            }
            None => false,
        };
        let _ = Command::new("hdiutil").arg("detach").arg("-quiet").arg(&mount).status();
        if !copied {
            return Err("Couldn't replace the app. Download the update from game.jace.company instead.".into());
        }
        let _ = Command::new("xattr").args(["-dr", "com.apple.quarantine"]).arg(&bundle).status();
        Command::new("open").arg("-n").arg(&bundle).spawn().map_err(|e| e.to_string())?;
        return Ok(());
    }
    // Linux: replace the AppImage we're running (or the installed one).
    let target = std::env::var_os("APPIMAGE").map(PathBuf::from).ok_or("Updates install by themselves when the launcher runs as its AppImage.")?;
    let tmp = target.with_extension("AppImage.new");
    fs::copy(file, &tmp).map_err(|e| format!("Couldn't save the update: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o755));
    }
    fs::rename(&tmp, &target).map_err(|e| format!("Couldn't replace the launcher: {e}"))?;
    Command::new(&target).spawn().map_err(|e| e.to_string())?;
    Ok(())
}
