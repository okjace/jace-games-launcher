//! Finds the games installed with Steam: reads Steam's libraryfolders.vdf for every
//! library folder, then each steamapps/appmanifest_<id>.acf for the game's name.
//! Nothing is changed in Steam; games start through steam://rungameid/<id>.

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Serialize, Clone, Debug)]
pub struct SteamGame {
    pub appid: String,
    pub name: String,
    pub folder: String,
}

/// Where Steam usually lives on each system.
pub(crate) fn steam_roots() -> Vec<PathBuf> {
    let mut out = vec![];
    if cfg!(target_os = "windows") {
        for var in ["ProgramFiles(x86)", "ProgramFiles"] {
            if let Ok(p) = std::env::var(var) {
                out.push(PathBuf::from(p).join("Steam"));
            }
        }
        out.push(PathBuf::from("C:\\Steam"));
    } else if cfg!(target_os = "macos") {
        if let Some(h) = dirs::home_dir() {
            out.push(h.join("Library/Application Support/Steam"));
        }
    } else if let Some(h) = dirs::home_dir() {
        out.push(h.join(".steam/steam"));
        out.push(h.join(".local/share/Steam"));
        out.push(h.join(".var/app/com.valvesoftware.Steam/.local/share/Steam"));
        out.push(h.join("snap/steam/common/.local/share/Steam"));
    }
    out.into_iter().filter(|p| p.join("steamapps").is_dir()).collect()
}

/// Every "key" "value" pair in a VDF text (Valve's KeyValues), flattened. Good enough
/// for the two keys we need ("path" and "name"/"appid"/"installdir").
fn pairs(text: &str) -> Vec<(String, String)> {
    let mut tokens = vec![];
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '"' {
            let mut s = String::new();
            while let Some(c) = chars.next() {
                match c {
                    '\\' => {
                        if let Some(n) = chars.next() {
                            s.push(n);
                        }
                    }
                    '"' => break,
                    _ => s.push(c),
                }
            }
            tokens.push(Some(s));
        } else if c == '{' || c == '}' {
            tokens.push(None);
        }
    }
    let mut out = vec![];
    let mut i = 0;
    while i + 1 < tokens.len() {
        match (&tokens[i], &tokens[i + 1]) {
            (Some(k), Some(v)) => {
                out.push((k.to_lowercase(), v.clone()));
                i += 2;
            }
            _ => i += 1,
        }
    }
    out
}

pub(crate) fn library_folders(root: &Path) -> Vec<PathBuf> {
    let mut out = vec![root.to_path_buf()];
    let vdf = root.join("steamapps/libraryfolders.vdf");
    if let Ok(text) = fs::read_to_string(vdf) {
        for (k, v) in pairs(&text) {
            if k == "path" {
                out.push(PathBuf::from(v));
            }
        }
    }
    out.sort();
    out.dedup();
    out
}

/// Tools and runtimes Steam installs that aren't games.
fn is_tool(name: &str, appid: &str) -> bool {
    let n = name.to_lowercase();
    appid == "228980"
        || n.starts_with("steamworks common")
        || n.starts_with("proton")
        || n.starts_with("steam linux runtime")
        || n.contains("redistributable")
        || n.ends_with(" sdk")
        || n.ends_with(" dedicated server")
}

pub fn scan() -> Vec<SteamGame> {
    let mut games: Vec<SteamGame> = vec![];
    for root in steam_roots() {
        for lib in library_folders(&root) {
            let Ok(entries) = fs::read_dir(lib.join("steamapps")) else { continue };
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                if !name.starts_with("appmanifest_") || !name.ends_with(".acf") {
                    continue;
                }
                let Ok(text) = fs::read_to_string(e.path()) else { continue };
                let kv = pairs(&text);
                let get = |key: &str| kv.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone()).unwrap_or_default();
                let (appid, title, dir) = (get("appid"), get("name"), get("installdir"));
                if appid.is_empty() || title.is_empty() || is_tool(&title, &appid) || games.iter().any(|g| g.appid == appid) {
                    continue;
                }
                games.push(SteamGame { appid, name: title, folder: lib.join("steamapps/common").join(dir).to_string_lossy().to_string() });
            }
        }
    }
    games.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    games
}

