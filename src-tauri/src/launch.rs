//! Starting games, and counting playtime for the ones the launcher started.

use crate::library::{Game, Kind};
use std::process::{Command, Stdio};
use std::time::Instant;

/// How a program starts on this system (an .app on macOS, a .desktop file on Linux, anything else directly).
fn command_for(game: &Game) -> Command {
    let path = std::path::Path::new(&game.target);
    let mut cmd;
    if cfg!(target_os = "macos") && game.target.ends_with(".app") {
        // -W waits until the app quits, so playtime can be counted.
        cmd = Command::new("open");
        cmd.arg("-W").arg("-a").arg(&game.target);
        if !game.args.is_empty() {
            cmd.arg("--args").args(&game.args);
        }
    } else if cfg!(target_os = "linux") && game.target.ends_with(".desktop") {
        cmd = Command::new("gio");
        cmd.arg("launch").arg(&game.target).args(&game.args);
    } else {
        cmd = Command::new(&game.target);
        cmd.args(&game.args);
    }
    let dir = game.cwd.clone().map(std::path::PathBuf::from).or_else(|| path.parent().map(|p| p.to_path_buf()));
    if let Some(d) = dir.filter(|d| d.is_dir()) {
        cmd.current_dir(d);
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // Its own process group, so it keeps running if the launcher closes.
        cmd.creation_flags(0x0000_0200);
    }
    cmd
}

/// Starts a game. Programs report back when they close (Some(seconds) through `done`);
/// Steam games and links can't be followed, so they don't.
pub fn start(game: &Game, done: impl FnOnce(u64) + Send + 'static) -> Result<bool, String> {
    match game.kind {
        Kind::App => {
            let mut child = command_for(game).spawn().map_err(|e| format!("Couldn't start {}: {e}", game.name))?;
            let started = Instant::now();
            std::thread::spawn(move || {
                let _ = child.wait();
                done(started.elapsed().as_secs());
            });
            Ok(true)
        }
        Kind::Steam => {
            open(&format!("steam://rungameid/{}", game.target))?;
            // Follow it if we can spot it running from its folder (for the overlay key and playtime).
            match game.cwd.clone().filter(|c| std::path::Path::new(c).is_dir()) {
                Some(folder) => {
                    std::thread::spawn(move || follow_folder(&folder, done));
                    Ok(true)
                }
                None => Ok(false),
            }
        }
        Kind::Link => {
            open(&game.target)?;
            Ok(false)
        }
        // Web games open in a launcher window (the page does that).
        Kind::Web => Ok(false),
    }
}

/// Waits (up to 2 minutes) for a process running from `folder` (its program, or for Proton
/// games its command line), then until it and any others from there have closed.
fn follow_folder(folder: &str, done: impl FnOnce(u64)) {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let folder = std::fs::canonicalize(folder).map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|_| folder.to_string());
    let Ok(mut sys) = System::new() else { return done(0) };
    let refresh = ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet).with_cmd(UpdateKind::OnlyIfNotSet);
    let running = |sys: &mut System| {
        sys.refresh_processes_specifics(ProcessesToUpdate::All, true, refresh);
        sys.processes().values().any(|p| {
            p.exe().map(|e| e.to_string_lossy().starts_with(&folder)).unwrap_or(false) || p.cmd().iter().any(|a| a.to_string_lossy().contains(&folder))
        })
    };
    let waited = Instant::now();
    while !running(&mut sys) {
        if waited.elapsed().as_secs() > 120 {
            return done(0);
        }
        std::thread::sleep(std::time::Duration::from_secs(2));
    }
    let started = Instant::now();
    // Still running? (checked every few seconds; a short gap between processes, like a game's
    // launcher handing over to the game, doesn't count as closing)
    let mut gone = 0;
    while gone < 3 {
        std::thread::sleep(std::time::Duration::from_secs(3));
        gone = if running(&mut sys) { 0 } else { gone + 1 };
    }
    done(started.elapsed().as_secs().saturating_sub(9));
}

/// Opens a link with whatever handles it (Steam, another launcher, the browser).
pub fn open(target: &str) -> Result<(), String> {
    let status = if cfg!(target_os = "windows") {
        Command::new("cmd").args(["/C", "start", "", target]).stdout(Stdio::null()).stderr(Stdio::null()).spawn()
    } else if cfg!(target_os = "macos") {
        Command::new("open").arg(target).spawn()
    } else {
        Command::new("xdg-open").arg(target).stdout(Stdio::null()).stderr(Stdio::null()).spawn()
    };
    status.map(|_| ()).map_err(|e| format!("Couldn't open {target}: {e}"))
}
