//! The setup wizard's work: the one downloaded file installs itself (like Jace Launcher).
//!
//! - Windows: the setup .exe copies itself to %LOCALAPPDATA%\Programs\Jace Games Launcher,
//!   adds Start menu and desktop shortcuts, and registers itself under Settings → Apps
//!   (per user, no admin needed). "Uninstall" there runs it with --uninstall.
//! - Linux: the AppImage copies itself to ~/Applications and adds a menu entry and a
//!   desktop shortcut.
//! - macOS: the app copies itself into Applications (and clears the "downloaded" flag).

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

pub const APP_NAME: &str = "Jace Games Launcher";
const APP_ID: &str = "company.jace.gameslauncher";

#[derive(Serialize)]
pub struct SetupState {
    /// Show the setup wizard (this copy isn't the installed one).
    pub needed: bool,
    /// An older version is already installed (the wizard says "Update").
    pub upgrade: bool,
    /// Started with --uninstall (Windows: from Settings → Apps).
    pub uninstall: bool,
    pub default_dir: String,
    pub os: String,
    pub version: String,
    pub options: Vec<(String, String, bool)>,
}

fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_default()
}

pub fn os() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

/// The file (or .app) that's running now, that the installer copies.
fn running() -> Option<PathBuf> {
    if cfg!(target_os = "linux") {
        return std::env::var_os("APPIMAGE").map(PathBuf::from);
    }
    let exe = std::env::current_exe().ok()?;
    if cfg!(target_os = "macos") {
        // …/Jace Games Launcher.app/Contents/MacOS/jace-games-launcher
        return exe.ancestors().find(|p| p.extension().map(|e| e == "app").unwrap_or(false)).map(|p| p.to_path_buf());
    }
    Some(exe)
}

pub fn default_dir() -> PathBuf {
    match os() {
        "windows" => std::env::var("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|_| home().join("AppData/Local")).join("Programs").join(APP_NAME),
        "macos" => {
            let system = PathBuf::from("/Applications");
            // /Applications if we may write there, else ~/Applications.
            if fs::metadata(&system).map(|m| !m.permissions().readonly()).unwrap_or(false) && can_write(&system) {
                system
            } else {
                home().join("Applications")
            }
        }
        _ => home().join("Applications"),
    }
}

fn can_write(dir: &Path) -> bool {
    let probe = dir.join(".jgl-write-test");
    let ok = fs::write(&probe, b"").is_ok();
    let _ = fs::remove_file(probe);
    ok
}

fn installed_file(dir: &Path) -> PathBuf {
    match os() {
        "windows" => dir.join("JaceGamesLauncher.exe"),
        "macos" => dir.join(format!("{APP_NAME}.app")),
        _ => dir.join("JaceGamesLauncher.AppImage"),
    }
}

/// Where it's installed (remembered in the app's config folder).
fn record_file() -> PathBuf {
    dirs::config_dir().unwrap_or_else(std::env::temp_dir).join(APP_ID).join("install.json")
}
fn installed_dir() -> Option<PathBuf> {
    let text = fs::read_to_string(record_file()).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    v.get("dir").and_then(|d| d.as_str()).map(PathBuf::from)
}

/// This is the installed copy (not a downloaded file being run before installing).
pub fn is_installed_copy() -> bool {
    match (running(), installed_dir()) {
        (Some(r), Some(d)) => same(&r, &installed_file(&d)),
        _ => false,
    }
}

pub fn state(uninstall: bool) -> SetupState {
    let run = running();
    let dir = installed_dir();
    // Dev builds skip the wizard (unless JGL_SETUP=1), and so does a copy with nothing to install.
    let forced = std::env::var("JGL_SETUP").map(|v| v == "1").unwrap_or(false);
    let needed = forced
        || (!cfg!(debug_assertions)
            && match (&run, &dir) {
                (None, _) => false,
                (Some(r), Some(d)) => !same(r, &installed_file(d)),
                (Some(r), None) => {
                    // macOS: already in an Applications folder counts as installed.
                    !(os() == "macos" && r.parent().map(|p| p.ends_with("Applications")).unwrap_or(false))
                }
            });
    let options: Vec<(&str, &str, bool)> = match os() {
        "windows" => vec![("menu", "Add to the Start menu", true), ("desktop", "Create a desktop shortcut", true)],
        "macos" => vec![],
        _ => vec![("menu", "Add to the applications menu", true), ("desktop", "Create a desktop shortcut", true)],
    };
    SetupState {
        needed,
        upgrade: dir.as_ref().map(|d| installed_file(d).exists()).unwrap_or(false),
        uninstall,
        default_dir: dir.unwrap_or_else(default_dir).to_string_lossy().into(),
        os: os().into(),
        version: env!("CARGO_PKG_VERSION").into(),
        options: options.into_iter().map(|(a, b, c)| (a.into(), b.into(), c)).collect(),
    }
}

fn same(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => a == b,
    }
}

