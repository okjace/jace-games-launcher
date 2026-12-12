//! The overlay's extras: a built-in browser (a real web view inside the overlay window),
//! the pin panel (pinned things you always see in game, in a corner; clicks pass through it),
//! system stats, and setting up the overlay key with the desktop (labwc).
//!
//! The browser loads ordinary websites, which never get the launcher's commands: Tauri only
//! gives those to the launcher's own pages (no "remote" capability is granted).

use std::fs;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewBuilder, WebviewUrl};

const BROWSER: &str = "overlay-browser";
/// Opening the browser takes a moment; only one can be made at a time (a second request while
/// it's being made used to make another, which broke it).
static CREATING: Mutex<()> = Mutex::new(());
/// Pages ask to close the overlay (Esc) by going here; it's caught, never loaded.
const CLOSE_URL: &str = "https://close.jace-games-overlay.invalid/";
const ESC_SCRIPT: &str = r#"window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !document.fullscreenElement && !document.pointerLockElement) location.href = "https://close.jace-games-overlay.invalid/";
}, true);"#;
const ADBLOCK: &str = include_str!("adblock.js");

fn parse(url: &str) -> Result<tauri::Url, String> {
    let u = url.trim();
    let full = if u.contains("://") {
        u.to_string()
    } else if u.contains('.') && !u.contains(' ') {
        format!("https://{u}")
    } else {
        format!("https://duckduckgo.com/?q={}", u.replace(' ', "+"))
    };
    let parsed = tauri::Url::parse(&full).map_err(|e| e.to_string())?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("Only web pages can open here.".into());
    }
    Ok(parsed)
}

/// Opens (or moves to) a page in the overlay's browser, placed at the given spot of the overlay.
pub fn browser_open(app: &AppHandle, url: &str, x: f64, y: f64, w: f64, h: f64, adblock: bool) -> Result<String, String> {
    let url = parse(url)?;
    let _creating = CREATING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(wv) = app.get_webview(BROWSER) {
        wv.navigate(url.clone()).map_err(|e| e.to_string())?;
        let _ = wv.set_position(LogicalPosition::new(x, y));
        let _ = wv.set_size(LogicalSize::new(w.max(50.0), h.max(50.0)));
        let _ = wv.show();
        let _ = wv.set_focus();
        return Ok(url.to_string());
    }
    let window = app.get_window("overlay").ok_or("The overlay isn't open.")?;
    let nav_app = app.clone();
    let esc_app = app.clone();
    let mut builder = WebviewBuilder::new(BROWSER, WebviewUrl::External(url.clone())).initialization_script(ESC_SCRIPT);
    if adblock {
        builder = builder.initialization_script(ADBLOCK);
    }
    let builder = builder
        // Only web pages (no file:, javascript: or app links). Esc in a page closes the overlay.
        .on_navigation(move |u| {
            if u.as_str().starts_with(CLOSE_URL) {
                let _ = esc_app.emit("overlay-esc", ());
                return false;
            }
            matches!(u.scheme(), "https" | "http" | "about" | "blob" | "data")
        })
        // Pop-ups and "open in new tab" links open right here instead of a new window.
        .on_new_window(move |u, _| {
            if matches!(u.scheme(), "https" | "http") {
                if let Some(wv) = nav_app.get_webview(BROWSER) {
                    let _ = wv.navigate(u);
                }
            }
            tauri::webview::NewWindowResponse::Deny
        })
        // No downloads from the overlay's browser.
        .on_download(|_, _| false)
        // The address bar follows the page.
        .on_page_load(|wv, p| {
            let _ = wv.app_handle().emit("ob-url", p.url().to_string());
        });
    window.add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(w.max(50.0), h.max(50.0))).map_err(|e| e.to_string())?;
    Ok(url.to_string())
}

pub fn browser_bounds(app: &AppHandle, x: f64, y: f64, w: f64, h: f64) {
    if let Some(wv) = app.get_webview(BROWSER) {
        let _ = wv.set_position(LogicalPosition::new(x, y));
        let _ = wv.set_size(LogicalSize::new(w.max(50.0), h.max(50.0)));
    }
}

/// Closes the browser (so the next one picks up a changed ad blocker setting).
pub fn browser_close(app: &AppHandle) {
    if let Some(wv) = app.get_webview(BROWSER) {
        let _ = wv.close();
    }
}

pub fn browser_show(app: &AppHandle, show: bool) {
    if let Some(wv) = app.get_webview(BROWSER) {
        let _ = if show { wv.show() } else { wv.hide() };
    }
}

/// back, forward or reload; returns the page now showing.
pub fn browser_go(app: &AppHandle, action: &str) -> Option<String> {
    let wv = app.get_webview(BROWSER)?;
    let js = match action {
        "back" => "history.back()",
        "forward" => "history.forward()",
        _ => "location.reload()",
    };
    let _ = wv.eval(js);
    wv.url().ok().map(|u| u.to_string())
}

pub fn browser_url(app: &AppHandle) -> Option<String> {
    app.get_webview(BROWSER)?.url().ok().map(|u| u.to_string())
}

