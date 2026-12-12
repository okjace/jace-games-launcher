//! Downloading store games for you: finds the right file (a direct link, or the newest
//! GitHub release's file for this computer), downloads it with progress, then:
//! - a .zip is unpacked and its game program found, so it can go straight in the library;
//! - an AppImage is made runnable and goes in the library;
//! - an installer (.exe, .msi, .dmg, .pkg) is opened for you;
//! - anything else is shown in its folder.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Each running download's switch: 0 keep going, 1 pause (keeps what's downloaded), 2 cancel.
static CONTROL: Mutex<Option<HashMap<String, Arc<AtomicU8>>>> = Mutex::new(None);
pub fn control(id: &str, action: &str) {
    if let Some(flag) = CONTROL.lock().ok().and_then(|c| c.as_ref().and_then(|m| m.get(id).cloned())) {
        flag.store(if action == "cancel" { 2 } else { 1 }, Ordering::Relaxed);
    } else if action == "cancel" {
        // Paused: nothing is running, so just remove what was downloaded.
        if let Ok(dir) = PAUSED.lock() {
            if let Some(part) = dir.as_ref().and_then(|m| m.get(id)) {
                let _ = fs::remove_file(part);
            }
        }
    }
}
/// Paused downloads' unfinished files (so Cancel can remove them).
static PAUSED: Mutex<Option<HashMap<String, PathBuf>>> = Mutex::new(None);
use tauri::{AppHandle, Emitter};

#[derive(Deserialize, Clone)]
pub struct Spec {
    pub id: String,
    pub name: String,
    /// A direct link to a file (used when it looks like one).
    pub url: Option<String>,
    /// "owner/repo": use the newest release's file for this computer.
    pub github: Option<String>,
    /// Words that file's name must contain (like ["win64", ".zip"]).
    pub assets: Option<Vec<String>>,
    /// Where to send people when there's no file to download.
    pub page: Option<String>,
    /// Uploaded files (Gameworks): the exact size, and the SHA-256 the publisher gave, checked after downloading.
    pub size: Option<u64>,
    pub sha256: Option<String>,
    /// For a zip: the program inside it that starts the game, and a script to run once before the first play.
    #[serde(default)]
    pub start: Option<String>,
    #[serde(default)]
    pub first_run: Option<String>,
}

#[derive(Serialize, Clone, Default)]
pub struct Progress {
    pub id: String,
    /// The first-run script found in the unpacked game (full path).
    pub first_run: Option<String>,
    /// resolving, downloading, unpacking, done, page (opened the download page), error
    pub state: String,
    pub got: u64,
    pub total: u64,
    pub path: Option<String>,
    /// The game's program, when it can go straight in the library.
    pub run: Option<String>,
    /// installed, installer, saved
    pub kind: Option<String>,
    pub error: Option<String>,
    /// Bytes per second right now, and the file's name.
    pub speed: u64,
    pub file: Option<String>,
}

const FILE_TYPES: [&str; 11] = [".zip", ".exe", ".msi", ".dmg", ".pkg", ".appimage", ".deb", ".rpm", ".tar.gz", ".tar.xz", ".7z"];

fn is_file_link(url: &str) -> bool {
    let path = url.split(['?', '#']).next().unwrap_or("").to_lowercase();
    FILE_TYPES.iter().any(|t| path.ends_with(t))
}

/// The file to download, or None (then the download page opens instead).
fn resolve(spec: &Spec) -> Result<Option<String>, String> {
    if let Some(u) = spec.url.as_ref().filter(|u| u.starts_with("https://") && is_file_link(u)) {
        return Ok(Some(u.clone()));
    }
    let (Some(repo), Some(words)) = (&spec.github, &spec.assets) else { return Ok(None) };
    if repo.split('/').count() != 2 || repo.contains("..") {
        return Ok(None);
    }
    let mut res = ureq::get(&format!("https://api.github.com/repos/{repo}/releases/latest"))
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "Jace-Games-Launcher")
        .call()
        .map_err(|e| format!("Couldn't check for the newest version: {e}"))?;
    let v: serde_json::Value = res.body_mut().read_json().map_err(|e| e.to_string())?;
    let assets = v.get("assets").and_then(|a| a.as_array()).cloned().unwrap_or_default();
    // "{arch}" in a name means this computer's chip (Macs come in Apple Silicon and Intel builds).
    let arch = if std::env::consts::ARCH == "aarch64" { "arm64" } else { "x86_64" };
    let words: Vec<String> = words.iter().map(|w| w.to_lowercase().replace("{arch}", arch)).collect();
    Ok(assets.iter().find_map(|a| {
        let name = a.get("name")?.as_str()?.to_lowercase();
        words.iter().all(|w| name.contains(w)).then(|| a.get("browser_download_url")?.as_str().map(String::from))?
    }))
}

