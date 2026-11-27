//! WhatsApp-style Google Drive backups.
//!
//! Uses the hidden per-app `appDataFolder` (scope `drive.appdata`): the app
//! can only see its own file, and the user's other Drive files stay off-limits.
//! The uploaded file is the already-encrypted vault, so Google only ever
//! stores ciphertext.

use std::time::Duration;

use anyhow::{anyhow, bail, Context, Result};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use url::Url;

use crate::state::BACKUP_FILE_NAME;

const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
const USERINFO_URL: &str = "https://openidconnect.googleapis.com/v1/userinfo";
const FILES_URL: &str = "https://www.googleapis.com/drive/v3/files";
const UPLOAD_URL: &str = "https://www.googleapis.com/upload/drive/v3/files";
const SCOPES: &str = "https://www.googleapis.com/auth/drive.appdata openid email";

#[derive(Clone)]
pub struct OAuthClient {
    pub client_id: String,
    pub client_secret: String,
}

impl OAuthClient {
    /// Desktop OAuth clients can't keep a secret; Google still requires one,
    /// so it may be baked in at build time or entered in Settings.
    pub fn resolve(id: Option<&str>, secret: Option<&str>) -> Result<Self> {
        let client_id = id
            .map(str::to_string)
            .or_else(|| option_env!("EASY2FA_GOOGLE_CLIENT_ID").map(str::to_string))
            .filter(|s| !s.is_empty());
        let client_secret = secret
            .map(str::to_string)
            .or_else(|| option_env!("EASY2FA_GOOGLE_CLIENT_SECRET").map(str::to_string))
            .unwrap_or_default();
        match client_id {
            Some(client_id) => Ok(Self { client_id, client_secret }),
            None => bail!("Google Drive isn't set up in this build yet. Add a Google OAuth client ID under Settings → Backup → Advanced (see README)."),
        }
    }
}

fn http() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .user_agent(concat!("easy2fa/", env!("CARGO_PKG_VERSION")))
        .build()
        .expect("http client")
}

async fn check(resp: reqwest::Response) -> Result<reqwest::Response> {
    if resp.status().is_success() {
        return Ok(resp);
    }
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    let detail = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|v| {
            v.pointer("/error/message")
                .or_else(|| v.get("error_description"))
                .or_else(|| v.get("error"))
                .and_then(|m| m.as_str().map(str::to_string))
        })
        .unwrap_or_else(|| status.to_string());
    if detail.contains("invalid_grant") || detail.contains("expired or revoked") {
        bail!("Google access was revoked. Reconnect Google Drive.");
    }
    bail!("Google Drive: {detail}")
}

pub struct Connected {
    pub refresh_token: String,
    pub email: Option<String>,
}

/// Runs the installed-app OAuth flow (loopback redirect + PKCE).
/// `open_browser` is called with the consent URL.
pub async fn connect(client: &OAuthClient, open_browser: impl FnOnce(&str) -> Result<()>) -> Result<Connected> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let redirect_uri = format!("http://127.0.0.1:{}", listener.local_addr()?.port());

    let mut raw = [0u8; 48];
    rand::rngs::OsRng.fill_bytes(&mut raw);
    let verifier = URL_SAFE_NO_PAD.encode(raw);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut state_raw = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut state_raw);
    let state = URL_SAFE_NO_PAD.encode(state_raw);

    let auth_url = Url::parse_with_params(
        AUTH_URL,
        &[
            ("client_id", client.client_id.as_str()),
            ("redirect_uri", redirect_uri.as_str()),
            ("response_type", "code"),
            ("scope", SCOPES),
            ("code_challenge", challenge.as_str()),
            ("code_challenge_method", "S256"),
            ("access_type", "offline"),
            ("prompt", "consent"),
            ("state", state.as_str()),
        ],
    )?;
    open_browser(auth_url.as_str())?;

    let code = tokio::time::timeout(Duration::from_secs(300), wait_for_code(&listener, &state))
        .await
        .map_err(|_| anyhow!("Timed out waiting for Google sign-in"))??;

    #[derive(Deserialize)]
    struct TokenResponse {
        access_token: String,
        refresh_token: Option<String>,
    }
    let resp = http()
        .post(TOKEN_URL)
        .form(&[
            ("code", code.as_str()),
            ("client_id", client.client_id.as_str()),
            ("client_secret", client.client_secret.as_str()),
            ("redirect_uri", redirect_uri.as_str()),
            ("grant_type", "authorization_code"),
            ("code_verifier", verifier.as_str()),
        ])
        .send()
        .await?;
    let tokens: TokenResponse = check(resp).await?.json().await?;
    let refresh_token = tokens
        .refresh_token
        .ok_or_else(|| anyhow!("Google didn't grant offline access. Try connecting again."))?;

    let email = async {
        let resp = http().get(USERINFO_URL).bearer_auth(&tokens.access_token).send().await.ok()?;
        let v: serde_json::Value = resp.json().await.ok()?;
        v.get("email").and_then(|e| e.as_str()).map(str::to_string)
    }
    .await;

    Ok(Connected { refresh_token, email })
}