/// A Steam game's content rating from its store page: "mature" for 18+/sexual content,
/// "violent" for strong violence or gore, "everyone" otherwise. None if Steam can't say.
pub fn rating(appid: &str) -> Option<String> {
    if !appid.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let mut res = ureq::get("https://store.steampowered.com/api/appdetails").query("appids", appid).call().ok()?;
    let v: serde_json::Value = res.body_mut().read_json().ok()?;
    let data = v.get(appid)?.get("data")?;
    let age = match data.get("required_age") {
        Some(serde_json::Value::Number(n)) => n.as_u64().unwrap_or(0),
        Some(serde_json::Value::String(s)) => s.trim_end_matches('+').parse().unwrap_or(0),
        _ => 0,
    };
    let ids: Vec<u64> = data.get("content_descriptors").and_then(|c| c.get("ids")).and_then(|i| i.as_array()).map(|a| a.iter().filter_map(|x| x.as_u64()).collect()).unwrap_or_default();
    // Steam's notes: 1 some nudity/sexual, 2 frequent violence/gore, 3 adult only sexual, 4 frequent nudity/sexual, 5 general mature.
    Some(if age >= 18 || ids.iter().any(|i| [1, 3, 4].contains(i)) {
        "mature".into()
    } else if ids.iter().any(|i| [2, 5].contains(i)) || age >= 16 {
        "violent".into()
    } else {
        "everyone".into()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_manifest() {
        let acf = r#""AppState" { "appid" "620" "name" "Portal 2" "installdir" "Portal 2" }"#;
        let kv = pairs(acf);
        assert!(kv.contains(&("appid".into(), "620".into())));
        assert!(kv.contains(&("name".into(), "Portal 2".into())));
    }
    #[test]
    fn reads_library_paths() {
        let vdf = "\"libraryfolders\"\n{\n \"0\" { \"path\" \"D:\\\\SteamLibrary\" \"apps\" { \"620\" \"1\" } }\n}";
        let kv = pairs(vdf);
        assert!(kv.contains(&("path".into(), "D:\\SteamLibrary".into())));
    }
}

/// Starts a Steam game with Steam kept in the background: no Steam window (it sits in the tray).
/// Steam itself still has to run: games use it for their achievements, saves and copy protection.
/// Falls back to the steam:// link (which shows Steam) if Steam's program can't be found.
pub fn launch(appid: &str) -> Result<(), String> {
    if !appid.chars().all(|c| c.is_ascii_digit()) || appid.is_empty() {
        return Err("That isn't a Steam game id.".into());
    }
    if run_steam(&["-silent", "-applaunch", appid]) {
        return Ok(());
    }
    crate::launch::open(&format!("steam://rungameid/{appid}"))
}

/// Quits Steam (it closes properly and saves, like Steam → Exit).
pub fn shutdown() {
    if steam_running() {
        let _ = run_steam(&["-shutdown"]);
    }
}

fn steam_running() -> bool {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
    let Ok(mut sys) = System::new() else { return false };
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    sys.processes().values().any(|p| {
        let n = p.name().to_string_lossy().to_lowercase();
        n == "steam" || n == "steam.exe" || n == "steamwebhelper" || n == "steamwebhelper.exe"
    })
}

/// Runs Steam's program with these options (the Flatpak one too). False if it couldn't be found.
fn run_steam(args: &[&str]) -> bool {
    use std::process::{Command, Stdio};
    let mut tries: Vec<Command> = vec![];
    if cfg!(target_os = "windows") {
        for root in steam_roots() {
            let exe = root.join("steam.exe");
            if exe.is_file() {
                let mut c = Command::new(exe);
                c.args(args);
                tries.push(c);
            }
        }
    } else if cfg!(target_os = "macos") {
        let mut c = Command::new("open");
        c.args(["-g", "-a", "Steam", "--args"]).args(args);
        tries.push(c);
    } else {
        let flatpak = steam_roots().first().is_some_and(|r| r.to_string_lossy().contains("com.valvesoftware.Steam"));
        let mut native = Command::new("steam");
        native.args(args);
        let mut fp = Command::new("flatpak");
        fp.args(["run", "com.valvesoftware.Steam"]).args(args);
        if flatpak {
            tries.push(fp);
            tries.push(native);
        } else {
            tries.push(native);
            tries.push(fp);
        }
    }
    for mut c in tries {
        c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        crate::launch::clean_env(&mut c);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(0x0000_0200);
        }
        if c.spawn().is_ok() {
            return true;
        }
    }
    false
}

/// Your Steam achievements for a game, from the copy Steam keeps on this computer
/// (userdata/<account>/config/librarycache/<appid>.json). Steam's copy has the exact counts,
/// the most recent unlocks and some still to get (up to 12 of each). Nothing is sent anywhere.
pub fn achievements(appid: &str) -> Option<serde_json::Value> {
    if !appid.chars().all(|c| c.is_ascii_digit()) || appid.is_empty() {
        return None;
    }
    // The account folder used most recently (if more than one person uses Steam here).
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = vec![];
    for root in steam_roots() {
        let Ok(users) = fs::read_dir(root.join("userdata")) else { continue };
        for u in users.flatten() {
            let f = u.path().join("config/librarycache").join(format!("{appid}.json"));
            if let Ok(m) = fs::metadata(&f).and_then(|m| m.modified()) {
                files.push((m, f));
            }
        }
    }
    files.sort_by(|a, b| b.0.cmp(&a.0));
    let text = fs::read_to_string(&files.first()?.1).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    let data = v.as_array()?.iter().find(|e| e.get(0).and_then(|k| k.as_str()) == Some("achievements"))?.get(1)?.get("data")?.clone();
    let item = |a: &serde_json::Value| {
        serde_json::json!({
            "name": a.get("strName").and_then(|x| x.as_str()).unwrap_or(""),
            "description": a.get("strDescription").and_then(|x| x.as_str()).unwrap_or(""),
            "image": a.get("strImage").and_then(|x| x.as_str()).filter(|s| s.starts_with("https://")),
            "unlocked": a.get("rtUnlocked").and_then(|x| x.as_u64()).filter(|t| *t > 0),
            "percent": a.get("flAchieved").and_then(|x| x.as_f64()).map(|p| (p * 10.0).round() / 10.0),
        })
    };
    let list = |key: &str| data.get(key).and_then(|x| x.as_array()).map(|l| l.iter().map(item).collect::<Vec<_>>()).unwrap_or_default();
    let mut recent = list("vecHighlight");
    recent.extend(list("vecAchievedHidden"));
    recent.sort_by_key(|a| std::cmp::Reverse(a.get("unlocked").and_then(|x| x.as_u64()).unwrap_or(0)));
    Some(serde_json::json!({
        "got": data.get("nAchieved").and_then(|x| x.as_u64()).unwrap_or(0),
        "total": data.get("nTotal").and_then(|x| x.as_u64()).unwrap_or(0),
        "recent": recent,
        "todo": list("vecUnachieved"),
    }))
}

#[cfg(test)]
mod ach_tests {
    /// Reads real Steam data when it's on this computer (skips otherwise).
    #[test]
    fn reads_local_steam_achievements() {
        if let Some(a) = super::achievements("945360") {
            println!("got {} of {}, recent {}, todo {}", a["got"], a["total"], a["recent"].as_array().unwrap().len(), a["todo"].as_array().unwrap().len());
            println!("first: {}", a["recent"][0]);
            assert!(a["total"].as_u64().unwrap() >= a["got"].as_u64().unwrap());
        }
        assert!(super::achievements("abc").is_none());
    }
}

/// A Steam game you have (or have played) that isn't installed on this computer.
#[derive(Serialize, Clone, Debug)]
pub struct NotInstalled {
    pub appid: String,
    pub name: String,
    pub image: String,
}

/// The Steam account used most recently here: its userdata folder and 64-bit Steam id.
fn account() -> Option<(PathBuf, u64)> {
    let mut found: Vec<(std::time::SystemTime, PathBuf, u64)> = vec![];
    for root in steam_roots() {
        let Ok(users) = fs::read_dir(root.join("userdata")) else { continue };
        for u in users.flatten() {
            let Ok(id) = u.file_name().to_string_lossy().parse::<u64>() else { continue };
            if id == 0 {
                continue;
            }
            let cfg = u.path().join("config/localconfig.vdf");
            if let Ok(m) = fs::metadata(&cfg).and_then(|m| m.modified()) {
                found.push((m, u.path(), 76561197960265728 + id));
            }
        }
    }
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found.into_iter().next().map(|(_, p, id)| (p, id))
}

/// The app ids in localconfig.vdf's "apps" block: the games this Steam account has opened.
fn played_appids(userdata: &Path) -> Vec<String> {
    let Ok(text) = fs::read_to_string(userdata.join("config/localconfig.vdf")) else { return vec![] };
    let lower = text.to_lowercase();
    let Some(start) = lower.find("\"apps\"") else { return vec![] };
    let mut out = vec![];
    let (mut depth, mut last) = (0i32, String::new());
    let mut chars = text[start + 6..].chars();
    while let Some(c) = chars.next() {
        match c {
            '"' => {
                last.clear();
                for c in chars.by_ref() {
                    if c == '"' {
                        break;
                    }
                    last.push(c);
                }
            }
            '{' => {
                if depth == 1 && !last.is_empty() && last.chars().all(|c| c.is_ascii_digit()) {
                    out.push(last.clone());
                }
                depth += 1;
            }
            '}' => {
                depth -= 1;
                if depth <= 0 {
                    break;
                }
            }
            _ => {}
        }
    }
    out
}

/// Games you own (with a Steam Web API key) or have played (without one) that aren't installed here.
/// Names come from the key's list, else Steam's store (only real games: no tools, DLC or soundtracks),
/// and are remembered in `names` so the store is asked once per game.
pub fn not_installed(key: &str, names: &mut std::collections::HashMap<String, String>) -> Result<Vec<NotInstalled>, String> {
    let (userdata, steamid) = account().ok_or("Steam isn't set up on this computer (or you haven't signed in to it yet).")?;
    let installed: std::collections::HashSet<String> = scan().into_iter().map(|g| g.appid).collect();
    let mut ids: Vec<String> = vec![];
    let key = key.trim();
    // (With a key, Steam's own list of what you own is used as is.)
    if !key.is_empty() {
        let mut res = ureq::get("https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/")
            .query("key", key)
            .query("steamid", steamid.to_string())
            .query("include_appinfo", "1")
            .query("include_played_free_games", "1")
            .call()
            .map_err(|e| if e.to_string().contains("403") || e.to_string().contains("401") { "Steam didn't accept that Web API key. Check it in Settings.".to_string() } else { format!("Couldn't reach Steam: {e}") })?;
        let v: serde_json::Value = res.body_mut().read_json().map_err(|e| e.to_string())?;
        for g in v.pointer("/response/games").and_then(|g| g.as_array()).cloned().unwrap_or_default() {
            let (Some(id), Some(name)) = (g.get("appid").and_then(|x| x.as_u64()), g.get("name").and_then(|x| x.as_str())) else { continue };
            names.insert(id.to_string(), name.to_string());
            ids.push(id.to_string());
        }
    }
    // Games you've played are only listed while they're still in your Steam library: Steam keeps
    // their pictures in appcache/librarycache/<appid> (refunded games lose them).
    let in_library = |id: &str| steam_roots().iter().any(|r| r.join("appcache/librarycache").join(id).is_dir());
    for id in played_appids(&userdata) {
        if !ids.contains(&id) && in_library(&id) {
            ids.push(id);
        }
    }
    let mut out = vec![];
    for id in ids {
        if installed.contains(&id) || is_tool("", &id) {
            continue;
        }
        if !names.contains_key(&id) {
            // "" = not a game (or Steam doesn't know it): remembered so it isn't asked again.
            let name = store_name(&id).unwrap_or_default();
            names.insert(id.clone(), name);
        }
        let name = names.get(&id).cloned().unwrap_or_default();
        if name.is_empty() || is_tool(&name, &id) {
            continue;
        }
        out.push(NotInstalled { image: format!("https://cdn.cloudflare.steamstatic.com/steam/apps/{id}/header.jpg"), appid: id, name });
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(out)
}

/// A game's name from Steam's store (None for DLC, tools, soundtracks and apps that aren't games).
fn store_name(appid: &str) -> Option<String> {
    let mut res = ureq::get("https://store.steampowered.com/api/appdetails").query("appids", appid).query("filters", "basic").call().ok()?;
    let v: serde_json::Value = res.body_mut().read_json().ok()?;
    let data = v.get(appid)?.get("data")?;
    if data.get("type").and_then(|t| t.as_str()) != Some("game") {
        return None;
    }
    data.get("name").and_then(|n| n.as_str()).map(String::from)
}

/// Opens Steam's install box for a game (Steam asks where to put it), without the main Steam window.
pub fn install(appid: &str) -> Result<(), String> {
    if !appid.chars().all(|c| c.is_ascii_digit()) || appid.is_empty() {
        return Err("That isn't a Steam game id.".into());
    }
    let url = format!("steam://install/{appid}");
    if run_steam(&["-silent", &url]) {
        return Ok(());
    }
    crate::launch::open(&url)
}

#[cfg(test)]
mod lib_tests {
    #[test]
    fn reads_played_games() {
        if let Some((u, id)) = super::account() {
            let ids = super::played_appids(&u);
            println!("account {id}, {} played: {:?}", ids.len(), &ids[..ids.len().min(8)]);
            assert!(ids.iter().all(|i| i.chars().all(|c| c.is_ascii_digit())));
        }
    }
}

#[cfg(test)]
mod missing_tests {
    /// Uses this computer's Steam and Steam's store (skips without Steam). Run with --ignored.
    #[test]
    #[ignore]
    fn lists_not_installed() {
        let mut names = std::collections::HashMap::new();
        if let Ok(list) = super::not_installed("", &mut names) {
            println!("{} not installed: {:?}", list.len(), list.iter().map(|g| g.name.as_str()).collect::<Vec<_>>());
        }
    }
}

/// Is Steam on this computer? And can the launcher install it itself (Linux with Flatpak)?
pub fn status() -> serde_json::Value {
    let has_flatpak = cfg!(target_os = "linux") && std::process::Command::new("flatpak").arg("--version").stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status().is_ok_and(|s| s.success());
    serde_json::json!({ "installed": !steam_roots().is_empty() || has_steam_program(), "can_install": has_flatpak })
}
fn has_steam_program() -> bool {
    if cfg!(target_os = "linux") {
        std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| d.join("steam").is_file()))
            || std::process::Command::new("flatpak").args(["info", "com.valvesoftware.Steam"]).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status().is_ok_and(|s| s.success())
    } else if cfg!(target_os = "macos") {
        std::path::Path::new("/Applications/Steam.app").exists()
    } else {
        false
    }
}