fn safe_name(s: &str) -> String {
    let n: String = s.chars().map(|c| if c.is_alphanumeric() || " -_.".contains(c) { c } else { '_' }).collect();
    n.trim().trim_matches('.').chars().take(80).collect::<String>()
}

pub fn start(app: AppHandle, spec: Spec, dir: PathBuf) {
    std::thread::spawn(move || {
        let emit = |p: Progress| {
            let _ = app.emit("download-progress", p);
        };
        let base = Progress { id: spec.id.clone(), ..Default::default() };
        emit(Progress { state: "resolving".into(), ..base.clone() });
        let fail = |e: String| emit(Progress { state: "error".into(), error: Some(e), ..base.clone() });
        let url = match resolve(&spec) {
            Ok(Some(u)) => u,
            Ok(None) => {
                if let Some(page) = &spec.page {
                    let _ = crate::launch::open(page);
                }
                return emit(Progress { state: "page".into(), ..base.clone() });
            }
            Err(e) => return fail(e),
        };
        let flag = Arc::new(AtomicU8::new(0));
        if let Ok(mut c) = CONTROL.lock() {
            c.get_or_insert_with(HashMap::new).insert(spec.id.clone(), flag.clone());
        }
        let result = download(&url, &spec, &dir, &flag, &|got, total, speed, file: &str| emit(Progress { state: "downloading".into(), got, total, speed, file: Some(file.into()), ..base.clone() }));
        if let Ok(mut c) = CONTROL.lock() {
            c.get_or_insert_with(HashMap::new).remove(&spec.id);
        }
        match result {
            Err(e) if e.starts_with("paused:") => {
                let mut parts = e.splitn(4, ':').skip(1);
                let got = parts.next().and_then(|x| x.parse().ok()).unwrap_or(0);
                let total = parts.next().and_then(|x| x.parse().ok()).unwrap_or(0);
                let part = parts.next().unwrap_or("").to_string();
                if let Ok(mut p) = PAUSED.lock() {
                    p.get_or_insert_with(HashMap::new).insert(spec.id.clone(), PathBuf::from(&part));
                }
                return emit(Progress { state: "paused".into(), got, total, ..base.clone() });
            }
            Err(e) if e == "cancelled" => return emit(Progress { state: "cancelled".into(), ..base.clone() }),
            _ => {}
        }
        match result {
            Ok(file) => {
                let lower = file.to_string_lossy().to_lowercase();
                let done = |kind: &str, run: Option<PathBuf>| {
                    emit(Progress { state: "done".into(), path: Some(file.to_string_lossy().into()), run: run.map(|r| r.to_string_lossy().into()), kind: Some(kind.into()), ..base.clone() })
                };
                let tarball = [".tar.gz", ".tgz", ".tar.xz", ".tar.bz2"].iter().any(|t| lower.ends_with(t));
                if lower.ends_with(".zip") || tarball {
                    emit(Progress { state: "unpacking".into(), ..base.clone() });
                    let to = dir.join(safe_name(&spec.name));
                    let unpacked = if tarball { untar(&file, &to) } else { unzip(&file, &to) };
                    match unpacked {
                        Ok(()) => {
                            let _ = fs::remove_file(&file);
                            let run = spec.start.as_deref().and_then(|p| inside(&to, p)).or_else(|| find_program(&to, &spec.name));
                            let first = spec.first_run.as_deref().and_then(|p| inside(&to, p));
                            emit(Progress { state: "done".into(), path: Some(file.to_string_lossy().into()), run: run.map(|r| r.to_string_lossy().into()), first_run: first.map(|r| r.to_string_lossy().into()), kind: Some("installed".into()), ..base.clone() });
                        }
                        Err(e) => fail(format!("Couldn't unpack it: {e}")),
                    }
                } else if lower.ends_with(".appimage") {
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        let _ = fs::set_permissions(&file, fs::Permissions::from_mode(0o755));
                    }
                    done("installed", Some(file.clone()));
                } else if cfg!(target_os = "linux") && lower.ends_with(".exe") && !lower.contains("setup") && !lower.contains("install") {
                    // A Windows game on Linux: it goes in the library and plays with Proton.
                    done("installed", Some(file.clone()));
                } else if [".exe", ".msi", ".dmg", ".pkg"].iter().any(|t| lower.ends_with(t)) {
                    let _ = crate::launch::open(&file.to_string_lossy());
                    done("installer", None);
                } else {
                    let _ = crate::launch::open(&dir.to_string_lossy());
                    done("saved", None);
                }
            }
            Err(e) => fail(e),
        }
    });
}

