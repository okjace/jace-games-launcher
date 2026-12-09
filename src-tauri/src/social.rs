//! Jace Social (friends, messages, group chats, profiles, online status) for the launcher.
//!
//! Connecting: Jace Social hands out a sign-in link and a poll key (POST /api/v1/auth/jace),
//! the browser signs in with Jace, and the launcher polls until Jace Social has a session
//! for it. Every call goes through here, so the session token never reaches the window.

use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

pub const SOCIAL: &str = "https://jace-social.vercel.app";

fn file(app: &AppHandle) -> PathBuf {
    let dir = app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir());
    let _ = fs::create_dir_all(&dir);
    dir.join("social.json")
}

fn token(app: &AppHandle) -> Option<String> {
    let v: Value = serde_json::from_str(&fs::read_to_string(file(app)).ok()?).ok()?;
    v.get("token").and_then(|t| t.as_str()).map(String::from)
}

fn save(app: &AppHandle, token: &str) -> Result<(), String> {
    let path = file(app);
    fs::write(&path, serde_json::json!({ "token": token }).to_string()).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

pub fn disconnect(app: &AppHandle) {
    if let Some(t) = token(app) {
        let _ = ureq::post(&format!("{SOCIAL}/api/v1/auth/signout")).header("Authorization", &format!("Bearer {t}")).send_empty();
    }
    let _ = fs::remove_file(file(app));
}

pub fn connected(app: &AppHandle) -> bool {
    token(app).is_some()
}

fn read(r: Result<ureq::http::Response<ureq::Body>, ureq::Error>) -> Result<Value, (u16, String)> {
    match r {
        Ok(mut res) => res.body_mut().read_json::<Value>().map_err(|e| (0, e.to_string())),
        Err(ureq::Error::StatusCode(code)) => Err((code, String::new())),
        Err(e) => Err((0, e.to_string())),
    }
}

/// Connects to Jace Social (opens the browser; waits up to 5 minutes).
pub fn connect(app: &AppHandle, open: impl Fn(&str) -> Result<(), String>) -> Result<(), String> {
    let start = read(ureq::post(&format!("{SOCIAL}/api/v1/auth/jace")).send_json(serde_json::json!({}))).map_err(|(c, e)| format!("Couldn't reach Jace Social ({c} {e})"))?;
    let (url, state, key) = (
        start.get("url").and_then(|v| v.as_str()).ok_or("Jace Social didn't send a sign-in link.")?,
        start.get("state").and_then(|v| v.as_str()).unwrap_or_default().to_string(),
        start.get("poll_key").and_then(|v| v.as_str()).unwrap_or_default().to_string(),
    );
    open(url)?;
    let began = Instant::now();
    while began.elapsed() < Duration::from_secs(300) {
        std::thread::sleep(Duration::from_millis(1500));
        let res = ureq::get(&format!("{SOCIAL}/api/v1/auth/jace/poll")).query("state", &state).query("key", &key).config().http_status_as_error(false).build().call();
        let Ok(mut res) = res else { continue };
        let status = res.status().as_u16();
        let body: Value = res.body_mut().read_json().unwrap_or(Value::Null);
        if status >= 400 {
            return Err(body.get("error").and_then(|e| e.as_str()).unwrap_or("Couldn't connect to Jace Social.").to_string());
        }
        if body.get("pending").and_then(|p| p.as_bool()) == Some(true) {
            continue;
        }
        let t = body.get("token").and_then(|t| t.as_str()).ok_or("Jace Social didn't send a session.")?;
        return save(app, t);
    }
    Err("Connecting to Jace Social timed out. Try again.".into())
}

/// One Jace Social API call (path under /api/v1). A 401 means the session ended: disconnects.
pub fn call(app: &AppHandle, method: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
    let t = token(app).ok_or("not_connected")?;
    if !path.starts_with('/') || path.contains("..") {
        return Err("Bad path.".into());
    }
    let url = format!("{SOCIAL}/api/v1{path}");
    let auth = format!("Bearer {t}");
    let res = match (method, body) {
        ("GET", _) => ureq::get(&url).header("Authorization", &auth).config().http_status_as_error(false).build().call(),
        ("DELETE", _) => ureq::delete(&url).header("Authorization", &auth).config().http_status_as_error(false).build().call(),
        (m, b) => {
            let req = match m {
                "PATCH" => ureq::patch(&url),
                "PUT" => ureq::put(&url),
                _ => ureq::post(&url),
            };
            req.header("Authorization", &auth).config().http_status_as_error(false).build().send_json(b.unwrap_or_else(|| serde_json::json!({})))
        }
    };
    let mut res = res.map_err(|e| format!("Couldn't reach Jace Social: {e}"))?;
    let status = res.status().as_u16();
    let v: Value = res.body_mut().read_json().unwrap_or(Value::Null);
    if status == 401 {
        let _ = fs::remove_file(file(app));
        return Err("not_connected".into());
    }
    if status >= 400 {
        return Err(v.get("error").and_then(|e| e.as_str()).map(String::from).unwrap_or_else(|| format!("Jace Social said {status}")));
    }
    Ok(v)
}
