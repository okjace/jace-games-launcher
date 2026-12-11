//! Signing in with Jace (required to use the launcher and its store).
//!
//! A desktop app can't keep a secret, so this is OAuth with PKCE (RFC 7636) and a
//! loopback redirect (RFC 8252): the browser opens Jace's sign-in page, Jace sends the
//! browser back to http://127.0.0.1:47823/callback on this computer, the launcher
//! answers that one request, then swaps the code (plus its PKCE verifier) for a token.
//! The token is kept in the launcher's data folder, readable only by you.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

pub const JACE: &str = "https://jace.company";
/// The launcher's app in Jace (Manage → Developers). Public: PKCE apps have no secret.
pub const CLIENT_ID: &str = match option_env!("JACE_LAUNCHER_CLIENT_ID") {
    Some(id) => id,
    None => "1bef247f-4a98-4ea5-8e8c-6fa4355d9b0d",
};
const PORT: u16 = 47823;
const REDIRECT: &str = "http://127.0.0.1:47823/callback";

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct User {
    pub id: String,
    pub username: String,
    pub picture: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Saved {
    token: String,
    user: User,
}

fn file(app: &AppHandle) -> PathBuf {
    let dir = app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir());
    let _ = fs::create_dir_all(&dir);
    dir.join("account.json")
}

fn load(app: &AppHandle) -> Option<Saved> {
    serde_json::from_str(&fs::read_to_string(file(app)).ok()?).ok()
}