fn download(url: &str, spec: &Spec, dir: &Path, flag: &AtomicU8, progress: &dyn Fn(u64, u64, u64, &str)) -> Result<PathBuf, String> {
    fs::create_dir_all(dir).map_err(|e| format!("Couldn't make {}: {e}", dir.display()))?;
    let name = url.split(['?', '#']).next().unwrap_or("").rsplit('/').next().map(|n| safe_name(&percent_decode(n))).filter(|n| !n.is_empty()).unwrap_or_else(|| safe_name(&spec.name));
    let file = dir.join(&name);
    let part = dir.join(format!("{name}.part"));
    // Resume a paused download: ask only for the rest.
    let have = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    let mut req = ureq::get(url).header("User-Agent", "Jace-Games-Launcher");
    if have > 0 {
        req = req.header("Range", &format!("bytes={have}-"));
    }
    let mut res = req.call().map_err(|e| format!("Download failed: {e}"))?;
    let resumed = have > 0 && res.status().as_u16() == 206;
    let rest: u64 = res.headers().get("content-length").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).unwrap_or(0);
    let total = if rest > 0 { rest + if resumed { have } else { 0 } } else { 0 };
    let mut hasher = <sha2::Sha256 as sha2::Digest>::new();
    let mut out = if resumed {
        // The hash covers the whole file, so read what's already here first.
        let mut old = fs::File::open(&part).map_err(|e| e.to_string())?;
        let mut b = vec![0u8; 1024 * 1024];
        loop {
            let n = old.read(&mut b).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            sha2::Digest::update(&mut hasher, &b[..n]);
        }
        fs::OpenOptions::new().append(true).open(&part).map_err(|e| e.to_string())?
    } else {
        fs::File::create(&part).map_err(|e| e.to_string())?
    };
    // Gameworks versions can be up to 250 GB.
    let mut reader = res.body_mut().with_config().limit(250 * 1024 * 1024 * 1024).reader();
    let mut buf = vec![0u8; 256 * 1024];
    let (mut got, mut last) = (if resumed { have } else { 0 }, Instant::now());
    let (mut win_start, mut win_bytes, mut speed) = (Instant::now(), 0u64, 0u64);
    loop {
        match flag.load(Ordering::Relaxed) {
            1 => {
                let _ = out.flush();
                return Err(format!("paused:{got}:{total}:{}", part.display()));
            }
            2 => {
                drop(out);
                let _ = fs::remove_file(&part);
                return Err("cancelled".into());
            }
            _ => {}
        }
        let n = reader.read(&mut buf).map_err(|e| format!("Download stopped: {e}"))?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).map_err(|e| format!("Couldn't save it: {e}"))?;
        sha2::Digest::update(&mut hasher, &buf[..n]);
        got += n as u64;
        win_bytes += n as u64;
        if win_start.elapsed() >= Duration::from_secs(1) {
            speed = (win_bytes as f64 / win_start.elapsed().as_secs_f64()) as u64;
            (win_start, win_bytes) = (Instant::now(), 0);
        }
        if last.elapsed() > Duration::from_millis(500) {
            last = Instant::now();
            progress(got, total, speed, &name);
        }
    }
    out.flush().map_err(|e| e.to_string())?;
    drop(out);
    // A broken or swapped file never gets opened.
    let bad = |why: &str| {
        let _ = fs::remove_file(&part);
        Err(format!("The download {why}, so it was deleted. Try again."))
    };
    if spec.size.is_some_and(|s| s != got) {
        return bad("didn't arrive whole");
    }
    if let Some(want) = spec.sha256.as_deref().filter(|h| h.len() == 64) {
        let have: String = sha2::Digest::finalize(hasher).iter().map(|b| format!("{b:02x}")).collect();
        if !have.eq_ignore_ascii_case(want) {
            return bad("didn't match the file the developer uploaded");
        }
    }
    let _ = fs::remove_file(&file);
    fs::rename(&part, &file).map_err(|e| e.to_string())?;
    progress(got, got, 0, &name);
    Ok(file)
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = vec![];
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn unzip(file: &Path, to: &Path) -> Result<(), String> {
    let mut zip = zip::ZipArchive::new(fs::File::open(file).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| e.to_string())?;
        // Never outside the game's folder ("zip slip").
        let Some(rel) = entry.enclosed_name() else { continue };
        let dest = to.join(rel);
        if entry.is_dir() {
            fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
            continue;
        }
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut out = fs::File::create(&dest).map_err(|e| e.to_string())?;
        std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        if let Some(mode) = entry.unix_mode() {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&dest, fs::Permissions::from_mode(mode & 0o777));
        }
    }
    Ok(())
}