async fn wait_for_code(listener: &tokio::net::TcpListener, expected_state: &str) -> Result<String> {
    loop {
        let (mut sock, _) = listener.accept().await?;
        let mut buf = vec![0u8; 8192];
        let n = sock.read(&mut buf).await.unwrap_or(0);
        let request = String::from_utf8_lossy(&buf[..n]);
        let path = request.lines().next().and_then(|l| l.split_whitespace().nth(1)).unwrap_or("/");
        let url = Url::parse(&format!("http://localhost{path}"))?;
        let get = |k: &str| url.query_pairs().find(|(q, _)| q == k).map(|(_, v)| v.into_owned());

        let (result, page) = match (get("code"), get("error"), get("state")) {
            (Some(code), _, Some(state)) if state == expected_state => (Some(Ok(code)), page("You're connected", "Google Drive backups are on. You can close this tab and return to easy2fa.")),
            (_, Some(err), _) => (Some(Err(anyhow!("Google sign-in was cancelled ({err})"))), page("Sign-in cancelled", "You can close this tab and try again from easy2fa.")),
            (Some(_), _, _) => (Some(Err(anyhow!("Sign-in response didn't match. Try again."))), page("Something went wrong", "Please try again from easy2fa.")),
            _ => (None, String::new()), // favicon etc.
        };
        let response = if result.is_some() {
            format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}", page.len())
        } else {
            "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
        };
        let _ = sock.write_all(response.as_bytes()).await;
        let _ = sock.shutdown().await;
        if let Some(r) = result {
            return r;
        }
    }
}

fn page(title: &str, body: &str) -> String {
    format!(
        r#"<!doctype html><html><head><meta charset="utf-8"><title>easy2fa</title>
<style>body{{margin:0;height:100vh;display:grid;place-items:center;font:15px/1.5 -apple-system,BlinkMacSystemFont,Inter,Segoe UI,sans-serif;background:#0f1011;color:#eeeff1}}
.c{{text-align:center;max-width:360px}}.l{{width:44px;height:44px;border-radius:11px;margin:0 auto 18px;background:linear-gradient(135deg,#7b84e3,#4b55c4)}}
h1{{font-size:18px;font-weight:600;margin:0 0 6px}}p{{color:#9b9ea6;margin:0}}</style></head>
<body><div class="c"><div class="l"></div><h1>{title}</h1><p>{body}</p></div></body></html>"#
    )
}

pub async fn access_token(client: &OAuthClient, refresh_token: &str) -> Result<String> {
    #[derive(Deserialize)]
    struct R {
        access_token: String,
    }
    let resp = http()
        .post(TOKEN_URL)
        .form(&[
            ("client_id", client.client_id.as_str()),
            ("client_secret", client.client_secret.as_str()),
            ("refresh_token", refresh_token),
            ("grant_type", "refresh_token"),
        ])
        .send()
        .await
        .context("Couldn't reach Google")?;
    Ok(check(resp).await?.json::<R>().await?.access_token)
}

pub async fn revoke(refresh_token: &str) {
    let _ = http().post(REVOKE_URL).form(&[("token", refresh_token)]).send().await;
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteFile {
    pub id: String,
    pub modified_time: Option<String>,
}

pub async fn find_backup(token: &str) -> Result<Option<RemoteFile>> {
    #[derive(Deserialize)]
    struct List {
        files: Vec<RemoteFile>,
    }
    let resp = http()
        .get(FILES_URL)
        .bearer_auth(token)
        .query(&[
            ("spaces", "appDataFolder"),
            ("q", &format!("name = '{BACKUP_FILE_NAME}' and trashed = false")),
            ("fields", "files(id,modifiedTime)"),
            ("orderBy", "modifiedTime desc"),
            ("pageSize", "1"),
        ])
        .send()
        .await?;
    Ok(check(resp).await?.json::<List>().await?.files.into_iter().next())
}

pub async fn download(token: &str, file_id: &str) -> Result<Vec<u8>> {
    let resp = http()
        .get(format!("{FILES_URL}/{file_id}"))
        .bearer_auth(token)
        .query(&[("alt", "media")])
        .send()
        .await?;
    Ok(check(resp).await?.bytes().await?.to_vec())
}

pub async fn upload(token: &str, existing: Option<&str>, content: Vec<u8>) -> Result<()> {
    let client = http();
    let resp = match existing {
        Some(id) => {
            client
                .patch(format!("{UPLOAD_URL}/{id}"))
                .bearer_auth(token)
                .query(&[("uploadType", "media")])
                .header("Content-Type", "application/json")
                .body(content)
                .send()
                .await?
        }
        None => {
            let boundary = format!("easy2fa-{}", uuid::Uuid::new_v4().simple());
            let metadata = serde_json::json!({ "name": BACKUP_FILE_NAME, "parents": ["appDataFolder"] });
            let mut body = format!(
                "--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{metadata}\r\n--{boundary}\r\nContent-Type: application/json\r\n\r\n"
            )
            .into_bytes();
            body.extend_from_slice(&content);
            body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
            client
                .post(UPLOAD_URL)
                .bearer_auth(token)
                .query(&[("uploadType", "multipart")])
                .header("Content-Type", format!("multipart/related; boundary={boundary}"))
                .body(body)
                .send()
                .await?
        }
    };
    check(resp).await?;
    Ok(())
}
