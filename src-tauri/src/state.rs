//! In-memory application state: the unlocked vault, provider caches, and
//! everything that reads or writes the vault on disk.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Instant;

use anyhow::{anyhow, bail, Result};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::providers::{ProviderItem, ProviderStatus, Source};
use crate::settings::Settings;
use crate::totp::{self, now_ms};
use crate::vault::{self, Entry, KdfParams, Key, SealedFile, VaultData};

pub const BACKUP_FILE_NAME: &str = "easy2fa-vault.json";

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GDriveToken {
    pub refresh_token: String,
    pub email: Option<String>,
}

pub struct Session {
    pub key: Key,
    pub kdf: KdfParams,
    pub data: VaultData,
}

pub struct Inner {
    pub dir: PathBuf,
    pub settings: Settings,
    pub session: Option<Session>,
    /// Google account connected for backups. Persisted encrypted with the vault key.
    pub gdrive: Option<GDriveToken>,
    pub op_items: Vec<ProviderItem>,
    pub bw_items: Vec<ProviderItem>,
    pub op_status: ProviderStatus,
    pub bw_status: ProviderStatus,
    pub usage: HashMap<String, u64>,
    pub last_activity: Instant,
    pub hide_on_blur: bool,
    pub clipboard_gen: u64,
    pub backup_gen: u64,
    pub backup_running: bool,
    pub folder_error: Option<String>,
}

pub struct AppState(Mutex<Inner>);

