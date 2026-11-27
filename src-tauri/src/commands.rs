//! Tauri commands invoked by the UI. Heavy work (Argon2, CLIs, network) runs
//! in async commands so the UI thread never blocks.

use std::time::Duration;

use anyhow::{anyhow, bail, Result};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_global_shortcut::GlobalShortcutExt;
use tauri_plugin_opener::OpenerExt;
use zeroize::Zeroizing;

use crate::gdrive::{self, OAuthClient};
use crate::otpauth::{self, ParsedAccount};
use crate::providers::{self, ProviderStatus};
use crate::settings::{Settings, SettingsPatch};
use crate::state::{self, AppState, GDriveToken, Inner, ItemView};
use crate::totp::{self, now_ms, Algorithm, TotpParams};
use crate::vault::{self, Entry, VaultData};
use crate::window;

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn changed(app: &AppHandle) {
    let _ = app.emit("vault-changed", ());
}

fn status_changed(app: &AppHandle) {
    let _ = app.emit("status-changed", ());
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GDriveView {
    connected: bool,
    configured: bool,
    email: Option<String>,
    last_backup_at: Option<u64>,
    last_error: Option<String>,
    running: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusView {
    has_vault: bool,
    unlocked: bool,
    account_count: usize,
    settings: Settings,
    gdrive: GDriveView,
    folder_error: Option<String>,
    onepassword: ProviderStatus,
    bitwarden: ProviderStatus,
    platform: &'static str,
    version: &'static str,
}

fn status_of(inner: &Inner) -> StatusView {
    let mut settings = inner.settings.clone();
    settings.google_client_secret = settings.google_client_secret.map(|_| "••••••••".into());
    let configured = OAuthClient::resolve(inner.settings.google_client_id.as_deref(), None).is_ok();
    StatusView {
        has_vault: inner.has_vault(),
        unlocked: inner.session.is_some(),
        account_count: inner.session.as_ref().map(|s| s.data.live().count()).unwrap_or(0),
        gdrive: GDriveView {
            connected: inner.gdrive.is_some() || (inner.session.is_none() && inner.settings.gdrive_email.is_some()),
            configured,
            email: inner.gdrive.as_ref().and_then(|g| g.email.clone()).or(inner.settings.gdrive_email.clone()),
            last_backup_at: inner.settings.gdrive_last_backup_at,
            last_error: inner.settings.gdrive_last_error.clone(),
            running: inner.backup_running,
        },
        folder_error: inner.folder_error.clone(),
        onepassword: ProviderStatus { installed: providers::find_bin("op").is_some(), ..inner.op_status.clone() },
        bitwarden: ProviderStatus { installed: providers::find_bin("bw").is_some(), ..inner.bw_status.clone() },
        settings,
        platform: std::env::consts::OS,
        version: env!("CARGO_PKG_VERSION"),
    }
}

#[tauri::command]
pub async fn status(app: AppHandle, state: State<'_, AppState>) -> CmdResult<StatusView> {
    let (view, just_unlocked) = {
        let mut inner = state.peek();
        let was_locked = inner.session.is_none();
        let unlocked = inner.try_keychain_unlock();
        (status_of(&inner), was_locked && unlocked)
    };
    if just_unlocked {
        on_unlocked(&app);
    }
    Ok(view)
}

/// Background work that follows any unlock.
fn on_unlocked(app: &AppHandle) {
    let state = app.state::<AppState>();
    let (refresh_op, stale_backup) = {
        let inner = state.peek();
        let stale = inner
            .settings
            .gdrive_last_backup_at
            .is_none_or(|t| now_ms().saturating_sub(t) > 24 * 3600 * 1000);
        (inner.settings.onepassword_enabled, stale)
    };
    if refresh_op {
        spawn_onepassword_load(app.clone());
    }
    if stale_backup {
        schedule_backup(app, Duration::from_secs(3));
    }
}

// ---------------------------------------------------------------------------
// Vault lifecycle
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn create_vault(app: AppHandle, state: State<'_, AppState>, password: String) -> CmdResult<StatusView> {
    let password = Zeroizing::new(password);
    let view = {
        let mut inner = state.lock();
        if inner.has_vault() {
            return Err("A vault already exists".into());
        }
        inner.create_vault(&password, VaultData::default()).map_err(err)?;
        status_of(&inner)
    };
    on_unlocked(&app);
    Ok(view)
}

#[tauri::command]
pub async fn unlock(app: AppHandle, state: State<'_, AppState>, password: String) -> CmdResult<StatusView> {
    let password = Zeroizing::new(password);
    let view = {
        let mut inner = state.lock();
        inner.unlock_with_password(&password).map_err(err)?;
        status_of(&inner)
    };
    on_unlocked(&app);
    changed(&app);
    Ok(view)
}

#[tauri::command]
pub async fn lock(app: AppHandle, state: State<'_, AppState>) -> CmdResult<()> {
    state.lock().lock_vault();
    let _ = app.emit("locked", ());
    Ok(())
}

#[tauri::command]
pub async fn change_password(state: State<'_, AppState>, current: String, new: String) -> CmdResult<()> {
    let (current, new) = (Zeroizing::new(current), Zeroizing::new(new));
    state.lock().change_password(&current, &new).map_err(err)
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn list_items(state: State<'_, AppState>) -> CmdResult<Vec<ItemView>> {
    let inner = state.peek();
    if inner.session.is_none() {
        return Err("Vault is locked".into());
    }
    Ok(inner.items())
}

#[tauri::command]
pub async fn copy_code(app: AppHandle, state: State<'_, AppState>, id: String, next: Option<bool>) -> CmdResult<()> {
    let (code, seconds, gen) = {
        let mut inner = state.lock();
        let (_, _, params) = inner.params_for(&id).map_err(err)?;
        let code = totp::generate(&params, now_ms()).map_err(err)?;
        inner.usage.insert(id, now_ms());
        inner.save_usage();
        inner.clipboard_gen += 1;
        let code = if next.unwrap_or(false) { code.next } else { code.current };
        (code, inner.settings.clear_clipboard_seconds, inner.clipboard_gen)
    };
    app.clipboard().write_text(code.clone()).map_err(err)?;
    window::hide_main(&app);
    if seconds > 0 {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(seconds as u64)).await;
            let current = app.state::<AppState>().peek().clipboard_gen;
            if current == gen && app.clipboard().read_text().ok().as_deref() == Some(code.as_str()) {
                let _ = app.clipboard().write_text(String::new());
            }
        });
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    added: usize,
    duplicates: usize,
    skipped: usize,
    batch_index: u64,
    batch_size: u64,
}

fn add_parsed(inner: &mut Inner, accounts: Vec<ParsedAccount>) -> Result<(usize, usize)> {
    let session = inner.session_mut()?;
    let (mut added, mut duplicates) = (0, 0);
    for a in accounts {
        if session.data.entries.iter().any(|e| e.same_account(&a.params)) {
            duplicates += 1;
            continue;
        }
        let issuer = if a.issuer.is_empty() && a.label.is_empty() { "Account".to_string() } else { a.issuer };
        session.data.entries.push(Entry::new(issuer, a.label, a.params));
        added += 1;
    }
    if added > 0 {
        inner.persist()?;
    }
    Ok((added, duplicates))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn add_account(
    app: AppHandle,
    state: State<'_, AppState>,
    issuer: String,
    label: String,
    secret: String,
    algorithm: Option<String>,
    digits: Option<u32>,
    period: Option<u64>,
) -> CmdResult<ImportResult> {
    let params = TotpParams {
        secret: totp::normalize_secret(&secret),
        algorithm: algorithm.as_deref().map(Algorithm::parse).transpose().map_err(err)?.unwrap_or_default(),
        digits: digits.unwrap_or(6),
        period: period.unwrap_or(30),
    };
    params.validate().map_err(err)?;
    if issuer.trim().is_empty() && label.trim().is_empty() {
        return Err("Give the account a name".into());
    }
    let account = ParsedAccount { issuer: issuer.trim().into(), label: label.trim().into(), params };
    let (added, duplicates) = add_parsed(&mut state.lock(), vec![account]).map_err(err)?;
    if duplicates > 0 {
        return Err("This account is already in your vault".into());
    }
    changed(&app);
    schedule_backup(&app, Duration::from_secs(5));
    Ok(ImportResult { added, duplicates, skipped: 0, batch_index: 0, batch_size: 1 })
}

/// Accepts otpauth:// and Google Authenticator otpauth-migration:// links.
#[tauri::command]
pub async fn import_uri(app: AppHandle, state: State<'_, AppState>, uri: String) -> CmdResult<ImportResult> {
    let uri = uri.trim();
    let lower = uri.to_ascii_lowercase();
    let (accounts, skipped, batch_index, batch_size) = if lower.starts_with("otpauth-migration://") {
        let batch = otpauth::parse_migration(uri).map_err(err)?;
        (batch.accounts, batch.skipped, batch.batch_index, batch.batch_size)
    } else if lower.starts_with("otpauth://") {
        (vec![otpauth::parse_otpauth(uri).map_err(err)?], 0, 0, 1)
    } else {
        return Err("That QR code isn't a 2FA setup code".into());
    };
    let (added, duplicates) = add_parsed(&mut state.lock(), accounts).map_err(err)?;
    if added > 0 {
        changed(&app);
        schedule_backup(&app, Duration::from_secs(5));
    }
    Ok(ImportResult { added, duplicates, skipped, batch_index, batch_size })
}

fn mutate_entry(app: &AppHandle, state: &AppState, id: &str, f: impl FnOnce(&mut Entry)) -> CmdResult<()> {
    {
        let mut inner = state.lock();
        let entry = inner.entry_mut(id).map_err(err)?;
        f(entry);
        entry.updated_at = now_ms();
        inner.persist().map_err(err)?;
    }
    changed(app);
    schedule_backup(app, Duration::from_secs(5));
    Ok(())
}

#[tauri::command]
pub async fn update_account(app: AppHandle, state: State<'_, AppState>, id: String, issuer: String, label: String) -> CmdResult<()> {
    if issuer.trim().is_empty() && label.trim().is_empty() {
        return Err("Give the account a name".into());
    }
    mutate_entry(&app, &state, &id, |e| {
        e.issuer = issuer.trim().into();
        e.label = label.trim().into();
    })
}

#[tauri::command]
pub async fn toggle_favorite(app: AppHandle, state: State<'_, AppState>, id: String) -> CmdResult<()> {
    mutate_entry(&app, &state, &id, |e| e.favorite = !e.favorite)
}

#[tauri::command]
pub async fn delete_account(app: AppHandle, state: State<'_, AppState>, id: String) -> CmdResult<()> {
    mutate_entry(&app, &state, &id, |e| {
        e.deleted = true;
        e.secret.clear();
    })
}

/// otpauth:// link for moving an account to another authenticator.
#[tauri::command]
pub async fn account_uri(state: State<'_, AppState>, id: String) -> CmdResult<String> {
    let inner = state.lock();
    let (issuer, label, params) = inner.params_for(&id).map_err(err)?;
    Ok(otpauth::to_otpauth(&issuer, &label, &params))
}

// ---------------------------------------------------------------------------
// Settings & window
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn update_settings(app: AppHandle, state: State<'_, AppState>, patch: SettingsPatch) -> CmdResult<StatusView> {
    let mut inner = state.lock();
    if let Some(shortcut) = patch.shortcut.filter(|s| *s != inner.settings.shortcut) {
        let gs = app.global_shortcut();
        let _ = gs.unregister_all();
        if let Err(e) = gs.register(shortcut.as_str()) {
            let _ = gs.register(inner.settings.shortcut.as_str());
            return Err(format!("Couldn't use that shortcut: {e}"));
        }
        inner.settings.shortcut = shortcut;
    }
    if let Some(v) = patch.keychain_unlock {
        inner.settings.keychain_unlock = v;
        if v {
            inner.keychain_store().map_err(|e| format!("System keychain unavailable: {e}"))?;
        } else {
            state::keychain_clear();
        }
    }
    if let Some(v) = patch.launch_at_login {
        let auto = app.autolaunch();
        if v { auto.enable() } else { auto.disable() }.map_err(err)?;
        inner.settings.launch_at_login = v;
    }
    if let Some(v) = patch.auto_lock_minutes {
        inner.settings.auto_lock_minutes = v;
    }
    if let Some(v) = patch.clear_clipboard_seconds {
        inner.settings.clear_clipboard_seconds = v;
    }
    if let Some(v) = patch.gdrive_auto_backup {
        inner.settings.gdrive_auto_backup = v;
    }
    if let Some(v) = patch.google_client_id {
        inner.settings.google_client_id = v;
    }
    if let Some(v) = patch.google_client_secret {
        inner.settings.google_client_secret = v;
    }
    inner.save_settings().map_err(err)?;
    Ok(status_of(&inner))
}

#[tauri::command]
pub async fn set_hide_on_blur(state: State<'_, AppState>, value: bool) -> CmdResult<()> {
    state.peek().hide_on_blur = value;
    Ok(())
}

#[tauri::command]
pub async fn hide_window(app: AppHandle) -> CmdResult<()> {
    window::hide_main(&app);
    Ok(())
}

#[tauri::command]
pub async fn open_url(app: AppHandle, url: String) -> CmdResult<()> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("Only web links can be opened".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(err)
}

// ---------------------------------------------------------------------------
// Files: encrypted export/import + sync folder
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn export_backup(state: State<'_, AppState>, path: String) -> CmdResult<()> {
    let inner = state.lock();
    inner.session().map_err(err)?;
    std::fs::copy(inner.vault_path(), &path).map_err(err)?;
    Ok(())
}

/// Imports an encrypted easy2fa file. With no local vault it becomes the
/// vault (restore); otherwise its accounts are merged in.
#[tauri::command]
pub async fn import_backup(app: AppHandle, state: State<'_, AppState>, path: String, password: String) -> CmdResult<ImportResult> {
    let password = Zeroizing::new(password);
    let file = vault::read_file(std::path::Path::new(&path)).map_err(err)?;
    let result = restore_or_merge(&app, &state, &file, &password).map_err(err)?;
    Ok(result)
}

fn restore_or_merge(app: &AppHandle, state: &AppState, file: &vault::SealedFile, password: &str) -> Result<ImportResult> {
    let mut inner = state.lock();
    let result = if !inner.has_vault() {
        inner.adopt_sealed(file, password)?;
        let count = inner.session()?.data.live().count();
        ImportResult { added: count, duplicates: 0, skipped: 0, batch_index: 0, batch_size: 1 }
    } else {
        let key = vault::derive_key(password, &file.kdf)?;
        let other: VaultData = vault::open(file, &key)?;
        let session = inner.session_mut()?;
        let before = session.data.live().count();
        session.data.merge(&other);
        let added = session.data.live().count().saturating_sub(before);
        inner.persist()?;
        ImportResult { added, duplicates: 0, skipped: 0, batch_index: 0, batch_size: 1 }
    };
    drop(inner);
    changed(app);
    status_changed(app);
    Ok(result)
}

#[tauri::command]
pub async fn set_sync_folder(app: AppHandle, state: State<'_, AppState>, path: Option<String>) -> CmdResult<StatusView> {
    let mut inner = state.lock();
    inner.settings.sync_folder = path;
    inner.folder_error = None;
    if inner.settings.sync_folder.is_some() {
        match inner.sync_folder() {
            Ok(true) => changed(&app),
            Ok(false) => {}
            Err(e) => {
                inner.settings.sync_folder = None;
                return Err(e.to_string());
            }
        }
    }
    inner.save_settings().map_err(err)?;
    Ok(status_of(&inner))
}

#[tauri::command]
pub async fn sync_now(app: AppHandle, state: State<'_, AppState>) -> CmdResult<StatusView> {
    let mut inner = state.lock();
    match inner.sync_folder() {
        Ok(c) => {
            inner.folder_error = None;
            if c {
                changed(&app);
            }
        }
        Err(e) => inner.folder_error = Some(e.to_string()),
    }
    Ok(status_of(&inner))
}

// ---------------------------------------------------------------------------
// Password manager integrations
// ---------------------------------------------------------------------------

fn spawn_onepassword_load(app: AppHandle) {
    {
        let state = app.state::<AppState>();
        let mut inner = state.peek();
        if inner.op_status.loading {
            return;
        }
        inner.op_status.loading = true;
        inner.op_status.error = None;
    }
    status_changed(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let result = providers::onepassword_load();
        let state = app.state::<AppState>();
        let mut inner = state.peek();
        inner.op_status.loading = false;
        match result {
            Ok(items) if inner.session.is_some() => {
                inner.op_status.connected = true;
                inner.op_status.count = items.len();
                inner.op_items = items;
                inner.settings.onepassword_enabled = true;
                let _ = inner.save_settings();
            }
            Ok(_) => {}
            Err(e) => inner.op_status.error = Some(e.to_string()),
        }
        drop(inner);
        changed(&app);
        status_changed(&app);
    });
}

#[tauri::command]
pub async fn onepassword_connect(app: AppHandle, state: State<'_, AppState>) -> CmdResult<()> {
    state.lock().session().map_err(err)?;
    spawn_onepassword_load(app);
    Ok(())
}

#[tauri::command]
pub async fn onepassword_disconnect(app: AppHandle, state: State<'_, AppState>) -> CmdResult<StatusView> {
    let mut inner = state.lock();
    inner.op_items.clear();
    inner.op_status = ProviderStatus::default();
    inner.settings.onepassword_enabled = false;
    inner.save_settings().map_err(err)?;
    changed(&app);
    Ok(status_of(&inner))
}

#[tauri::command]
pub async fn bitwarden_connect(app: AppHandle, state: State<'_, AppState>, password: String) -> CmdResult<StatusView> {
    let password = Zeroizing::new(password);
    state.lock().session().map_err(err)?;
    let items = tauri::async_runtime::spawn_blocking(move || providers::bitwarden_load(&password))
        .await
        .map_err(err)?;
    let mut inner = state.lock();
    match items {
        Ok(items) => {
            inner.bw_status = ProviderStatus { installed: true, connected: true, loading: false, count: items.len(), error: None };
            inner.bw_items = items;
        }
        Err(e) => {
            inner.bw_status.error = Some(e.to_string());
            return Err(e.to_string());
        }
    }
    changed(&app);
    Ok(status_of(&inner))
}

#[tauri::command]
pub async fn bitwarden_disconnect(app: AppHandle, state: State<'_, AppState>) -> CmdResult<StatusView> {
    let mut inner = state.lock();
    inner.bw_items.clear();
    inner.bw_status = ProviderStatus::default();
    changed(&app);
    Ok(status_of(&inner))
}

// ---------------------------------------------------------------------------
// Google Drive backups
// ---------------------------------------------------------------------------

fn oauth_client(inner: &Inner) -> Result<OAuthClient> {
    OAuthClient::resolve(inner.settings.google_client_id.as_deref(), inner.settings.google_client_secret.as_deref())
}

#[tauri::command]
pub async fn gdrive_connect(app: AppHandle, state: State<'_, AppState>) -> CmdResult<StatusView> {
    let client = oauth_client(&state.lock()).map_err(err)?;
    let opener = app.clone();
    let connected = gdrive::connect(&client, |url| {
        opener.opener().open_url(url, None::<&str>).map_err(|e| anyhow!("Couldn't open the browser: {e}"))
    })
    .await
    .map_err(err)?;
    window::show_main(&app);
    let view = {
        let mut inner = state.lock();
        inner.gdrive = Some(GDriveToken { refresh_token: connected.refresh_token, email: connected.email.clone() });
        inner.settings.gdrive_email = connected.email;
        inner.settings.gdrive_last_error = None;
        inner.save_settings().map_err(err)?;
        inner.save_gdrive().map_err(err)?;
        status_of(&inner)
    };
    Ok(view)
}

#[tauri::command]
pub async fn gdrive_disconnect(state: State<'_, AppState>) -> CmdResult<StatusView> {
    let token = {
        let mut inner = state.lock();
        let token = inner.gdrive.take();
        inner.settings.gdrive_email = None;
        inner.settings.gdrive_last_backup_at = None;
        inner.settings.gdrive_last_error = None;
        inner.save_settings().map_err(err)?;
        inner.save_gdrive().map_err(err)?;
        token
    };
    if let Some(t) = token {
        gdrive::revoke(&t.refresh_token).await;
    }
    Ok(status_of(&state.lock()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteBackup {
    exists: bool,
    modified_time: Option<String>,
    /// True when the backup was made with this vault's password.
    same_vault: bool,
}

async fn remote_backup(state: &AppState) -> Result<(String, Option<(gdrive::RemoteFile, vault::SealedFile)>)> {
    let (client, refresh) = {
        let inner = state.peek();
        let token = inner.gdrive.clone().ok_or_else(|| anyhow!("Google Drive isn't connected"))?;
        (oauth_client(&inner)?, token.refresh_token)
    };
    let access = gdrive::access_token(&client, &refresh).await?;
    let Some(meta) = gdrive::find_backup(&access).await? else { return Ok((access, None)) };
    let file = vault::parse_file(&gdrive::download(&access, &meta.id).await?)?;
    Ok((access, Some((meta, file))))
}

#[tauri::command]
pub async fn gdrive_inspect(state: State<'_, AppState>) -> CmdResult<RemoteBackup> {
    let (_, remote) = remote_backup(&state).await.map_err(err)?;
    let salt = state.peek().session.as_ref().map(|s| s.kdf.salt.clone());
    Ok(match remote {
        Some((meta, file)) => RemoteBackup { exists: true, modified_time: meta.modified_time, same_vault: salt.as_deref() == Some(file.kdf.salt.as_str()) },
        None => RemoteBackup { exists: false, modified_time: None, same_vault: false },
    })
}

/// Restores (fresh install) or merges (existing vault) the Drive backup.
#[tauri::command]
pub async fn gdrive_restore(app: AppHandle, state: State<'_, AppState>, password: String) -> CmdResult<ImportResult> {
    let password = Zeroizing::new(password);
    let (_, remote) = remote_backup(&state).await.map_err(err)?;
    let (_, file) = remote.ok_or("No easy2fa backup found in this Google Drive")?;
    let result = restore_or_merge(&app, &state, &file, &password).map_err(err)?;
    // Re-upload so Drive holds the merged vault under the current password.
    let _ = run_backup(&app, true).await;
    on_unlocked(&app);
    Ok(result)
}

#[tauri::command]
pub async fn gdrive_backup(app: AppHandle, force: Option<bool>) -> CmdResult<StatusView> {
    run_backup(&app, force.unwrap_or(false)).await.map_err(err)?;
    let state = app.state::<AppState>();
    let view = status_of(&state.peek());
    Ok(view)
}

pub fn schedule_backup(app: &AppHandle, delay: Duration) {
    let state = app.state::<AppState>();
    let gen = {
        let mut inner = state.peek();
        if inner.gdrive.is_none() || !inner.settings.gdrive_auto_backup || inner.session.is_none() {
            return;
        }
        inner.backup_gen += 1;
        inner.backup_gen
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(delay).await;
        if app.state::<AppState>().peek().backup_gen == gen {
            let _ = run_backup(&app, false).await;
        }
    });
}

/// Merge-then-upload. Refuses to overwrite a backup made with a different
/// password unless `force` is set.
pub async fn run_backup(app: &AppHandle, force: bool) -> Result<()> {
    let state = app.state::<AppState>();
    let (key, salt) = {
        let mut inner = state.peek();
        if inner.backup_running {
            bail!("A backup is already running");
        }
        if inner.gdrive.is_none() {
            bail!("Google Drive isn't connected");
        }
        let s = inner.session()?;
        let out = (Zeroizing::new(*s.key), s.kdf.salt.clone());
        inner.backup_running = true;
        out
    };
    status_changed(app);

    let result: Result<()> = async {
        let (access, remote) = remote_backup(&state).await?;
        if let Some((_, file)) = &remote {
            if file.kdf.salt == salt {
                let data: VaultData = vault::open(file, &key)?;
                let merged = {
                    let mut inner = state.peek();
                    let n = inner.session_mut()?.data.merge(&data);
                    if n > 0 {
                        inner.persist()?;
                    }
                    n
                };
                if merged > 0 {
                    changed(app);
                }
            } else if !force {
                bail!("CONFLICT: Google Drive has a backup made with a different master password.");
            }
        }
        let content = {
            let inner = state.peek();
            inner.session()?;
            std::fs::read(inner.vault_path())?
        };
        gdrive::upload(&access, remote.as_ref().map(|(m, _)| m.id.as_str()), content).await
    }
    .await;

    {
        let mut inner = state.peek();
        inner.backup_running = false;
        match &result {
            Ok(()) => {
                inner.settings.gdrive_last_backup_at = Some(now_ms());
                inner.settings.gdrive_last_error = None;
            }
            Err(e) => inner.settings.gdrive_last_error = Some(e.to_string()),
        }
        let _ = inner.save_settings();
    }
    status_changed(app);
    result
}