fn store(app: &AppHandle, s: &Saved) -> Result<(), String> {
    let path = file(app);
    fs::write(&path, serde_json::to_string(s).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// The saved Jace access token (for game.jace.company's API).
pub fn token(app: &AppHandle) -> Option<String> {
    load(app).map(|s| s.token)
}

/// Whether an account is saved (the real check with Jace happens when the launcher opens).
pub fn signed_in(app: &AppHandle) -> bool {
    load(app).is_some()
}

pub fn sign_out(app: &AppHandle) {
    let _ = fs::remove_file(file(app));
}

fn random(n: usize) -> String {
    let mut bytes = vec![0u8; n];
    getrandom::fill(&mut bytes).expect("no randomness on this computer");
    URL_SAFE_NO_PAD.encode(bytes)
}

#[derive(Deserialize)]
struct Info {
    sub: String,
    username: Option<String>,
    picture: Option<String>,
    #[serde(default)]
    banned: bool,
}

pub enum Check {
    Ok(User),
    SignedOut,
    Banned,
    /// Couldn't reach Jace: keep the saved account (works offline).
    Offline(User),
}

fn userinfo(token: &str) -> Result<Info, (u16, String)> {
    match ureq::get(&format!("{JACE}/api/oauth/userinfo")).header("Authorization", &format!("Bearer {token}")).call() {
        Ok(mut r) => r.body_mut().read_json::<Info>().map_err(|e| (0, e.to_string())),
        Err(ureq::Error::StatusCode(code)) => Err((code, String::new())),
        Err(e) => Err((0, e.to_string())),
    }
}

/// The signed-in account, checked with Jace (a revoked token or a ban signs out).
pub fn check(app: &AppHandle) -> Check {
    let Some(saved) = load(app) else { return Check::SignedOut };
    match userinfo(&saved.token) {
        Ok(info) if info.banned => {
            sign_out(app);
            Check::Banned
        }
        Ok(info) => {
            let user = User { id: info.sub, username: info.username.unwrap_or(saved.user.username.clone()), picture: info.picture };
            let _ = store(app, &Saved { token: saved.token, user: user.clone() });
            Check::Ok(user)
        }
        Err((401, _)) | Err((403, _)) => {
            sign_out(app);
            Check::SignedOut
        }
        Err(_) => Check::Offline(saved.user),
    }
}

/// Signs in: opens Jace in the browser and waits (up to 5 minutes) for it to come back.
pub fn sign_in(app: &AppHandle, open: impl Fn(&str) -> Result<(), String>) -> Result<User, String> {
    let listener = TcpListener::bind(("127.0.0.1", PORT)).map_err(|_| "Another sign-in is already waiting. Finish it in your browser, or restart the launcher.".to_string())?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let verifier = random(48);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let state = random(18);
    let url = format!(
        "{JACE}/oauth/authorize?response_type=code&client_id={CLIENT_ID}&redirect_uri={}&scope=profile&state={state}&code_challenge={challenge}&code_challenge_method=S256",
        urlencode(REDIRECT)
    );
    open(&url)?;

    let started = Instant::now();
    let (code, stream) = loop {
        if started.elapsed() > Duration::from_secs(300) {
            return Err("Sign-in timed out. Try again.".into());
        }
        let (stream, _) = match listener.accept() {
            Ok(s) => s,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(150));
                continue;
            }
            Err(e) => return Err(e.to_string()),
        };
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let mut line = String::new();
        let _ = BufReader::new(&stream).read_line(&mut line);
        // GET /callback?code=…&state=… HTTP/1.1
        let path = line.split_whitespace().nth(1).unwrap_or("").to_string();
        if !path.starts_with("/callback") {
            let mut s = stream;
            let _ = s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            continue;
        }
        let q = query(&path);
        let get = |k: &str| q.iter().find(|(a, _)| a == k).map(|(_, v)| v.clone());
        if get("state").as_deref() != Some(state.as_str()) {
            reply(stream, false, "That sign-in link didn't match. Go back to the launcher and try again.");
            return Err("Sign-in didn't match. Try again.".into());
        }
        if let Some(err) = get("error") {
            reply(stream, false, "Sign-in was cancelled. You can close this tab.");
            return Err(if err == "access_denied" { "Sign-in was cancelled.".into() } else { format!("Jace said: {err}") });
        }
        match get("code") {
            Some(c) => break (c, stream),
            None => {
                reply(stream, false, "Something went wrong. Go back to the launcher and try again.");
                return Err("Jace didn't send a code.".into());
            }
        }
    };

    let token = ureq::post(&format!("{JACE}/api/oauth/token"))
        .send_form([("grant_type", "authorization_code"), ("code", code.as_str()), ("redirect_uri", REDIRECT), ("client_id", CLIENT_ID), ("code_verifier", verifier.as_str())])
        .map_err(|e| format!("Couldn't finish signing in: {e}"))
        .and_then(|mut r| r.body_mut().read_json::<serde_json::Value>().map_err(|e| e.to_string()))
        .and_then(|v| v.get("access_token").and_then(|t| t.as_str()).map(String::from).ok_or_else(|| "Jace didn't send a token.".to_string()));
    let token = match token {
        Ok(t) => t,
        Err(e) => {
            reply(stream, false, "Couldn't finish signing in. Go back to the launcher and try again.");
            return Err(e);
        }
    };
    let info = userinfo(&token).map_err(|(c, e)| format!("Couldn't read your Jace account ({c} {e})"))?;
    if info.banned {
        reply(stream, false, "This Jace account is banned.");
        return Err("This Jace account is banned.".into());
    }
    let user = User { id: info.sub, username: info.username.unwrap_or_else(|| "Jace user".into()), picture: info.picture };
    store(app, &Saved { token, user: user.clone() })?;
    reply(stream, true, &format!("Signed in as {}. You can close this tab and go back to the launcher.", html(&user.username)));
    Ok(user)
}

fn reply(mut stream: std::net::TcpStream, ok: bool, text: &str) {
    let body = format!(
        "<!doctype html><meta charset=utf-8><title>Jace Games Launcher</title><body style=\"margin:0;min-height:100vh;display:grid;place-items:center;background:#16181d;color:#e6e8eb;font-family:system-ui,sans-serif\"><div style=\"text-align:center;max-width:420px;padding:24px\"><div style=\"font-size:44px\">{}</div><h1 style=\"font-size:20px\">Jace Games Launcher</h1><p style=\"color:#8b919c\">{text}</p></div>",
        if ok { "✅" } else { "⚠️" }
    );
    let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes());
}

fn html(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn urlencode(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

fn query(path: &str) -> Vec<(String, String)> {
    let q = path.split_once('?').map(|(_, q)| q).unwrap_or("");
    q.split('&')
        .filter_map(|kv| kv.split_once('='))
        .map(|(k, v)| (decode(k), decode(v)))
        .collect()
}

fn decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < b.len() => {
                if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                    out.push(v);
                    i += 2;
                }
            }
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}