fn run_ps(script: &str) -> Result<(), String> {
    let mut cmd = Command::new("powershell");
    cmd.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script]);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // no console window
    }
    let out = cmd.output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// Installs (or updates) into `dir`. Returns the installed program to start.
pub fn install(dir: &str, menu: bool, desktop: bool) -> Result<String, String> {
    let dir = PathBuf::from(dir);
    let from = running().ok_or("Nothing to install from.")?;
    fs::create_dir_all(&dir).map_err(|e| format!("Couldn't make {}: {e}", dir.display()))?;
    let to = installed_file(&dir);
    if !same(&from, &to) {
        match os() {
            "macos" => {
                let _ = fs::remove_dir_all(&to);
                let ok = Command::new("ditto").arg(&from).arg(&to).status().map(|s| s.success()).unwrap_or(false);
                if !ok {
                    return Err(format!("Couldn't copy the app to {}.", dir.display()));
                }
                // So macOS doesn't keep asking about a "downloaded" app.
                let _ = Command::new("xattr").args(["-dr", "com.apple.quarantine"]).arg(&to).status();
            }
            _ => {
                // Windows can't overwrite a running exe, but it can rename it out of the way.
                if to.exists() {
                    let old = to.with_extension("old");
                    let _ = fs::remove_file(&old);
                    let _ = fs::rename(&to, &old);
                }
                fs::copy(&from, &to).map_err(|e| format!("Couldn't copy to {}: {e}", to.display()))?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = fs::set_permissions(&to, fs::Permissions::from_mode(0o755));
                }
            }
        }
    }
    let exe = to.to_string_lossy().to_string();
    match os() {
        "windows" => {
            let q = |p: &str| p.replace('\'', "''");
            let mut script = String::from("$w = New-Object -ComObject WScript.Shell;");
            let mut add = |lnk: String| {
                script += &format!("$s = $w.CreateShortcut('{}'); $s.TargetPath = '{}'; $s.WorkingDirectory = '{}'; $s.IconLocation = '{},0'; $s.Save();", q(&lnk), q(&exe), q(&dir.to_string_lossy()), q(&exe));
            };
            if menu {
                add(format!("$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\\{APP_NAME}.lnk").replace("$env:APPDATA", &std::env::var("APPDATA").unwrap_or_default()));
            }
            if desktop {
                add(dirs::desktop_dir().unwrap_or_else(|| home().join("Desktop")).join(format!("{APP_NAME}.lnk")).to_string_lossy().into());
            }
            let key = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\JaceGamesLauncher";
            script += &format!(
                "New-Item -Path '{key}' -Force | Out-Null; $k = '{key}';\
                 Set-ItemProperty $k DisplayName '{APP_NAME}'; Set-ItemProperty $k DisplayVersion '{v}'; Set-ItemProperty $k Publisher 'Jace';\
                 Set-ItemProperty $k DisplayIcon '{e}'; Set-ItemProperty $k InstallLocation '{d}'; Set-ItemProperty $k UninstallString '\"{e}\" --uninstall';\
                 Set-ItemProperty $k URLInfoAbout 'https://game.jace.company'; Set-ItemProperty $k NoModify 1 -Type DWord; Set-ItemProperty $k NoRepair 1 -Type DWord;",
                v = env!("CARGO_PKG_VERSION"),
                e = q(&exe),
                d = q(&dir.to_string_lossy()),
            );
            run_ps(&script).map_err(|e| format!("Installed, but couldn't add the shortcuts: {e}"))?;
        }
        "linux" => {
            let data = dirs::data_dir().unwrap_or_else(|| home().join(".local/share"));
            let icon = data.join("icons/hicolor/256x256/apps").join(format!("{APP_ID}.png"));
            let _ = fs::create_dir_all(icon.parent().unwrap());
            let _ = fs::write(&icon, include_bytes!("../icons/128x128@2x.png"));
            let entry = format!(
                "[Desktop Entry]\nType=Application\nName={APP_NAME}\nComment=Every game in one launcher\nExec=\"{exe}\" %U\nIcon={APP_ID}\nTerminal=false\nCategories=Game;\nStartupWMClass=jace-games-launcher\n"
            );
            if menu {
                let f = data.join("applications").join(format!("{APP_ID}.desktop"));
                let _ = fs::create_dir_all(f.parent().unwrap());
                fs::write(&f, &entry).map_err(|e| e.to_string())?;
            }
            if desktop {
                if let Some(d) = dirs::desktop_dir() {
                    let f = d.join(format!("{APP_ID}.desktop"));
                    if fs::write(&f, &entry).is_ok() {
                        #[cfg(unix)]
                        {
                            use std::os::unix::fs::PermissionsExt;
                            let _ = fs::set_permissions(&f, fs::Permissions::from_mode(0o755));
                        }
                        let _ = Command::new("gio").args(["set"]).arg(&f).args(["metadata::trusted", "true"]).status();
                    }
                }
            }
        }
        _ => {}
    }
    let rec = record_file();
    let _ = fs::create_dir_all(rec.parent().unwrap());
    let _ = fs::write(rec, serde_json::json!({ "dir": dir, "version": env!("CARGO_PKG_VERSION") }).to_string());
    Ok(exe)
}

