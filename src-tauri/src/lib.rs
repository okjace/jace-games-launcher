//! Jace Games Launcher: a light, fast launcher for every game. The window is the
//! system's own web view (no bundled browser), so it starts quick and uses little memory.

mod auth;
mod detect;
mod downloads;
mod games_site;
mod instance;
mod system;
mod updater;
mod launch;
mod library;
mod overlay;
mod oneclient;
mod proton;
mod setup;
mod social;
mod steam;

use library::{Data, Game};
use serde::Serialize;
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_notification::NotificationExt;

/// The game running now (only ones the launcher started and can follow).
#[derive(Default)]
struct Playing {
    game: Option<(String, String, u64)>, // id, name, started (unix seconds)
    shortcut: Option<String>,
}
struct AppState {
    playing: Mutex<Playing>,
    uninstall: bool,
}

#[derive(Serialize, Clone)]
struct NowPlaying {
    id: String,
    name: String,
    started: u64,
}

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

fn show_main(app: &AppHandle) {
    if let Some(w) = main_window(app) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// The overlay covers the screen the main window is on (or the first one).
fn toggle_overlay(app: &AppHandle) {
    // A plain window (once the overlay holds its browser too, it isn't a single-page window).
    let Some(o) = app.get_window("overlay") else { return };
    if o.is_visible().unwrap_or(false) {
        overlay::browser_show(app, false);
        let _ = o.hide();
        sync_pins(app);
        return;
    }
    overlay::pins_show(app, false);
    let monitor = main_window(app).and_then(|w| w.current_monitor().ok().flatten()).or_else(|| o.primary_monitor().ok().flatten());
    if cfg!(target_os = "linux") {
        // Wayland ignores where a window asks to go, so cover the screen with fullscreen.
        let _ = o.set_fullscreen(true);
    } else if let Some(m) = monitor {
        let _ = o.set_position(*m.position());
        let _ = o.set_size(*m.size());
    }
    let _ = o.show();
    // Showing the window shows everything in it, the browser too; the page shows it again if
    // it's on the Browser tab.
    overlay::browser_show(app, false);
    let _ = o.emit("overlay-open", ());
    let _ = o.set_focus();
}

/// Holds the overlay key when it should be: the overlay is on, and either "always" is on
/// or a game the launcher started is running. Lets it go otherwise (so the key works normally).
fn sync_overlay_key(app: &AppHandle) {
    let s = library::load(app).settings;
    // On labwc, apps can't take keys from other apps, so the key goes in labwc's own shortcuts
    // (they win over every app). Only the installed copy does this (not a test file being run).
    if overlay::desktop().contains("labwc") && setup::is_installed_copy() {
        if s.overlay_on && s.overlay_always {
            let _ = overlay::setup_labwc(&s.overlay_key, &instance::overlay_command(), pins_corner(app));
        } else {
            overlay::remove_labwc();
        }
    }
    let state = app.state::<AppState>();
    let Ok(mut p) = state.playing.lock() else { return };
    let want = (s.overlay_on && (s.overlay_always || p.game.is_some())).then(|| s.overlay_key.clone());
    if p.shortcut == want {
        return;
    }
    if let Some(old) = p.shortcut.take() {
        let _ = app.global_shortcut().unregister(old.as_str());
    }
    if let Some(k) = want {
        if app.global_shortcut().register(k.as_str()).is_ok() {
            p.shortcut = Some(k);
        }
    }
}

/// Top-right corner of the main screen, for the pin panel (320 wide, 16 from the edges).
fn pins_corner(app: &AppHandle) -> (i32, i32) {
    let w = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.size().to_logical::<f64>(m.scale_factor()).width)
        .unwrap_or(1920.0);
    ((w - 336.0).max(0.0) as i32, 16)
}

/// Your Steam achievements for a Steam game (read from Steam's files on this computer).
#[tauri::command]
async fn steam_achievements(appid: String) -> Option<serde_json::Value> {
    tauri::async_runtime::spawn_blocking(move || steam::achievements(&appid)).await.ok().flatten()
}

