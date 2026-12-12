//! When you open a different copy of the launcher (a newer download, say) while another is
//! running, the new one takes over: the old one is closed first. Opening the same copy again
//! just brings the running one to the front (the single-instance plugin).

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

#[derive(Serialize, Deserialize)]
struct Running {
    pid: u32,
    version: String,
    program: String,
}

fn file() -> PathBuf {
    dirs::config_dir().unwrap_or_else(std::env::temp_dir).join("company.jace.gameslauncher").join("running.json")
}

/// This copy: the AppImage (Linux), the .app (macOS) or the .exe.
fn program() -> String {
    if let Some(a) = std::env::var_os("APPIMAGE") {
        return PathBuf::from(a).to_string_lossy().into();
    }
    let exe = std::env::current_exe().unwrap_or_default();
    exe.ancestors().find(|p| p.extension().map(|e| e == "app").unwrap_or(false)).map(|p| p.to_path_buf()).unwrap_or(exe).to_string_lossy().into()
}

fn newer_or_same(a: &str, b: &str) -> bool {
    let p = |s: &str| s.split('.').map(|x| x.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    p(a) >= p(b)
}

fn alive(pid: u32) -> bool {
    if cfg!(windows) {
        std::process::Command::new("tasklist").args(["/FI", &format!("PID eq {pid}"), "/NH"]).output().map(|o| String::from_utf8_lossy(&o.stdout).contains(&pid.to_string())).unwrap_or(false)
    } else {
        std::process::Command::new("kill").args(["-0", &pid.to_string()]).stderr(std::process::Stdio::null()).status().map(|s| s.success()).unwrap_or(false)
    }
}

fn stop(pid: u32) {
    let _ = if cfg!(windows) {
        std::process::Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]).status()
    } else {
        std::process::Command::new("kill").args(["-TERM", &pid.to_string()]).stderr(std::process::Stdio::null()).status()
    };
}

/// Runs first thing: closes an older or different copy that's running, then records this one.
pub fn take_over() {
    let me = Running { pid: std::process::id(), version: env!("CARGO_PKG_VERSION").into(), program: program() };
    let path = file();
    if let Some(old) = fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str::<Running>(&t).ok()) {
        let different = old.program != me.program && newer_or_same(&me.version, &old.version);
        if old.pid != me.pid && different && alive(old.pid) {
            stop(old.pid);
            let started = Instant::now();
            while alive(old.pid) && started.elapsed() < Duration::from_secs(5) {
                std::thread::sleep(Duration::from_millis(150));
            }
        }
    }
    let _ = fs::create_dir_all(path.parent().unwrap());
    let _ = fs::write(&path, serde_json::to_string(&me).unwrap_or_default());
}

/// The command that opens the overlay (for a keyboard shortcut in the system's settings).
pub fn overlay_command() -> String {
    let p = program();
    if cfg!(target_os = "macos") {
        format!("open -a \"{p}\" --args --overlay")
    } else {
        format!("\"{p}\" --overlay")
    }
}
