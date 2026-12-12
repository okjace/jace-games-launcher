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
use std::time::{Duration, Instant};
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
}

#[derive(Serialize, Clone, Default)]
pub struct Progress {
    pub id: String,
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
        match download(&url, &spec, &dir, &|got, total| emit(Progress { state: "downloading".into(), got, total, ..base.clone() })) {
            Ok(file) => {
                let lower = file.to_string_lossy().to_lowercase();
                let done = |kind: &str, run: Option<PathBuf>| {
                    emit(Progress { state: "done".into(), path: Some(file.to_string_lossy().into()), run: run.map(|r| r.to_string_lossy().into()), kind: Some(kind.into()), ..base.clone() })
                };
                if lower.ends_with(".zip") {
                    emit(Progress { state: "unpacking".into(), ..base.clone() });
                    let to = dir.join(safe_name(&spec.name));
                    match unzip(&file, &to) {
                        Ok(()) => {
                            let _ = fs::remove_file(&file);
                            done("installed", find_program(&to, &spec.name));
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

fn download(url: &str, spec: &Spec, dir: &Path, progress: &dyn Fn(u64, u64)) -> Result<PathBuf, String> {
    fs::create_dir_all(dir).map_err(|e| format!("Couldn't make {}: {e}", dir.display()))?;
    let mut res = ureq::get(url).header("User-Agent", "Jace-Games-Launcher").call().map_err(|e| format!("Download failed: {e}"))?;
    let total: u64 = res.headers().get("content-length").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).unwrap_or(0);
    let name = url.split(['?', '#']).next().unwrap_or("").rsplit('/').next().map(|n| safe_name(&percent_decode(n))).filter(|n| !n.is_empty()).unwrap_or_else(|| safe_name(&spec.name));
    let file = dir.join(&name);
    let part = dir.join(format!("{name}.part"));
    let mut out = fs::File::create(&part).map_err(|e| e.to_string())?;
    // Gameworks versions can be up to 250 GB.
    let mut reader = res.body_mut().with_config().limit(250 * 1024 * 1024 * 1024).reader();
    let mut hasher = <sha2::Sha256 as sha2::Digest>::new();
    let mut buf = vec![0u8; 256 * 1024];
    let (mut got, mut last) = (0u64, Instant::now());
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("Download stopped: {e}"))?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).map_err(|e| format!("Couldn't save it: {e}"))?;
        sha2::Digest::update(&mut hasher, &buf[..n]);
        got += n as u64;
        if last.elapsed() > Duration::from_millis(250) {
            last = Instant::now();
            progress(got, total);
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
    progress(got, got);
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
                file.ends_with(".appimage") || file.ends_with(".x86_64") || file.ends_with(".sh") || is_exec(&p)
            };
            if fits && !skip.iter().any(|s| file.contains(s)) {
                let score = (if !want.is_empty() && stem.contains(&want) { 10 } else { 0 }) - depth * 2;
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
