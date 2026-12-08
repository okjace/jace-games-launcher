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
            Ok(false)
        }
        Kind::Link => {
            open(&game.target)?;
            Ok(false)
        }
        // Web games open in a launcher window (the page does that).
        Kind::Web => Ok(false),
    }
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
