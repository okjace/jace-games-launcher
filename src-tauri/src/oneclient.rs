//! Jace OneClient, the Minecraft launcher (github.com/okjace/jace-oneclient, GPL-3.0).
//! It is a separate program: this launcher only finds it, starts it and reads the
//! small file it leaves saying which Minecraft account is linked. No OneClient code is
//! part of this launcher, which stays MIT.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::{Command, Stdio};

pub const NAME: &str = "Jace OneClient";
pub const DOWNLOAD: &str = "https://github.com/okjace/jace-oneclient/releases/latest";

/// Which Minecraft account Jace OneClient is signed in with (`linked-account.json`,
/// written by Jace OneClient: a name and an ID, never a token).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Linked {
    pub username: String,
    pub uuid: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct Status {
    pub installed: bool,
    pub path: Option<String>,
    pub linked: Option<Linked>,
    pub download: &'static str,
}

/// Where Jace OneClient keeps its data (the same folder on every system as the app's
/// `paths::standard_dir`: <data dir>/Jace/OneClient, or OneClient-dev for test builds).
fn data_dirs() -> Vec<PathBuf> {
    let Some(base) = dirs::data_dir() else { return vec![] };
    let jace = base.join("Jace");
    vec![jace.join("OneClient"), jace.join("OneClient-dev")]
}

/// The program, where an installer or the user is likely to have put it.
/// JACE_ONECLIENT can name it directly (for a build you made yourself).
pub fn find() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("JACE_ONECLIENT").map(PathBuf::from).filter(|p| p.exists()) {
        return Some(p);
    }
    let home = dirs::home_dir().unwrap_or_default();
    let mut places: Vec<PathBuf> = Vec::new();
    if cfg!(target_os = "windows") {
        if let Some(local) = dirs::data_local_dir() {
            places.push(local.join("Jace OneClient/jace-oneclient.exe"));
        }
        for var in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(pf) = std::env::var_os(var) {
                places.push(PathBuf::from(pf).join("Jace OneClient/jace-oneclient.exe"));
            }
        }
    } else if cfg!(target_os = "macos") {
        for apps in [PathBuf::from("/Applications"), home.join("Applications")] {
            places.push(apps.join("Jace OneClient.app"));
        }
    } else {
        places.push(PathBuf::from("/usr/bin/jace-oneclient"));
        places.push(PathBuf::from("/usr/local/bin/jace-oneclient"));
        places.push(home.join(".local/bin/jace-oneclient"));
        // AppImages: whatever version is in ~/Applications or Downloads
        for dir in [home.join("Applications"), home.join("Downloads")] {
            if let Ok(entries) = std::fs::read_dir(&dir) {
                let mut found: Vec<PathBuf> = entries
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| {
                        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_ascii_lowercase();
                        name.starts_with("jaceoneclient") && name.ends_with(".appimage")
                    })
                    .collect();
                found.sort();
                places.extend(found.pop());
            }
        }
        if let Some(path) = std::env::var_os("PATH") {
            places.extend(std::env::split_paths(&path).map(|d| d.join("jace-oneclient")));
        }
    }
    places.into_iter().find(|p| p.exists())
}

pub fn linked() -> Option<Linked> {
    data_dirs().into_iter().find_map(|dir| {
        let text = std::fs::read_to_string(dir.join("linked-account.json")).ok()?;
        serde_json::from_str::<Linked>(&text).ok().filter(|l| !l.username.is_empty())
    })
}

pub fn status() -> Status {
    let path = find();
    Status { installed: path.is_some(), path: path.map(|p| p.display().to_string()), linked: linked(), download: DOWNLOAD }
}

/// Starts Jace OneClient on its own (it keeps running if this launcher closes).
/// `sign_in` opens its Accounts page to link a Minecraft account. If it's already open,
/// it brings that window forward instead.
pub fn open(sign_in: bool) -> Result<(), String> {
    let path = find().ok_or_else(|| format!("{NAME} isn't installed. Get it from {DOWNLOAD}"))?;
    let mut cmd;
    if cfg!(target_os = "macos") && path.extension().is_some_and(|e| e == "app") {
        cmd = Command::new("open");
        cmd.arg("-a").arg(&path);
        if sign_in {
            cmd.arg("--args").arg("--sign-in");
        }
    } else {
        cmd = Command::new(&path);
        if sign_in {
            cmd.arg("--sign-in");
        }
        if let Some(dir) = path.parent() {
            cmd.current_dir(dir);
        }
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    crate::launch::clean_env(&mut cmd);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // Its own process group, and no console window
        cmd.creation_flags(0x0000_0200 | 0x0800_0000);
    }
    let mut child = cmd.spawn().map_err(|e| format!("Couldn't start {NAME}: {e}"))?;
    // Reap it when it exits, so it never lingers as a zombie process
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_file_jace_oneclient_writes() {
        let linked: Linked = serde_json::from_str(r#"{"username":"Notch","uuid":"069a79f444e94726a5befca90e38aaf5"}"#).unwrap();
        assert_eq!(linked.username, "Notch");
    }

    #[test]
    fn its_data_folder_matches_the_app() {
        let dirs = data_dirs();
        assert!(dirs[0].ends_with("Jace/OneClient"));
    }
}
