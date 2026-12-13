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
    /// A script to run once before the game's first start (from a store zip); cleared after it runs.
    #[serde(default)]
    pub first_run: Option<String>,
    /// Linux, Windows programs: which Proton runs it (its folder), "off", or None for the newest.
    #[serde(default)]
    pub proton: Option<String>,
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
    /// Optional Steam Web API key (the person makes their own): lists every game they own on Steam.
    #[serde(default)]
    pub steam_key: String,
    #[serde(default)]
    pub notes: String,
    /// What the content filter hides: "off", "mature" (adult games) or "strict" (adult and violent games).
    #[serde(default = "default_filter")]
    pub filter: String,
    /// A 4-8 digit PIN needed to change the content filter (empty = none). Stored as given; it's a speed bump for kids, not security.
    #[serde(default)]
    pub filter_pin: String,

    // Startup and the window
    #[serde(default)]
    pub start_with_system: bool,
    #[serde(default)]
    pub start_minimized: bool,
    /// Closing the window keeps the launcher in the tray instead of quitting.
    #[serde(default)]
    pub close_to_tray: bool,
    #[serde(default = "default_tab")]
    pub start_tab: String,

    // Library
    /// "name", "recent" or "playtime"
    #[serde(default = "default_sort")]
    pub sort: String,
    /// "small", "medium" or "large"
    #[serde(default = "default_size")]
    pub tile_size: String,
    #[serde(default = "yes")]
    pub show_playtime: bool,
    #[serde(default)]
    pub confirm_play: bool,

    // Look
    /// "green", "blue", "purple", "orange" or "pink"
    #[serde(default = "default_accent")]
    pub accent: String,
    #[serde(default)]
    pub compact: bool,
    #[serde(default)]
    pub reduce_motion: bool,
    /// 90-130 (%)
    #[serde(default = "default_zoom")]
    pub text_size: u32,

    // Overlay
    #[serde(default = "default_opacity")]
    pub overlay_opacity: u32,
    #[serde(default = "yes")]
    pub overlay_clock: bool,
    /// The overlay's tabs that are turned on, in order.
    #[serde(default = "default_tabs")]
    pub overlay_tabs: Vec<String>,
    /// Which overlay tabs this file knows about (2: Groups was added). Older lists get new tabs.
    #[serde(default)]
    pub overlay_tabs_version: u32,
    /// Things pinned to always show in game (the pin panel): clock, timer, notes, system, friends.
    #[serde(default)]
    pub overlay_pins: Vec<String>,
    /// The overlay browser's ad blocker.
    #[serde(default = "yes")]
    pub overlay_adblock: bool,
    /// The browser's start page.
    #[serde(default = "default_home")]
    pub overlay_home: String,
    /// The overlay key works whenever the launcher is running, not just during a game.
    #[serde(default = "yes")]
    pub overlay_always: bool,

    // Friends
    /// Friends see that you're in the launcher and what you're playing.
    #[serde(default = "yes")]
    pub share_activity: bool,
    #[serde(default = "yes")]
    pub chat_sounds: bool,

    // Downloads
    /// Where downloaded games go (empty = Downloads/Jace Games).
    #[serde(default)]
    pub download_dir: String,
    /// Put downloaded games in the library by themselves.
    #[serde(default = "yes")]
    pub auto_add: bool,

    // Updates
    #[serde(default = "yes")]
    pub check_updates: bool,
}
fn default_tabs() -> Vec<String> {
    ["home", "browser", "friends", "groups", "notes", "timer", "system"].iter().map(|s| s.to_string()).collect()
}
fn default_home() -> String {
    "https://duckduckgo.com".into()
}
fn default_tab() -> String {
    "library".into()
}
fn default_sort() -> String {
    "name".into()
}
fn default_size() -> String {
    "medium".into()
}
fn default_accent() -> String {
    "green".into()
}
fn default_zoom() -> u32 {
    100
}
fn default_opacity() -> u32 {
    55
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
    let mut data: Data = fs::read_to_string(file(app)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_else(|| Data {
        games: vec![],
        settings: serde_json::from_str("{}").unwrap(),
    });
    // Tab lists saved before Groups existed get it (after Friends).
    let s = &mut data.settings;
    if s.overlay_tabs_version < 2 {
        if !s.overlay_tabs.iter().any(|t| t == "groups") {
            let at = s.overlay_tabs.iter().position(|t| t == "friends").map(|i| i + 1).unwrap_or(s.overlay_tabs.len());
            s.overlay_tabs.insert(at, "groups".into());
        }
        s.overlay_tabs_version = 2;
    }
    data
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