/// The game's program in an unpacked folder: the best-matching .exe (Windows), .app (Mac),
/// or AppImage/runnable file (Linux), skipping uninstallers and helpers.
/// A file inside the unpacked game (the publisher's path), made runnable. Nothing outside the folder.
fn inside(dir: &Path, rel: &str) -> Option<PathBuf> {
    let root = fs::canonicalize(dir).ok()?;
    // Zips often have one top folder: try the path as given, then inside that folder.
    let mut tries = vec![root.join(rel)];
    if let Ok(mut e) = fs::read_dir(&root) {
        if let (Some(Ok(only)), None) = (e.next(), e.next()) {
            if only.path().is_dir() {
                tries.push(only.path().join(rel));
            }
        }
    }
    let p = tries.into_iter().filter_map(|p| fs::canonicalize(p).ok()).find(|p| p.starts_with(&root) && p.exists())?;
    #[cfg(unix)]
    if p.is_file() {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&p, fs::Permissions::from_mode(0o755));
    }
    Some(p)
}

/// .tar.gz / .tar.xz with the system's tar (on Linux, macOS and Windows 10+).
fn untar(file: &Path, to: &Path) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|e| e.to_string())?;
    let out = std::process::Command::new("tar").arg("-xf").arg(file).arg("-C").arg(to).output().map_err(|e| format!("tar: {e}"))?;
    if out.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&out.stderr).trim().to_string()) }
}

/// Deletes a store game's files: only things inside the downloads folder, never anything else.
pub fn delete_files(target: &Path, downloads: &Path) -> Result<(), String> {
    let dl = fs::canonicalize(downloads).map_err(|_| "Your downloads folder wasn't found.".to_string())?;
    let t = fs::canonicalize(target).map_err(|_| "The game's files are already gone.".to_string())?;
    let rel = t.strip_prefix(&dl).map_err(|_| "This game isn't in your downloads folder, so the launcher won't delete it.".to_string())?;
    // The game's own top folder inside downloads (or the single file, like an AppImage).
    let first = rel.components().next().ok_or("That's the downloads folder itself.")?;
    let what = dl.join(first);
    if what.is_dir() { fs::remove_dir_all(&what) } else { fs::remove_file(&what) }.map_err(|e| format!("Couldn't delete it: {e}"))
}

fn find_program(dir: &Path, name: &str) -> Option<PathBuf> {
    let want: String = name.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
    let skip = ["unins", "setup", "crash", "redist", "update", "helper", "server"];
    let mut found: Vec<(i32, PathBuf)> = vec![];
    let mut stack = vec![(dir.to_path_buf(), 0)];
    while let Some((d, depth)) = stack.pop() {
        let Ok(entries) = fs::read_dir(&d) else { continue };
        for e in entries.flatten() {
            let p = e.path();
            let file = p.file_name().map(|f| f.to_string_lossy().to_lowercase()).unwrap_or_default();
            let stem: String = file.chars().filter(|c| c.is_alphanumeric()).collect();
            let fits = if cfg!(target_os = "windows") {
                file.ends_with(".exe")
            } else if cfg!(target_os = "macos") {
                file.ends_with(".app") && p.is_dir()
            } else {
                // Windows .exe files count too (they play with Proton), but Linux programs win.
                file.ends_with(".appimage") || file.ends_with(".x86_64") || file.ends_with(".sh") || file.ends_with(".exe") || is_exec(&p)
            };
            let windows_on_linux = cfg!(target_os = "linux") && file.ends_with(".exe");
            if fits && !skip.iter().any(|s| file.contains(s)) {
                // Start scripts (run_game.sh, start.sh) set things up the game needs, so they win.
                let script = if file.starts_with("run_game") || file == "start.sh" { 12 } else { 0 };
                let score = (if !want.is_empty() && stem.contains(&want) { 10 } else { 0 }) + script - depth * 2 - if windows_on_linux { 30 } else { 0 };
                found.push((score, p.clone()));
                if cfg!(target_os = "macos") {
                    continue;
                }
            }
            if p.is_dir() && depth < 4 {
                stack.push((p, depth + 1));
            }
        }
    }
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found.into_iter().next().map(|(_, p)| p)
}

fn is_exec(p: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(m) = fs::metadata(p) {
            return m.is_file() && m.permissions().mode() & 0o111 != 0 && !p.to_string_lossy().ends_with(".so");
        }
    }
    let _ = p;
    false
}

/// Where downloads go: the setting, or Downloads/Jace Games.
pub fn default_dir() -> PathBuf {
    dirs::download_dir().unwrap_or_else(|| dirs::home_dir().unwrap_or_default().join("Downloads")).join("Jace Games")
}