/// Installs Steam. Linux with Flatpak: the official Steam from Flathub, for this user only (no password
/// needed), waiting until it's done. Anywhere else: opens Steam's download page. Ok(true) = installed here.
pub fn get() -> Result<bool, String> {
    use std::process::Command;
    if status()["can_install"].as_bool() == Some(true) {
        let run = |args: &[&str]| -> Result<(), String> {
            let mut c = Command::new("flatpak");
            c.args(args);
            crate::launch::clean_env(&mut c);
            let out = c.output().map_err(|e| format!("Couldn't run Flatpak: {e}"))?;
            if out.status.success() {
                return Ok(());
            }
            let err = String::from_utf8_lossy(&out.stderr).to_string();
            let last = err.lines().last().map(str::to_string).unwrap_or_default();
            Err(if last.is_empty() { "Flatpak couldn't install Steam.".to_string() } else { last })
        };
        run(&["remote-add", "--user", "--if-not-exists", "flathub", "https://dl.flathub.org/repo/flathub.flatpakrepo"])?;
        run(&["install", "--user", "-y", "--noninteractive", "flathub", "com.valvesoftware.Steam"])?;
        return Ok(true);
    }
    crate::launch::open("https://store.steampowered.com/about/")?;
    Ok(false)
}

/// The Steam store: in Steam when it's installed (no main window first), else on the web.
pub fn store() -> Result<(), String> {
    if (!steam_roots().is_empty() || has_steam_program()) && run_steam(&["steam://store"]) {
        return Ok(());
    }
    crate::launch::open("https://store.steampowered.com/")
}
