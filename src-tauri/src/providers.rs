//! Read-only integrations with existing password managers through their
//! official CLIs. Secrets are kept in memory only and never written to disk.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use anyhow::{anyhow, bail, Context, Result};
use serde::Serialize;
use serde_json::Value;
use zeroize::Zeroizing;

use crate::otpauth::parse_secret_or_uri;
use crate::totp::TotpParams;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Local,
    #[serde(rename = "1password")]
    OnePassword,
    Bitwarden,
}

#[derive(Debug, Clone)]
pub struct ProviderItem {
    pub id: String,
    pub source: Source,
    pub issuer: String,
    pub label: String,
    pub params: TotpParams,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub installed: bool,
    pub connected: bool,
    pub loading: bool,
    pub count: usize,
    pub error: Option<String>,
}

/// GUI apps on macOS don't inherit the shell PATH, so also look in the usual places.
pub fn find_bin(name: &str) -> Option<PathBuf> {
    let exe = if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    for extra in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/snap/bin"] {
        dirs.push(PathBuf::from(extra));
    }
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let home = PathBuf::from(home);
        dirs.push(home.join(".local/bin"));
        dirs.push(home.join("bin"));
        dirs.push(home.join(".npm-global/bin"));
        dirs.push(home.join("AppData/Roaming/npm"));
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        dirs.push(PathBuf::from(local).join("Microsoft/WinGet/Links"));
    }
    dirs.into_iter().map(|d| d.join(&exe)).find(|p| p.is_file())
}

fn run(bin: &Path, args: &[&str], stdin: Option<Vec<u8>>, envs: &[(&str, &str)]) -> Result<Vec<u8>> {
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in envs {
        cmd.env(k, v);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().with_context(|| format!("Couldn't start {}", bin.display()))?;
    let writer = stdin.map(|input| {
        let mut pipe = child.stdin.take().expect("piped stdin");
        std::thread::spawn(move || {
            let _ = pipe.write_all(&input);
        })
    });
    let out = child.wait_with_output()?;
    if let Some(w) = writer {
        let _ = w.join();
    }
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let msg = stderr.lines().find(|l| !l.trim().is_empty()).unwrap_or("command failed").trim();
        bail!("{}", msg.trim_start_matches("[ERROR]").trim());
    }
    Ok(out.stdout)
}

fn json_stream(bytes: &[u8]) -> Vec<Value> {
    serde_json::Deserializer::from_slice(bytes)
        .into_iter::<Value>()
        .filter_map(|v| v.ok())
        .flat_map(|v| match v {
            Value::Array(items) => items,
            other => vec![other],
        })
        .collect()
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

// ---------------------------------------------------------------------------
// 1Password (`op`): authenticates through the desktop app (Touch ID / Hello).
// ---------------------------------------------------------------------------

fn op_item_to_provider(item: &Value) -> Option<ProviderItem> {
    let fields = item.get("fields")?.as_array()?;
    let otp = fields.iter().find(|f| str_of(f, "type").eq_ignore_ascii_case("OTP"))?;
    let value = str_of(otp, "value");
    if value.is_empty() {
        return None;
    }
    let title = str_of(item, "title");
    let username = fields
        .iter()
        .find(|f| str_of(f, "purpose") == "USERNAME" || str_of(f, "id") == "username")
        .map(|f| str_of(f, "value"))
        .unwrap_or("");
    let parsed = parse_secret_or_uri(value, title, username).ok()?;
    Some(ProviderItem {
        id: format!("op:{}", str_of(item, "id")),
        source: Source::OnePassword,
        issuer: if title.is_empty() { parsed.issuer } else { title.to_string() },
        label: if username.is_empty() { parsed.label } else { username.to_string() },
        params: parsed.params,
    })
}

pub fn onepassword_load() -> Result<Vec<ProviderItem>> {
    let bin = find_bin("op").ok_or_else(|| anyhow!("1Password CLI (`op`) isn't installed"))?;
    let list = run(&bin, &["item", "list", "--categories", "Login", "--format", "json"], None, &[])
        .map_err(|e| anyhow!("1Password: {e}. Make sure “Integrate with 1Password CLI” is on in the 1Password app."))?;
    let summaries = json_stream(&list);
    if summaries.is_empty() {
        return Ok(Vec::new());
    }

    // Fast path: pipe the whole list into `op item get -`.
    let full = match run(&bin, &["item", "get", "-", "--format", "json"], Some(list.clone()), &[]) {
        Ok(out) => json_stream(&out),
        Err(_) => summaries
            .iter()
            .take(300)
            .filter_map(|s| {
                let id = str_of(s, "id");
                run(&bin, &["item", "get", id, "--format", "json"], None, &[]).ok()
            })
            .flat_map(|out| json_stream(&out))
            .collect(),
    };
    Ok(full.iter().filter_map(op_item_to_provider).collect())
}

// ---------------------------------------------------------------------------
// Bitwarden (`bw`): needs the master password to unlock a session.
// ---------------------------------------------------------------------------

pub fn bitwarden_load(password: &str) -> Result<Vec<ProviderItem>> {
    let bin = find_bin("bw").ok_or_else(|| anyhow!("Bitwarden CLI (`bw`) isn't installed"))?;
    let status = run(&bin, &["status"], None, &[]).unwrap_or_default();
    let status: Value = serde_json::from_slice(&status).unwrap_or(Value::Null);
    if str_of(&status, "status") == "unauthenticated" {
        bail!("Run `bw login` in a terminal once, then connect again");
    }
    let session = Zeroizing::new(
        String::from_utf8(run(&bin, &["unlock", "--passwordenv", "EASY2FA_BW_PASSWORD", "--raw"], None, &[("EASY2FA_BW_PASSWORD", password)])?)
            .unwrap_or_default()
            .trim()
            .to_string(),
    );
    if session.is_empty() {
        bail!("Bitwarden didn't return a session");
    }
    let envs = [("BW_SESSION", session.as_str())];
    let _ = run(&bin, &["sync"], None, &envs);
    let items = run(&bin, &["list", "items"], None, &envs)?;
    let _ = run(&bin, &["lock"], None, &envs);

    Ok(json_stream(&items)
        .iter()
        .filter_map(|item| {
            let totp = item.get("login")?.get("totp")?.as_str()?;
            let name = str_of(item, "name");
            let username = item.get("login").map(|l| str_of(l, "username")).unwrap_or("");
            let parsed = parse_secret_or_uri(totp, name, username).ok()?;
            Some(ProviderItem {
                id: format!("bw:{}", str_of(item, "id")),
                source: Source::Bitwarden,
                issuer: if name.is_empty() { parsed.issuer } else { name.to_string() },
                label: if username.is_empty() { parsed.label } else { username.to_string() },
                params: parsed.params,
            })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_1password_items() {
        let raw = br#"{"id":"abc","title":"GitHub","fields":[
            {"id":"username","type":"STRING","purpose":"USERNAME","value":"octocat"},
            {"id":"TOTP_1","type":"OTP","value":"otpauth://totp/GitHub:octocat?secret=JBSWY3DPEHPK3PXP","totp":"123456"}]}
            {"id":"def","title":"No 2FA","fields":[]}"#;
        let items: Vec<_> = json_stream(raw).iter().filter_map(op_item_to_provider).collect();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, "op:abc");
        assert_eq!(items[0].label, "octocat");
    }
}
