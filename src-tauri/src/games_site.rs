//! game.jace.company from the launcher: your Jace Games profile (and uploading its
//! pictures), sent with your Jace sign-in (the site checks the token with Jace).

use serde_json::Value;
use std::fs;
use tauri::AppHandle;

pub const SITE: &str = "https://game.jace.company";

fn auth(app: &AppHandle) -> Result<String, String> {
    crate::auth::token(app).map(|t| format!("Bearer {t}")).ok_or_else(|| "Sign in with Jace first.".to_string())
}

/// One call to the site's API (path under /api).
pub fn call(app: &AppHandle, method: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
    if !path.starts_with('/') || path.contains("..") {
        return Err("Bad path.".into());
    }
    let url = format!("{SITE}/api{path}");
    let a = auth(app)?;
    let res = match method {
        "GET" => ureq::get(&url).header("Authorization", &a).config().http_status_as_error(false).build().call(),
        "DELETE" => ureq::delete(&url).header("Authorization", &a).config().http_status_as_error(false).build().call(),
        m => {
            let req = if m == "PATCH" { ureq::patch(&url) } else { ureq::post(&url) };
            req.header("Authorization", &a).config().http_status_as_error(false).build().send_json(body.unwrap_or_else(|| serde_json::json!({})))
        }
    };
    let mut res = res.map_err(|e| format!("Couldn't reach game.jace.company: {e}"))?;
    let status = res.status().as_u16();
    let v: Value = res.body_mut().read_json().unwrap_or(Value::Null);
    if status >= 400 {
        return Err(v.get("error").and_then(|e| e.as_str()).map(String::from).unwrap_or_else(|| format!("game.jace.company said {status}")));
    }
    Ok(v)
}

/// Uploads a picture from this computer (PNG, JPG, GIF or WebP, up to 5 MB); returns its path on the site.
pub fn upload_picture(app: &AppHandle, file: &str) -> Result<String, String> {
    let bytes = fs::read(file).map_err(|e| format!("Couldn't read that file: {e}"))?;
    let lower = file.to_lowercase();
    let kind = if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else {
        return Err("Pick a PNG, JPG, GIF or WebP picture.".into());
    };
    if bytes.len() > 5 * 1024 * 1024 {
        return Err("Pictures can be at most 5 MB.".into());
    }
    let start = call(app, "POST", "/profiles/upload", Some(serde_json::json!({ "type": kind, "size": bytes.len() })))?;
    let (path, url) = (
        start.get("path").and_then(|v| v.as_str()).ok_or("The site didn't start the upload.")?.to_string(),
        start.get("uploadUrl").and_then(|v| v.as_str()).ok_or("The site didn't start the upload.")?.to_string(),
    );
    // Development sites hand out a path on themselves; production a signed storage link.
    let target = if url.starts_with('/') { format!("{SITE}{url}") } else { url };
    ureq::put(&target).header("Content-Type", kind).send(&bytes[..]).map_err(|e| format!("The upload didn't finish: {e}"))?;
    Ok(path)
}
