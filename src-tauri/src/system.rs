//! Starting with the computer, and checking an overlay key before it's saved.

use std::fs;
use std::path::PathBuf;
use std::str::FromStr;

const APP_ID: &str = "company.jace.gameslauncher";

/// The program to start at sign-in (the installed copy, or this one).
fn program() -> Option<PathBuf> {
    if cfg!(target_os = "linux") {
        if let Some(a) = std::env::var_os("APPIMAGE") {
            return Some(PathBuf::from(a));
        }
    }
    let exe = std::env::current_exe().ok()?;
    if cfg!(target_os = "macos") {
        return exe.ancestors().find(|p| p.extension().map(|e| e == "app").unwrap_or(false)).map(|p| p.to_path_buf());
    }
    Some(exe)
}

/// Turns "start when I sign in to the computer" on or off (starts hidden in the tray).
pub fn set_autostart(on: bool) -> Result<(), String> {
    let prog = program().ok_or("Couldn't find the launcher's program.")?;
    let path = prog.to_string_lossy().to_string();
    if cfg!(target_os = "windows") {
        let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
        let mut cmd = std::process::Command::new("reg");
        if on {
            cmd.args(["add", key, "/v", "JaceGamesLauncher", "/t", "REG_SZ", "/d", &format!("\"{path}\" --minimized"), "/f"]);
        } else {
            cmd.args(["delete", key, "/v", "JaceGamesLauncher", "/f"]);
        }
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let ok = cmd.status().map(|s| s.success()).unwrap_or(false);
        return if ok || !on { Ok(()) } else { Err("Couldn't turn on starting with Windows.".into()) };
    }
    if cfg!(target_os = "macos") {
        let file = dirs::home_dir().unwrap_or_default().join("Library/LaunchAgents").join(format!("{APP_ID}.plist"));
        if !on {
            let _ = fs::remove_file(file);
            return Ok(());
        }
        let _ = fs::create_dir_all(file.parent().unwrap());
        let plist = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\"><dict><key>Label</key><string>{APP_ID}</string><key>ProgramArguments</key><array><string>/usr/bin/open</string><string>-g</string><string>{}</string><string>--args</string><string>--minimized</string></array><key>RunAtLoad</key><true/></dict></plist>\n",
            path.replace('&', "&amp;").replace('<', "&lt;")
        );
        return fs::write(file, plist).map_err(|e| e.to_string());
    }
    let file = dirs::config_dir().unwrap_or_default().join("autostart").join(format!("{APP_ID}.desktop"));
    if !on {
        let _ = fs::remove_file(file);
        return Ok(());
    }
    let _ = fs::create_dir_all(file.parent().unwrap());
    fs::write(&file, format!("[Desktop Entry]\nType=Application\nName=Jace Games Launcher\nExec=\"{path}\" --minimized\nIcon={APP_ID}\nX-GNOME-Autostart-enabled=true\n")).map_err(|e| e.to_string())
}

/// Whether a key like "Shift+Tab" or "Ctrl+Alt+O" can be the overlay key.
pub fn shortcut_ok(key: &str) -> bool {
    tauri_plugin_global_shortcut::Shortcut::from_str(key).is_ok()
}