impl AppState {
    pub fn new(dir: PathBuf) -> Self {
        let settings = Settings::load(&dir.join("settings.json"));
        let usage = std::fs::read(dir.join("usage.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Self(Mutex::new(Inner {
            dir,
            settings,
            session: None,
            gdrive: None,
            op_items: Vec::new(),
            bw_items: Vec::new(),
            op_status: ProviderStatus::default(),
            bw_status: ProviderStatus::default(),
            usage,
            last_activity: Instant::now(),
            hide_on_blur: true,
            clipboard_gen: 0,
            backup_gen: 0,
            backup_running: false,
            folder_error: None,
        }))
    }

    /// Locks the state and records user activity (for auto-lock).
    pub fn lock(&self) -> MutexGuard<'_, Inner> {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        guard.last_activity = Instant::now();
        guard
    }

    /// Locks without counting as activity.
    pub fn peek(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemView {
    pub id: String,
    pub source: Source,
    pub issuer: String,
    pub label: String,
    pub code: String,
    pub next_code: String,
    pub period: u64,
    pub digits: u32,
    pub expires_at: u64,
    pub favorite: bool,
    pub last_used_at: u64,
}

impl Inner {
    pub fn vault_path(&self) -> PathBuf {
        self.dir.join("vault.json")
    }
    fn settings_path(&self) -> PathBuf {
        self.dir.join("settings.json")
    }
    fn gdrive_path(&self) -> PathBuf {
        self.dir.join("gdrive.json")
    }

    pub fn has_vault(&self) -> bool {
        self.vault_path().is_file()
    }

    pub fn session(&self) -> Result<&Session> {
        self.session.as_ref().ok_or_else(|| anyhow!("Vault is locked"))
    }

    pub fn session_mut(&mut self) -> Result<&mut Session> {
        self.session.as_mut().ok_or_else(|| anyhow!("Vault is locked"))
    }

    pub fn save_settings(&self) -> Result<()> {
        self.settings.save(&self.settings_path())
    }

    // -- lifecycle ----------------------------------------------------------

    pub fn create_vault(&mut self, password: &str, data: VaultData) -> Result<()> {
        if password.chars().count() < 8 {
            bail!("Use at least 8 characters for your master password");
        }
        let kdf = KdfParams::generate();
        let key = vault::derive_key(password, &kdf)?;
        self.session = Some(Session { key, kdf, data });
        self.persist()?;
        self.save_gdrive()?;
        self.after_unlock();
        Ok(())
    }

    /// Installs a vault sealed under someone's password (e.g. restored from a backup).
    pub fn adopt_sealed(&mut self, file: &SealedFile, password: &str) -> Result<()> {
        let key = vault::derive_key(password, &file.kdf)?;
        let data: VaultData = vault::open(file, &key)?;
        self.session = Some(Session { key, kdf: file.kdf.clone(), data });
        self.persist()?;
        self.save_gdrive()?;
        self.after_unlock();
        Ok(())
    }

    pub fn unlock_with_password(&mut self, password: &str) -> Result<()> {
        let file = vault::read_file(&self.vault_path())?;
        let key = vault::derive_key(password, &file.kdf)?;
        self.unlock_with_key(&file, key)
    }

    fn unlock_with_key(&mut self, file: &SealedFile, key: Key) -> Result<()> {
        let data: VaultData = vault::open(file, &key)?;
        let gdrive = vault::read_file(&self.gdrive_path())
            .ok()
            .and_then(|f| vault::open::<GDriveToken>(&f, &key).ok());
        self.session = Some(Session { key, kdf: file.kdf.clone(), data });
        if gdrive.is_some() {
            self.gdrive = gdrive;
        }
        self.after_unlock();
        Ok(())
    }

    fn after_unlock(&mut self) {
        if self.settings.keychain_unlock {
            if let Err(e) = self.keychain_store() {
                eprintln!("easy2fa: keychain unavailable: {e}");
            }
        }
        if let Err(e) = self.sync_folder() {
            self.folder_error = Some(e.to_string());
        }
    }

    pub fn try_keychain_unlock(&mut self) -> bool {
        if self.session.is_some() || !self.settings.keychain_unlock || !self.has_vault() {
            return self.session.is_some();
        }
        let Ok(file) = vault::read_file(&self.vault_path()) else { return false };
        match keychain_load(&file.kdf) {
            Ok(Some(key)) => self.unlock_with_key(&file, key).is_ok(),
            _ => false,
        }
    }

    pub fn lock_vault(&mut self) {
        self.session = None;
        self.gdrive = None;
        self.bw_items.clear();
        self.bw_status = ProviderStatus { installed: self.bw_status.installed, ..Default::default() };
        self.op_items.clear();
        self.op_status.connected = false;
        self.op_status.count = 0;
    }

    pub fn change_password(&mut self, current: &str, new: &str) -> Result<()> {
        if new.chars().count() < 8 {
            bail!("Use at least 8 characters for your master password");
        }
        let session = self.session()?;
        let check = vault::derive_key(current, &session.kdf)?;
        if check.as_ref() != session.key.as_ref() {
            bail!("Current password is incorrect");
        }
        let kdf = KdfParams::generate();
        let key = vault::derive_key(new, &kdf)?;
        let session = self.session_mut()?;
        session.kdf = kdf;
        session.key = key;
        // The sync folder still holds the old-password copy; it's ours, so overwrite it.
        self.write_local()?;
        if let Some(folder) = self.sync_folder_file() {
            let _ = std::fs::copy(self.vault_path(), folder);
        }
        self.save_gdrive()?;
        if self.settings.keychain_unlock {
            let _ = self.keychain_store();
        }
        Ok(())
    }

    // -- persistence --------------------------------------------------------

    fn write_local(&self) -> Result<()> {
        let s = self.session()?;
        let sealed = vault::seal(&s.data, &s.key, &s.kdf)?;
        vault::write_file(&self.vault_path(), &sealed)
    }

    /// Writes the vault and pushes it to the sync folder (merging what's there first).
    pub fn persist(&mut self) -> Result<()> {
        self.write_local()?;
        match self.sync_folder() {
            Ok(_) => self.folder_error = None,
            Err(e) => self.folder_error = Some(e.to_string()),
        }
        Ok(())
    }

    pub fn save_gdrive(&self) -> Result<()> {
        let path = self.gdrive_path();
        match (&self.gdrive, &self.session) {
            (Some(token), Some(s)) => vault::write_file(&path, &vault::seal(token, &s.key, &s.kdf)?),
            (None, _) => {
                let _ = std::fs::remove_file(path);
                Ok(())
            }
            _ => Ok(()),
        }
    }

    pub fn save_usage(&self) {
        if let Ok(bytes) = serde_json::to_vec(&self.usage) {
            let _ = vault::write_bytes(&self.dir.join("usage.json"), &bytes);
        }
    }

    pub fn sync_folder_file(&self) -> Option<PathBuf> {
        self.settings.sync_folder.as_ref().map(|f| Path::new(f).join(BACKUP_FILE_NAME))
    }

    /// Two-way merge with the vault copy in the user's sync folder
    /// (iCloud Drive, Dropbox, OneDrive…). Returns true if local data changed.
    pub fn sync_folder(&mut self) -> Result<bool> {
        let Some(target) = self.sync_folder_file() else { return Ok(false) };
        if !target.parent().is_some_and(Path::is_dir) {
            bail!("Sync folder is missing: {}", target.parent().unwrap_or(&target).display());
        }
        let mut local_changed = false;
        let mut remote_needs_write = true;
        if target.is_file() {
            let remote = vault::read_file(&target)?;
            let session = self.session_mut()?;
            if remote.kdf.salt != session.kdf.salt {
                bail!("The sync folder contains a vault with a different master password. Import it from Settings → Backup instead.");
            }
            let remote_data: VaultData = vault::open(&remote, &session.key)?;
            local_changed = session.data.merge(&remote_data) > 0;
            let mut remote_copy = remote_data;
            remote_needs_write = remote_copy.merge(&session.data) > 0;
        }
        if local_changed {
            self.write_local()?;
        }
        if remote_needs_write {
            std::fs::copy(self.vault_path(), &target)?;
        }
        Ok(local_changed)
    }

    // -- entries ------------------------------------------------------------

    pub fn items(&self) -> Vec<ItemView> {
        let now = now_ms();
        let mut out = Vec::new();
        let mut push = |id: &str, source: Source, issuer: &str, label: &str, params: &totp::TotpParams, favorite: bool| {
            if let Ok(code) = totp::generate(params, now) {
                out.push(ItemView {
                    id: id.to_string(),
                    source,
                    issuer: issuer.to_string(),
                    label: label.to_string(),
                    code: code.current,
                    next_code: code.next,
                    period: params.period,
                    digits: params.digits,
                    expires_at: code.expires_at,
                    favorite,
                    last_used_at: self.usage.get(id).copied().unwrap_or(0),
                });
            }
        };
        if let Some(s) = &self.session {
            for e in s.data.live() {
                push(&e.id, Source::Local, &e.issuer, &e.label, &e.params(), e.favorite);
            }
        }
        for p in self.op_items.iter().chain(self.bw_items.iter()) {
            push(&p.id, p.source, &p.issuer, &p.label, &p.params, false);
        }
        out.sort_by(|a, b| {
            b.favorite
                .cmp(&a.favorite)
                .then(b.last_used_at.cmp(&a.last_used_at))
                .then_with(|| a.issuer.to_lowercase().cmp(&b.issuer.to_lowercase()))
                .then_with(|| a.label.to_lowercase().cmp(&b.label.to_lowercase()))
        });
        out
    }

    pub fn params_for(&self, id: &str) -> Result<(String, String, totp::TotpParams)> {
        if let Some(p) = self.op_items.iter().chain(self.bw_items.iter()).find(|p| p.id == id) {
            return Ok((p.issuer.clone(), p.label.clone(), p.params.clone()));
        }
        let e = self.entry(id)?;
        Ok((e.issuer.clone(), e.label.clone(), e.params()))
    }

    pub fn entry(&self, id: &str) -> Result<&Entry> {
        self.session()?
            .data
            .live()
            .find(|e| e.id == id)
            .ok_or_else(|| anyhow!("Account not found"))
    }

    pub fn entry_mut(&mut self, id: &str) -> Result<&mut Entry> {
        self.session_mut()?
            .data
            .entries
            .iter_mut()
            .find(|e| e.id == id && !e.deleted)
            .ok_or_else(|| anyhow!("Account not found"))
    }

    // -- keychain -----------------------------------------------------------

    pub fn keychain_store(&self) -> Result<()> {
        let s = self.session()?;
        let value = Zeroizing::new(format!("{}:{}", s.kdf.salt, B64.encode(s.key.as_ref())));
        keychain_entry()?.set_password(&value)?;
        Ok(())
    }
}

fn keychain_entry() -> Result<keyring::Entry> {
    Ok(keyring::Entry::new("easy2fa", "vault-key")?)
}

pub fn keychain_load(kdf: &KdfParams) -> Result<Option<Key>> {
    let value = match keychain_entry()?.get_password() {
        Ok(v) => Zeroizing::new(v),
        Err(keyring::Error::NoEntry) => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let Some((salt, key_b64)) = value.split_once(':') else { return Ok(None) };
    if salt != kdf.salt {
        return Ok(None);
    }
    let bytes = Zeroizing::new(B64.decode(key_b64)?);
    if bytes.len() != 32 {
        return Ok(None);
    }
    let mut key = Zeroizing::new([0u8; 32]);
    key.copy_from_slice(&bytes);
    Ok(Some(key))
}

pub fn keychain_clear() {
    if let Ok(entry) = keychain_entry() {
        let _ = entry.delete_credential();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::totp::TotpParams;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("easy2fa-test-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn device(dir: PathBuf, folder: &Path) -> AppState {
        let state = AppState::new(dir);
        {
            let mut inner = state.peek();
            inner.settings.keychain_unlock = false;
            inner.settings.sync_folder = Some(folder.to_string_lossy().into_owned());
        }
        state
    }

    #[test]
    fn vault_lifecycle_and_folder_sync() {
        let folder = temp_dir("folder");
        let a = device(temp_dir("a"), &folder);

        // Device A: create vault, add an account.
        {
            let mut inner = a.peek();
            inner.create_vault("hunter2hunter2", VaultData::default()).unwrap();
            let entry = Entry::new("GitHub".into(), "me".into(), TotpParams::from_secret("JBSWY3DPEHPK3PXP"));
            inner.session_mut().unwrap().data.entries.push(entry);
            inner.persist().unwrap();
            assert!(folder.join(BACKUP_FILE_NAME).is_file());
            assert_eq!(inner.items().len(), 1);
            inner.lock_vault();
            assert!(inner.unlock_with_password("wrong-password").is_err());
            inner.unlock_with_password("hunter2hunter2").unwrap();
            assert_eq!(inner.items().len(), 1);
        }

        // Device B restores from the folder copy (same password) and adds one.
        let b = device(temp_dir("b"), &folder);
        {
            let mut inner = b.peek();
            let file = vault::read_file(&folder.join(BACKUP_FILE_NAME)).unwrap();
            inner.adopt_sealed(&file, "hunter2hunter2").unwrap();
            assert_eq!(inner.items().len(), 1);
            let entry = Entry::new("Stripe".into(), "ops".into(), TotpParams::from_secret("JBSWY3DPEHPK3PXQ"));
            inner.session_mut().unwrap().data.entries.push(entry);
            inner.persist().unwrap();
        }

        // Device A picks up B's account on next sync, and deletions propagate back.
        {
            let mut inner = a.peek();
            assert!(inner.sync_folder().unwrap());
            assert_eq!(inner.items().len(), 2);
            let id = inner.items().iter().find(|i| i.issuer == "GitHub").unwrap().id.clone();
            let e = inner.entry_mut(&id).unwrap();
            e.deleted = true;
            e.updated_at = now_ms() + 1;
            inner.persist().unwrap();
        }
        {
            let mut inner = b.peek();
            inner.sync_folder().unwrap();
            let names: Vec<_> = inner.items().into_iter().map(|i| i.issuer).collect();
            assert_eq!(names, vec!["Stripe".to_string()]);
        }

        // Password change re-keys the vault; the old password stops working.
        {
            let mut inner = a.peek();
            assert!(inner.change_password("nope-nope", "new-password-1").is_err());
            inner.change_password("hunter2hunter2", "new-password-1").unwrap();
            inner.lock_vault();
            assert!(inner.unlock_with_password("hunter2hunter2").is_err());
            inner.unlock_with_password("new-password-1").unwrap();
        }
    }
}