/// Steam games you have (or have played) that aren't installed here. Names are remembered in steam-names.json.
#[tauri::command]
async fn steam_not_installed(app: AppHandle) -> Result<Vec<steam::NotInstalled>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let key = library::load(&app).settings.steam_key;
        let file = app.path().app_data_dir().map_err(|e| e.to_string())?.join("steam-names.json");
        let mut names: std::collections::HashMap<String, String> = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        let out = steam::not_installed(&key, &mut names);
        if let Ok(t) = serde_json::to_string(&names) {
            let _ = std::fs::write(&file, t);
        }
        out
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Is Steam installed (and can the launcher install it)?
#[tauri::command]
async fn steam_status() -> serde_json::Value {
    tauri::async_runtime::spawn_blocking(steam::status).await.unwrap_or_default()
}

/// Installs Steam (Linux with Flatpak) or opens its download page. True when it's installed now.
#[tauri::command]
async fn steam_get() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(steam::get).await.map_err(|e| e.to_string())?
}

/// Opens the Steam store (in Steam, or on the web without it).
#[tauri::command]
fn steam_store() -> Result<(), String> {
    steam::store()
}

/// Opens Steam's install box for a game.
#[tauri::command]
fn steam_install(appid: String) -> Result<(), String> {
    steam::install(&appid)
}

/// The Proton versions installed (Linux), newest first.
#[tauri::command]
async fn proton_versions() -> Vec<proton::Proton> {
    if cfg!(target_os = "linux") { proton::versions() } else { vec![] }
}

/// After settings change (overlay on/off, its key, "always").
#[tauri::command]
fn overlay_sync(app: AppHandle) -> bool {
    sync_overlay_key(&app);
    app.state::<AppState>().playing.lock().map(|p| p.shortcut.is_some()).unwrap_or(false)
}

#[tauri::command]
fn library_get(app: AppHandle) -> Data {
    library::load(&app)
}

#[tauri::command]
fn library_save(app: AppHandle, data: Data) -> Result<(), String> {
    library::save(&app, &data)
}

#[tauri::command]
fn steam_scan() -> Vec<steam::SteamGame> {
    steam::scan()
}

#[tauri::command]
fn detect_scan() -> Vec<detect::Found> {
    detect::scan()
}

/// Jace OneClient (the Minecraft launcher): installed?, and which Minecraft account it has linked.
#[tauri::command]
fn oneclient_status() -> oneclient::Status {
    oneclient::status()
}

/// Opens Jace OneClient; `sign_in` opens its page for linking a Minecraft account.
#[tauri::command]
fn oneclient_open(sign_in: bool) -> Result<(), String> {
    oneclient::open(sign_in)
}

/// Fills in missing content ratings for Steam games (from Steam's store), then returns the library.
#[tauri::command]
async fn rate_games(app: AppHandle) -> Result<Data, String> {
    let a = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut data = library::load(&a);
        let todo: Vec<(String, String)> = data.games.iter().filter(|g| g.rating.is_none() && g.kind == library::Kind::Steam).map(|g| (g.id.clone(), g.target.clone())).take(40).collect();
        for (id, appid) in todo {
            let r = steam::rating(&appid).unwrap_or_else(|| "unknown".into());
            if let Some(g) = data.games.iter_mut().find(|g| g.id == id) {
                g.rating = Some(r);
            }
        }
        library::save(&a, &data)?;
        Ok(data)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// game.jace.company: your Jace Games profile and publishing (with your Jace sign-in).
#[tauri::command]
async fn games_call(app: AppHandle, method: String, path: String, body: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || games_site::call(&app, &method, &path, body)).await.map_err(|e| e.to_string())?
}

/// Uploads a picture from this computer to game.jace.company; returns its path.
#[tauri::command]
async fn games_upload(app: AppHandle, file: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || games_site::upload_picture(&app, &file)).await.map_err(|e| e.to_string())?
}

/// Downloads a store game (progress comes as "download-progress" events).
#[tauri::command]
fn download_game(app: AppHandle, spec: downloads::Spec) -> Result<(), String> {
    if !auth::signed_in(&app) {
        return Err("Sign in with Jace to download games.".into());
    }
    let s = library::load(&app).settings;
    let dir = if s.download_dir.trim().is_empty() { downloads::default_dir() } else { std::path::PathBuf::from(s.download_dir.trim()) };
    downloads::start(app, spec, dir);
    Ok(())
}

