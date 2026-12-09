//! The game library: everything you've added, saved as JSON in the app's data folder.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

/// How a game starts.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// A program on this computer (an .exe, an .app, a .desktop file or any executable).
    App,
    /// A Steam game, started through Steam (steam://rungameid/<id>).
    Steam,
    /// A browser game, played in a launcher window (Jace Games and the store).
    Web,
    /// Anything else that opens with a link (another launcher's URL scheme, a website).
    Link,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Game {
    pub id: String,
    pub name: String,
    pub kind: Kind,
    /// The program's path, the Steam app id, or the link.
    pub target: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// The folder it runs in (programs only).
    #[serde(default)]
    pub cwd: Option<String>,
    /// A picture for the tile (a URL or a file path).
    #[serde(default)]
    pub image: Option<String>,
    /// Where it came from: "steam", "detected", "store", "jace", "you".
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub favorite: bool,
    /// Seconds played (counted while games the launcher started are running).
    #[serde(default)]
    pub playtime: u64,
    /// Unix seconds when it was last played.
    #[serde(default)]
    pub last_played: Option<u64>,
    #[serde(default)]
    pub added: u64,
    /// Content rating: "everyone", "teen", "mature" (adult content) or "violent" (strong violence).
    /// Steam games get theirs from Steam's age and content notes; None until checked.
    #[serde(default)]
    pub rating: Option<String>,
}

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
pub struct Settings {
    /// The overlay key while a game is running (Steam-style).
    #[serde(default = "default_overlay_key")]
    pub overlay_key: String,
    #[serde(default = "yes")]
    pub overlay_on: bool,
    /// Hide the launcher while a game runs (saves memory: its window is closed, not just hidden).
    #[serde(default = "yes")]
    pub hide_while_playing: bool,
    /// Find Steam games by itself when the launcher opens.
    #[serde(default = "yes")]
    pub auto_steam: bool,
    #[serde(default)]
    pub notes: String,
    /// What the content filter hides: "off", "mature" (adult games) or "strict" (adult and violent games).
    #[serde(default = "default_filter")]
    pub filter: String,
}
fn default_filter() -> String {
    "mature".into()
}
fn default_overlay_key() -> String {
    "Shift+Tab".into()
}
fn yes() -> bool {
    true
}

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
pub struct Data {
    #[serde(default)]
    pub games: Vec<Game>,
    #[serde(default)]
    pub settings: Settings,
}

fn file(app: &AppHandle) -> PathBuf {
    let dir = app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir().join("jace-games-launcher"));
    let _ = fs::create_dir_all(&dir);
    dir.join("library.json")
}

pub fn load(app: &AppHandle) -> Data {
    fs::read_to_string(file(app)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_else(|| Data {
        games: vec![],
        settings: serde_json::from_str("{}").unwrap(),
    })
}

/// Saves by writing a new file and swapping it in, so a crash never leaves half a library.
pub fn save(app: &AppHandle, data: &Data) -> Result<(), String> {
    let path = file(app);
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(data).map_err(|e| e.to_string())?;
    fs::write(&tmp, text).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

pub fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}