/// The pin panel: shown in the top-right corner, on top, and clicks go through it to the game.
pub fn pins_show(app: &AppHandle, show: bool) {
    let Some(w) = app.get_webview_window("pins") else { return };
    if !show {
        let _ = w.hide();
        return;
    }
    if let Ok(Some(m)) = w.primary_monitor() {
        let scale = m.scale_factor();
        let size = m.size().to_logical::<f64>(scale);
        let pos = m.position().to_logical::<f64>(scale);
        let _ = w.set_position(LogicalPosition::new(pos.x + size.width - 336.0, pos.y + 16.0));
    }
    // Show first: on Linux the window must exist on screen before clicks can pass through it
    // (asking earlier crashes the windowing library).
    let _ = w.show();
    let _ = w.set_always_on_top(true);
    let _ = w.set_ignore_cursor_events(true);
}

static SYS: Mutex<Option<sysinfo::System>> = Mutex::new(None);

/// CPU use (%), memory used and total (GB), for the overlay's System tab and pins.
pub fn stats() -> serde_json::Value {
    let mut guard = SYS.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        *guard = sysinfo::System::new().ok();
    }
    let Some(sys) = guard.as_mut() else { return serde_json::json!({}) };
    sys.refresh_cpu_usage();
    sys.refresh_memory();
    let gb = |b: u64| (b as f64 / 1_073_741_824.0 * 10.0).round() / 10.0;
    serde_json::json!({ "cpu": sys.global_cpu_usage().round(), "mem_used": gb(sys.used_memory()), "mem_total": gb(sys.total_memory()) })
}

/// This computer, for store reviews: system, processor and memory.
pub fn specs() -> serde_json::Value {
    let mut guard = SYS.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        *guard = sysinfo::System::new().ok();
    }
    let Some(sys) = guard.as_mut() else { return serde_json::json!({}) };
    sys.refresh_cpu_all();
    sys.refresh_memory();
    let cpu = sys.cpus().first().map(|c| c.brand().trim().to_string()).unwrap_or_default();
    let mem = (sys.total_memory() as f64 / 1_073_741_824.0).round();
    serde_json::json!({ "os": sysinfo::System::long_os_version().unwrap_or_default(), "cpu": cpu, "memory": format!("{mem} GB") })
}

/// "Ctrl+Shift+O" → labwc's "C-S-o".
fn labwc_key(key: &str) -> Option<String> {
    let mut mods = vec![];
    let mut main = None;
    for part in key.split('+') {
        match part {
            "Ctrl" | "Control" | "CommandOrControl" => mods.push("C"),
            "Shift" => mods.push("S"),
            "Alt" => mods.push("A"),
            "Super" | "Meta" | "Cmd" => mods.push("W"),
            k => main = Some(if k.len() == 1 { k.to_lowercase() } else { k.to_string() }),
        }
    }
    let main = main?;
    Some(if mods.is_empty() { main } else { format!("{}-{main}", mods.join("-")) })
}

pub fn desktop() -> String {
    std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default().to_lowercase()
}

/// Adds the overlay key to labwc's own shortcuts (works in every app), after backing up rc.xml,
/// then tells labwc to reload. Replaces an earlier one this launcher added.
pub fn setup_labwc(key: &str, command: &str, corner: (i32, i32)) -> Result<(), String> {
    if !desktop().contains("labwc") {
        return Err("This only works on the labwc desktop.".into());
    }
    let k = labwc_key(key).ok_or("That key can't be used.")?;
    let dir = dirs::config_dir().ok_or("No config folder.")?.join("labwc");
    let rc = dir.join("rc.xml");
    let _ = fs::create_dir_all(&dir);
    let old = fs::read_to_string(&rc).unwrap_or_else(|_| "<?xml version=\"1.0\"?>\n<labwc_config>\n</labwc_config>\n".into());
    let text = with_rules(&with_bind(&old, &k, command)?, corner)?;
    if text == old {
        return Ok(()); // already there
    }
    // Back up the original once (before the launcher ever changed it).
    let backup = dir.join("rc.xml.before-jace-games");
    if fs::metadata(&rc).is_ok() && fs::metadata(&backup).is_err() {
        fs::copy(&rc, &backup).map_err(|e| format!("Couldn't back up rc.xml: {e}"))?;
    }
    fs::write(&rc, text).map_err(|e| e.to_string())?;
    let _ = std::process::Command::new("labwc").arg("--reconfigure").status();
    Ok(())
}

fn bind_text(k: &str, command: &str) -> String {
    let cmd = command.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;");
    format!("<!-- jace-games-overlay --><keybind key=\"{k}\"><action name=\"Execute\" command=\"{cmd}\" /></keybind><!-- /jace-games-overlay -->")
}