#[tauri::command]
fn default_download_dir() -> String {
    downloads::default_dir().to_string_lossy().into()
}

/// Is there a newer launcher? (the Settings button and the check on start)
#[tauri::command]
async fn update_check() -> Result<updater::Update, String> {
    tauri::async_runtime::spawn_blocking(updater::check).await.map_err(|e| e.to_string())?
}

/// Downloads and installs the update, then restarts (progress comes as "update-progress").
#[tauri::command]
fn update_install(app: AppHandle) {
    updater::install(app);
}

/// A desktop notification (used for "an update is available").
#[tauri::command]
fn notify(app: AppHandle, title: String, body: String) {
    let _ = app.notification().builder().title(title).body(body).show();
}

#[tauri::command]
async fn ob_open(app: AppHandle, url: String, x: f64, y: f64, w: f64, h: f64) -> Result<String, String> {
    let adblock = library::load(&app).settings.overlay_adblock;
    overlay::browser_open(&app, &url, x, y, w, h, adblock)
}
#[tauri::command]
fn ob_close(app: AppHandle) {
    overlay::browser_close(&app);
}
#[tauri::command]
fn ob_bounds(app: AppHandle, x: f64, y: f64, w: f64, h: f64) {
    overlay::browser_bounds(&app, x, y, w, h);
}
#[tauri::command]
fn ob_show(app: AppHandle, show: bool) {
    overlay::browser_show(&app, show);
}
#[tauri::command]
fn ob_go(app: AppHandle, action: String) -> Option<String> {
    overlay::browser_go(&app, &action)
}
#[tauri::command]
fn ob_url(app: AppHandle) -> Option<String> {
    overlay::browser_url(&app)
}
/// Pause or cancel a store download (resume = download it again: it picks up where it stopped).
#[tauri::command]
fn download_control(id: String, action: String) {
    downloads::control(&id, &action);
}

/// Deletes a store game's downloaded files and takes it out of the library.
#[tauri::command]
fn delete_game_files(app: AppHandle, id: String) -> Result<library::Data, String> {
    let mut data = library::load(&app);
    let g = data.games.iter().find(|g| g.id == id).cloned().ok_or("That game isn't in your library.")?;
    if g.source != "store" {
        return Err("Only games downloaded from the store can be deleted here.".into());
    }
    let s = &data.settings;
    let dir = if s.download_dir.trim().is_empty() { downloads::default_dir() } else { std::path::PathBuf::from(s.download_dir.trim()) };
    downloads::delete_files(std::path::Path::new(&g.target), &dir)?;
    data.games.retain(|x| x.id != id);
    library::save(&app, &data)?;
    Ok(data)
}

