//! Starting games, and counting playtime for the ones the launcher started.

use crate::library::{Game, Kind};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::Instant;

/// Extra environment for the next game started (the achievements play key).
static NEXT_ENV: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());
pub fn set_next_env(env: Vec<(String, String)>) {
    if let Ok(mut e) = NEXT_ENV.lock() {
        *e = env;
    }
}

/// What's running now, so the overlay can close it: the program's process, or the game's folder.
static RUNNING: Mutex<(Option<u32>, Option<String>)> = Mutex::new((None, None));
/// Whether what's running is a Steam game (closing it quits Steam too).
static STEAM_GAME: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Closes the running game (asks nicely first, then forces it after 4 seconds), with anything it started.
pub fn close_running() -> Result<(), String> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, Signal, System, UpdateKind};
    let (pid, folder) = RUNNING.lock().map(|r| r.clone()).unwrap_or_default();
    if pid.is_none() && folder.is_none() {
        return Err("The launcher can't close this game. Close it from the game itself.".into());
    }
    let mut sys = System::new().map_err(|_| "Couldn't look at running programs.".to_string())?;
    let pick = |sys: &mut System| -> Vec<sysinfo::Pid> {
        sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet).with_cmd(UpdateKind::OnlyIfNotSet));
        let mut ids: Vec<sysinfo::Pid> = vec![];
        if let Some(p) = pid {
            ids.push(sysinfo::Pid::from_u32(p));
        }
        if let Some(f) = &folder {
            for (id, p) in sys.processes() {
                if p.exe().map(|e| e.to_string_lossy().starts_with(f.as_str())).unwrap_or(false) || p.cmd().iter().any(|a| a.to_string_lossy().contains(f.as_str())) {
                    ids.push(*id);
                }
            }
        }
        // And everything those started.
        loop {
            let more: Vec<_> = sys.processes().iter().filter(|(id, p)| !ids.contains(id) && p.parent().is_some_and(|pp| ids.contains(&pp))).map(|(id, _)| *id).collect();
            if more.is_empty() {
                break ids;
            }
            ids.extend(more);
        }
    };
    let ids = pick(&mut sys);
    let steam = STEAM_GAME.swap(false, std::sync::atomic::Ordering::SeqCst);
    for id in &ids {
        if let Some(p) = sys.process(*id) {
            if p.kill_with(Signal::Term).is_none() {
                p.kill();
            }
        }
    }
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(4));
        if let Ok(mut sys) = System::new() {
            sys.refresh_processes(ProcessesToUpdate::All, true);
            for id in ids {
                if let Some(p) = sys.process(id) {
                    p.kill();
                }
            }
        }
        // A Steam game: quit Steam as well, once the game is gone.
        if steam {
            crate::steam::shutdown();
        }
    });
    Ok(())
}
fn set_running(pid: Option<u32>, folder: Option<String>) {
    if pid.is_none() && folder.is_none() {
        STEAM_GAME.store(false, std::sync::atomic::Ordering::SeqCst);
    }
    if let Ok(mut r) = RUNNING.lock() {
        *r = (pid, folder);
    }
}

/// How a program starts on this system (an .app on macOS, a .desktop file on Linux, anything else directly).
fn command_for(game: &Game) -> Command {
    let mut cmd = command_base(game);
    if let Ok(mut e) = NEXT_ENV.lock() {
        for (k, v) in e.drain(..) {
            cmd.env(k, v);
        }
    }
    cmd
}
/// The launcher runs as an AppImage, which points LD_LIBRARY_PATH and friends at its own bundled
/// libraries. Games must not get those: an older bundled library broke /bin/sh, so start scripts
/// like SuperTuxKart's run_game.sh died before the game opened. Games get the system's own setup.
pub fn clean_env(cmd: &mut Command) {
    let Some(appdir) = std::env::var_os("APPDIR").map(|a| a.to_string_lossy().to_string()).filter(|a| !a.is_empty()) else { return };
    for (k, v) in std::env::vars_os() {
        let (k, v) = (k.to_string_lossy().to_string(), v.to_string_lossy().to_string());
        let ours = ["LD_LIBRARY_PATH", "LD_PRELOAD", "PYTHONHOME", "PYTHONPATH", "PYTHONDONTWRITEBYTECODE", "PERLLIB", "APPDIR", "APPIMAGE", "ARGV0", "OWD", "GTK_THEME", "GDK_BACKEND", "GIO_LAUNCHED_DESKTOP_FILE", "GIO_LAUNCHED_DESKTOP_FILE_PID"].contains(&k.as_str())
            || k.starts_with("GST_")
            || k.starts_with("GTK_")
            || k.starts_with("GDK_PIXBUF")
            || k == "GIO_MODULE_DIR"
            || k.starts_with("QT_PLUGIN")
            || k.starts_with("WEBKIT_");
        if ours {
            cmd.env_remove(&k);
        } else if v.contains(&appdir) {
            // Lists like PATH and XDG_DATA_DIRS: keep the system's entries only.
            let kept: Vec<&str> = v.split(':').filter(|p| !p.is_empty() && !p.contains(&appdir)).collect();
            if kept.is_empty() { cmd.env_remove(&k) } else { cmd.env(&k, kept.join(":")) };
        }
    }
}