/// Starts the installed copy (this one then quits).
pub fn start_installed(path: &str) -> Result<(), String> {
    let r = if os() == "macos" { Command::new("open").arg("-n").arg(path).spawn() } else { Command::new(path).spawn() };
    r.map(|_| ()).map_err(|e| e.to_string())
}

/// Removes the app, its shortcuts and its Settings → Apps entry (Windows), or the menu
/// entries (Linux). Games and their saves are never touched.
pub fn uninstall(remove_library: bool) -> Result<(), String> {
    let dir = installed_dir().or_else(|| running().and_then(|r| r.parent().map(|p| p.to_path_buf())));
    match os() {
        "windows" => {
            let desk = dirs::desktop_dir().unwrap_or_default().join(format!("{APP_NAME}.lnk"));
            let menu = PathBuf::from(std::env::var("APPDATA").unwrap_or_default()).join(format!("Microsoft/Windows/Start Menu/Programs/{APP_NAME}.lnk"));
            let _ = fs::remove_file(desk);
            let _ = fs::remove_file(menu);
            let _ = run_ps("Remove-Item -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\JaceGamesLauncher' -Force -ErrorAction SilentlyContinue");
            if let Some(d) = &dir {
                // The running exe can't delete itself: a short-lived cmd does it after we quit.
                let mut cmd = Command::new("cmd");
                cmd.args(["/C", &format!("ping 127.0.0.1 -n 3 > nul & rmdir /s /q \"{}\"", d.display())]);
                #[cfg(target_os = "windows")]
                {
                    use std::os::windows::process::CommandExt;
                    cmd.creation_flags(0x0800_0000);
                }
                let _ = cmd.spawn();
            }
        }
        "linux" => {
            let data = dirs::data_dir().unwrap_or_default();
            let _ = fs::remove_file(data.join("applications").join(format!("{APP_ID}.desktop")));
            let _ = fs::remove_file(data.join("icons/hicolor/256x256/apps").join(format!("{APP_ID}.png")));
            if let Some(d) = dirs::desktop_dir() {
                let _ = fs::remove_file(d.join(format!("{APP_ID}.desktop")));
            }
            if let Some(d) = &dir {
                let _ = fs::remove_file(installed_file(d));
            }
        }
        _ => {
            if let Some(d) = &dir {
                let _ = fs::remove_dir_all(installed_file(d));
            }
        }
    }
    let _ = fs::remove_file(record_file());
    if remove_library {
        if let Some(d) = dirs::data_dir() {
            let _ = fs::remove_dir_all(d.join(APP_ID));
        }
    }
    Ok(())
}