/// Window rules: the pin panel and the overlay stay on top of other windows (on Wayland apps
/// can't do that themselves), and the pin panel goes to the top-right corner.
fn rules_text(corner: (i32, i32)) -> String {
    format!(
        "<!-- jace-games-rules --><windowRule identifier=\"jace-games-launcher\" title=\"Jace Games pins\" skipTaskbar=\"yes\" skipWindowSwitcher=\"yes\" ignoreFocusRequest=\"yes\"><action name=\"ToggleAlwaysOnTop\" /><action name=\"MoveTo\" x=\"{}\" y=\"{}\" /></windowRule><windowRule identifier=\"jace-games-launcher\" title=\"Jace Games overlay\" skipTaskbar=\"yes\" skipWindowSwitcher=\"yes\"><action name=\"ToggleAlwaysOnTop\" /></windowRule><!-- /jace-games-rules -->",
        corner.0, corner.1
    )
}

fn strip(text: &str, start: &str, end: &str) -> String {
    let mut t = text.to_string();
    if let (Some(a), Some(b)) = (t.find(start), t.find(end)) {
        if a < b {
            t.replace_range(a..b + end.len(), "");
        }
    }
    t
}

fn with_rules(text: &str, corner: (i32, i32)) -> Result<String, String> {
    let mut text = strip(text, "<!-- jace-games-rules -->", "<!-- /jace-games-rules -->");
    let rules = rules_text(corner);
    if let Some(i) = text.find("<windowRules>") {
        text.insert_str(i + "<windowRules>".len(), &format!("\n    {rules}"));
    } else if let Some(i) = text.rfind("</labwc_config>") {
        text.insert_str(i, &format!("  <windowRules>\n    {rules}\n  </windowRules>\n"));
    } else {
        return Err("labwc's rc.xml doesn't look right, so it was left alone.".into());
    }
    Ok(text)
}

/// Takes out the keybind this launcher added (overlay turned off).
pub fn remove_labwc() {
    let Some(rc) = dirs::config_dir().map(|d| d.join("labwc").join("rc.xml")) else { return };
    let Ok(text) = fs::read_to_string(&rc) else { return };
    let t = strip(&strip(&text, "<!-- jace-games-overlay -->", "<!-- /jace-games-overlay -->"), "<!-- jace-games-rules -->", "<!-- /jace-games-rules -->");
    if t != text && fs::write(&rc, t).is_ok() {
        let _ = std::process::Command::new("labwc").arg("--reconfigure").status();
    }
}

/// rc.xml with our keybind in it (replacing one we added before).
fn with_bind(text: &str, k: &str, command: &str) -> Result<String, String> {
    let mut text = text.to_string();
    if let (Some(a), Some(b)) = (text.find("<!-- jace-games-overlay -->"), text.find("<!-- /jace-games-overlay -->")) {
        if a < b {
            text.replace_range(a..b + "<!-- /jace-games-overlay -->".len(), "");
        }
    }
    let bind = bind_text(k, command);
    if let Some(i) = text.find("<keyboard>") {
        text.insert_str(i + "<keyboard>".len(), &format!("\n    {bind}"));
    } else if let Some(i) = text.rfind("</labwc_config>") {
        text.insert_str(i, &format!("  <keyboard>\n    {bind}\n  </keyboard>\n"));
    } else {
        return Err("labwc's rc.xml doesn't look right, so it was left alone.".into());
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keys() {
        assert_eq!(labwc_key("Ctrl+Shift+O").as_deref(), Some("C-S-o"));
        assert_eq!(labwc_key("Shift+Tab").as_deref(), Some("S-Tab"));
        assert_eq!(labwc_key("Super+F1").as_deref(), Some("W-F1"));
    }
    #[test]
    fn binds() {
        let base = "<?xml version=\"1.0\"?>\n<labwc_config>\n  <keyboard>\n    <keybind key=\"W-Return\"><action name=\"Execute\" command=\"foot\" /></keybind>\n  </keyboard>\n</labwc_config>\n";
        let once = with_bind(base, "C-S-o", "/a b/app --overlay").unwrap();
        assert!(once.contains("W-Return") && once.contains("key=\"C-S-o\"") && once.matches("jace-games-overlay -->").count() == 2);
        let twice = with_bind(&once, "S-Tab", "/a b/app --overlay").unwrap();
        assert!(!twice.contains("C-S-o") && twice.contains("S-Tab") && twice.matches("<!-- jace-games-overlay -->").count() == 1);
        let empty = with_bind("<labwc_config>\n</labwc_config>\n", "C-S-o", "x").unwrap();
        assert!(empty.contains("<keyboard>") && empty.ends_with("</labwc_config>\n"));
        assert!(with_bind("garbage", "C-S-o", "x").is_err());
        let r1 = with_rules(&twice, (1584, 16)).unwrap();
        let r2 = with_rules(&r1, (1000, 16)).unwrap();
        assert!(r2.contains("<windowRules>") && r2.contains("x=\"1000\"") && !r2.contains("1584") && r2.matches("<!-- jace-games-rules -->").count() == 1);
        assert!(r2.find("</windowRules>").unwrap() < r2.find("</labwc_config>").unwrap());
        assert!(r2.find("</keyboard>").unwrap() < r2.find("<windowRules>").unwrap());
        println!("{r2}");
        println!("{twice}");
    }
}