fn command_base(game: &Game) -> Command {
    let path = std::path::Path::new(&game.target);
    let mut cmd;
    if cfg!(target_os = "macos") && game.target.ends_with(".app") {
        // -W waits until the app quits, so playtime can be counted.
        cmd = Command::new("open");
        cmd.arg("-W").arg("-a").arg(&game.target);
        if !game.args.is_empty() {
            cmd.arg("--args").args(&game.args);
        }
    } else if let Some(p) = proton_for(game) {
        let data = crate::proton::DATA.get().cloned().unwrap_or_else(std::env::temp_dir);
        cmd = crate::proton::command(&p, &game.target, &game.id, &data);
        cmd.args(&game.args);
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
    clean_env(&mut cmd);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // Its own process group, so it keeps running if the launcher closes.
        cmd.creation_flags(0x0000_0200);
    }
    cmd
}

/// On Linux, a Windows program runs with Proton (if one is installed and it isn't turned off).
fn proton_for(game: &Game) -> Option<crate::proton::Proton> {
    if !cfg!(target_os = "linux") || !crate::proton::is_windows_program(&game.target) {
        return None;
    }
    crate::proton::pick(game.proton.as_deref())
}

/// Starts a game. Programs report back when they close (Some(seconds) through `done`);
/// Steam games and links can't be followed, so they don't.
pub fn start(game: &Game, done: impl FnOnce(u64) + Send + 'static) -> Result<bool, String> {
    if cfg!(target_os = "linux") && game.kind == Kind::App && crate::proton::is_windows_program(&game.target) && proton_for(game).is_none() {
        return Err(if game.proton.as_deref() == Some("off") {
            format!("{} is a Windows game and Proton is turned off for it (Game settings).", game.name)
        } else {
            format!("{} is a Windows game. To play it here, install Proton in Steam (Library → Tools → Proton Experimental), then press Play again.", game.name)
        });
    }
    match game.kind {
        Kind::App if game.first_run.is_some() => {
            // Run the first-run script (and wait for it), then the game.
            let script = std::path::PathBuf::from(game.first_run.clone().unwrap_or_default());
            let game = game.clone();
            std::thread::spawn(move || {
                let mut cmd = if script.extension().is_some_and(|e| e == "bat" || e == "cmd") {
                    let mut c = Command::new("cmd");
                    c.args(["/C"]).arg(&script);
                    c
                } else if script.extension().is_some_and(|e| e == "ps1") {
                    let mut c = Command::new("powershell");
                    c.args(["-ExecutionPolicy", "Bypass", "-File"]).arg(&script);
                    c
                } else {
                    Command::new(&script)
                };
                if let Some(d) = script.parent() {
                    cmd.current_dir(d);
                }
                clean_env(&mut cmd);
                let _ = cmd.stdout(Stdio::null()).stderr(Stdio::null()).status();
                let mut g = game;
                g.first_run = None;
                match command_for(&g).spawn() {
                    Ok(mut child) => {
                        let started = Instant::now();
                        set_running(Some(child.id()), None);
                        let _ = child.wait();
                        set_running(None, None);
                        done(started.elapsed().as_secs());
                    }
                    Err(_) => done(0),
                }
            });
            Ok(true)
        }
        Kind::App => {
            let mut child = command_for(game).spawn().map_err(|e| format!("Couldn't start {}: {e}", game.name))?;
            let started = Instant::now();
            set_running(Some(child.id()), game.cwd.clone().filter(|c| c.len() > 3 && std::path::Path::new(c).is_dir()));
            std::thread::spawn(move || {
                let _ = child.wait();
                set_running(None, None);
                done(started.elapsed().as_secs());
            });
            Ok(true)
        }
        Kind::Steam => {
            crate::steam::launch(&game.target)?;
            // Follow it if we can spot it running from its folder (for the overlay key and playtime).
            match game.cwd.clone().filter(|c| std::path::Path::new(c).is_dir()) {
                Some(folder) => {
                    set_running(None, Some(std::fs::canonicalize(&folder).map(|p| p.to_string_lossy().to_string()).unwrap_or(folder.clone())));
                    STEAM_GAME.store(true, std::sync::atomic::Ordering::SeqCst);
                    std::thread::spawn(move || follow_folder(&folder, move |s| {
                        set_running(None, None);
                        done(s)
                    }));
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
        let mut c = Command::new("xdg-open");
        clean_env(&mut c);
        c.arg(target).stdout(Stdio::null()).stderr(Stdio::null()).spawn()
    };
    status.map(|_| ()).map_err(|e| format!("Couldn't open {target}: {e}"))
}