/// A picture file from this computer for a game's icon (kept in the library as a small data link).
#[tauri::command]
fn picture_from_file(path: String) -> Result<String, String> {
    use base64::Engine;
    let lower = path.to_lowercase();
    let kind = if lower.ends_with(".png") { "png" } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") { "jpeg" } else if lower.ends_with(".webp") { "webp" } else if lower.ends_with(".gif") { "gif" } else { return Err("Pick a PNG, JPG, WebP or GIF picture.".into()) };
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    if bytes.len() > 3 * 1024 * 1024 {
        return Err("That picture is over 3 MB. Pick a smaller one.".into());
    }
    Ok(format!("data:image/{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// The overlay's "Close game".
#[tauri::command]
fn close_game() -> Result<(), String> {
    launch::close_running()
}

#[tauri::command]
fn pc_specs() -> serde_json::Value {
    overlay::specs()
}

#[tauri::command]
fn sys_stats() -> serde_json::Value {
    overlay::stats()
}
/// Shows the pin panel when something is pinned and the overlay is closed.
#[tauri::command]
fn pins_sync(app: AppHandle) {
    sync_pins(&app);
}
fn sync_pins(app: &AppHandle) {
    let s = library::load(app).settings;
    let overlay_open = app.get_window("overlay").and_then(|o| o.is_visible().ok()).unwrap_or(false);
    overlay::pins_show(app, !s.overlay_pins.is_empty() && !overlay_open);
    let _ = app.emit("pins-changed", ());
}
#[tauri::command]
fn desktop_name() -> String {
    overlay::desktop()
}
/// Adds the overlay key to labwc's own shortcuts.
#[tauri::command]
fn setup_desktop_key(app: AppHandle) -> Result<(), String> {
    let key = library::load(&app).settings.overlay_key;
    overlay::setup_labwc(&key, &instance::overlay_command(), pins_corner(&app))
}

/// The command that opens the overlay, for a keyboard shortcut in the system's settings.
#[tauri::command]
fn overlay_command() -> String {
    instance::overlay_command()
}

#[tauri::command]
fn set_autostart(on: bool) -> Result<(), String> {
    system::set_autostart(on)
}

#[tauri::command]
fn check_shortcut(key: String) -> bool {
    system::shortcut_ok(&key)
}

/// Opens the launcher's data folder (library, settings, account) in the file manager.
#[tauri::command]
fn open_data_folder(app: AppHandle) -> Result<(), String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    launch::open(&dir.to_string_lossy())
}

/// Jace Social: connected?
#[tauri::command]
fn social_status(app: AppHandle) -> bool {
    social::connected(&app)
}

/// Connects to Jace Social through the browser (waits until it's done).
#[tauri::command]
async fn social_connect(app: AppHandle) -> Result<(), String> {
    let a = app.clone();
    tauri::async_runtime::spawn_blocking(move || social::connect(&a, launch::open)).await.map_err(|e| e.to_string())??;
    show_main(&app);
    Ok(())
}

#[tauri::command]
async fn social_disconnect(app: AppHandle) {
    let _ = tauri::async_runtime::spawn_blocking(move || social::disconnect(&app)).await;
}

/// One Jace Social API call (friends, messages, groups, profiles, presence).
#[tauri::command]
async fn social_call(app: AppHandle, method: String, path: String, body: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || social::call(&app, &method, &path, body)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn open_link(url: String) -> Result<(), String> {
    launch::open(&url)
}

#[tauri::command]
fn now_playing(state: tauri::State<AppState>) -> Option<NowPlaying> {
    state.playing.lock().ok()?.game.clone().map(|(id, name, started)| NowPlaying { id, name, started })
}

/// Starts a game. Programs the launcher can follow get the overlay key and their playtime counted.
#[tauri::command]
fn play(app: AppHandle, id: String) -> Result<(), String> {
    if !auth::signed_in(&app) {
        return Err("Sign in with Jace to play.".into());
    }
    let mut data = library::load(&app);
    let game: Game = data.games.iter().find(|g| g.id == id).cloned().ok_or("That game isn't in your library any more.")?;
    let settings = data.settings.clone();
    if let Some(g) = data.games.iter_mut().find(|g| g.id == id) {
        g.last_played = Some(library::now());
        // The first-run script runs this time only.
        g.first_run = None;
    }
    library::save(&app, &data)?;
    // Store games get a play key for achievements (JACE_PLAY_TOKEN); never blocks starting the game.
    let store_id = id.strip_prefix("store-").filter(|x| x.len() == 36).map(String::from);
    launch::set_next_env(vec![]);
    if let Some(gid) = store_id {
        // At most 3 seconds (offline: the game just starts without achievements).
        let (tx, rx) = std::sync::mpsc::channel();
        let (a2, g2) = (app.clone(), gid.clone());
        std::thread::spawn(move || {
            let _ = tx.send(games_site::call(&a2, "POST", "/play/start", Some(serde_json::json!({ "game": g2 }))));
        });
        if let Ok(Ok(v)) = rx.recv_timeout(std::time::Duration::from_secs(3)) {
            if let (Some(t), Some(api)) = (v.get("token").and_then(|t| t.as_str()), v.get("api").and_then(|t| t.as_str())) {
                launch::set_next_env(vec![("JACE_PLAY_TOKEN".into(), t.into()), ("JACE_PLAY_API".into(), api.into()), ("JACE_GAME_ID".into(), gid)]);
            }
        }
    }
    let done_app = app.clone();
    let done_id = id.clone();
    let followed = launch::start(&game, move |seconds| {
        let app = done_app;
        let mut data = library::load(&app);
        if let Some(g) = data.games.iter_mut().find(|g| g.id == done_id) {
            g.playtime += seconds;
        }
        let _ = library::save(&app, &data);
        if let Ok(mut p) = app.state::<AppState>().playing.lock() {
            p.game = None;
        }
        sync_overlay_key(&app);
        overlay::browser_show(&app, false);
        if let Some(o) = app.get_window("overlay") {
            let _ = o.hide();
        }
        show_main(&app);
        let _ = app.emit("game-exited", serde_json::json!({ "id": done_id, "seconds": seconds }));
    })?;
    if followed {
        let state = app.state::<AppState>();
        let mut p = state.playing.lock().map_err(|e| e.to_string())?;
        p.game = Some((game.id.clone(), game.name.clone(), library::now()));
        drop(p);
        sync_overlay_key(&app);
        let _ = app.emit("game-started", NowPlaying { id: game.id.clone(), name: game.name.clone(), started: library::now() });
        if settings.hide_while_playing {
            if let Some(w) = main_window(&app) {
                let _ = w.hide();
            }
        }
    }
    Ok(())
}

/// The signed-in Jace account (checked with Jace), or why there isn't one.
#[tauri::command]
async fn auth_state(app: AppHandle) -> serde_json::Value {
    let check = tauri::async_runtime::spawn_blocking(move || auth::check(&app)).await;
    match check {
        Ok(auth::Check::Ok(u)) => serde_json::json!({ "user": u }),
        Ok(auth::Check::Offline(u)) => serde_json::json!({ "user": u, "offline": true }),
        Ok(auth::Check::Banned) => serde_json::json!({ "user": null, "banned": true }),
        _ => serde_json::json!({ "user": null }),
    }
}

/// Signs in with Jace in the browser (waits until it comes back).
#[tauri::command]
async fn auth_sign_in(app: AppHandle) -> Result<auth::User, String> {
    let a = app.clone();
    let user = tauri::async_runtime::spawn_blocking(move || auth::sign_in(&a, launch::open)).await.map_err(|e| e.to_string())??;
    show_main(&app);
    Ok(user)
}

#[tauri::command]
fn auth_sign_out(app: AppHandle) {
    auth::sign_out(&app);
}

#[tauri::command]
fn overlay_toggle(app: AppHandle) {
    toggle_overlay(&app);
}

#[tauri::command]
fn setup_state(state: tauri::State<AppState>) -> setup::SetupState {
    setup::state(state.uninstall)
}

#[tauri::command]
fn setup_install(app: AppHandle, dir: String, menu: bool, desktop: bool) -> Result<(), String> {
    let exe = setup::install(&dir, menu, desktop)?;
    setup::start_installed(&exe)?;
    app.exit(0);
    Ok(())
}

#[tauri::command]
fn setup_uninstall(app: AppHandle, remove_library: bool) -> Result<(), String> {
    setup::uninstall(remove_library)?;
    app.exit(0);
    Ok(())
}

#[tauri::command]
fn app_info() -> serde_json::Value {
    serde_json::json!({ "version": env!("CARGO_PKG_VERSION"), "os": setup::os() })
}

/// Adds a Steam game or a found app the first time it's seen (used by the page, kept
/// here so two quick scans can't add one twice).
#[tauri::command]
fn library_add(app: AppHandle, games: Vec<Game>) -> Result<Data, String> {
    let mut data = library::load(&app);
    for mut g in games {
        let dup = data.games.iter().any(|x| x.id == g.id || (x.kind == g.kind && x.target == g.target && x.args == g.args));
        if dup {
            continue;
        }
        if g.added == 0 {
            g.added = library::now();
        }
        data.games.push(g);
    }
    library::save(&app, &data)?;
    Ok(data)
}

pub fn run() {
    // Linux: the WebKit inside the AppImage crashes on some machines when video hands frames
    // to the system's GPU library through DMA-BUF. Video takes the safe path; the rest of the
    // drawing keeps DMA-BUF (turning that off breaks see-through windows like the overlay).
    #[cfg(target_os = "linux")]
    for var in ["WEBKIT_GST_DMABUF_SINK_DISABLED", "WEBKIT_GST_DISABLE_GL_SINK"] {
        if std::env::var_os(var).is_none() {
            std::env::set_var(var, "1");
        }
    }
    // If the launcher ever crashes, say why in crash.log (in the launcher's data folder).
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(dir) = dirs::data_dir().map(|d| d.join("company.jace.gameslauncher")) {
            let _ = std::fs::create_dir_all(&dir);
            let line = format!("{} v{}: {info}\n", library::now(), env!("CARGO_PKG_VERSION"));
            let path = dir.join("crash.log");
            let old = std::fs::read_to_string(&path).unwrap_or_default();
            let keep: String = old.lines().rev().take(50).collect::<Vec<_>>().into_iter().rev().map(|l| format!("{l}\n")).collect();
            let _ = std::fs::write(&path, keep + &line);
        }
        default_hook(info);
    }));
    let uninstall = std::env::args().any(|a| a == "--uninstall");
    // A newer (or different) copy closes an older running one and carries on.
    if !uninstall {
        instance::take_over();
    }
    tauri::Builder::default()
        // Opening the launcher again brings it to the front; "--overlay" opens the overlay instead
        // (for a keyboard shortcut set in the system's settings, where apps can't grab keys, like Wayland).
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if args.iter().any(|a| a == "--overlay") {
                toggle_overlay(app);
            } else {
                show_main(app);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_overlay(app);
                    }
                })
                .build(),
        )
        .manage(AppState { playing: Mutex::new(Playing::default()), uninstall })
        .setup(|app| {
            if let Ok(d) = app.path().app_data_dir() {
                let _ = proton::DATA.set(d);
            }
            let show = MenuItem::with_id(app, "show", "Open Jace Games", true, None::<&str>)?;
            let overlay = MenuItem::with_id(app, "overlay", "Overlay", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &overlay, &quit])?;
            let mut tray = TrayIconBuilder::new().menu(&menu).tooltip("Jace Games Launcher").on_menu_event(|app, e| match e.id.as_ref() {
                "show" => show_main(app),
                "overlay" => toggle_overlay(app),
                "quit" => app.exit(0),
                _ => {}
            });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            let _ = tray.build(app);
            sync_overlay_key(app.handle());
            sync_pins(app.handle());
            // Started with the computer (--minimized), or set to start hidden: stay in the tray.
            let s = library::load(app.handle()).settings;
            if std::env::args().any(|a| a == "--minimized") || s.start_minimized {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the overlay just hides it; so does closing the launcher with "keep in the tray" on.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let to_tray = window.label() == "main" && library::load(window.app_handle()).settings.close_to_tray;
                if window.label() == "overlay" || to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                    if window.label() == "overlay" {
                        sync_pins(window.app_handle());
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            library_get,
            library_save,
            library_add,
            steam_scan,
            detect_scan,
            oneclient_status,
            oneclient_open,
            open_link,
            rate_games,
            social_status,
            social_connect,
            social_disconnect,
            social_call,
            games_call,
            games_upload,
            download_game,
            default_download_dir,
            set_autostart,
            update_check,
            update_install,
            notify,
            overlay_command,
            overlay_sync,
            ob_open,
            ob_bounds,
            ob_close,
            ob_show,
            ob_go,
            ob_url,
            sys_stats,
            pc_specs,
            download_control,
            delete_game_files,
            picture_from_file,
            close_game,
            pins_sync,
            desktop_name,
            setup_desktop_key,
            check_shortcut,
            open_data_folder,
            play,
            now_playing,
            overlay_toggle,
            auth_state,
            auth_sign_in,
            auth_sign_out,
            setup_state,
            setup_install,
            setup_uninstall,
            app_info,
            proton_versions,
            steam_achievements,
            steam_not_installed,
            steam_install,
            steam_status,
            steam_get,
            steam_store
        ])
        .run(tauri::generate_context!())
        .expect("Jace Games Launcher couldn't start");
}
