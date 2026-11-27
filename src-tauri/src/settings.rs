use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

/// Non-secret preferences, stored as plain JSON next to the vault.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub shortcut: String,
    pub keychain_unlock: bool,
    pub auto_lock_minutes: u32,
    pub clear_clipboard_seconds: u32,
    pub launch_at_login: bool,
    pub sync_folder: Option<String>,
    pub gdrive_auto_backup: bool,
    pub gdrive_email: Option<String>,
    pub gdrive_last_backup_at: Option<u64>,
    pub gdrive_last_error: Option<String>,
    pub onepassword_enabled: bool,
    pub google_client_id: Option<String>,
    pub google_client_secret: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            shortcut: "CommandOrControl+Shift+K".into(),
            keychain_unlock: true,
            auto_lock_minutes: 0,
            clear_clipboard_seconds: 30,
            launch_at_login: false,
            sync_folder: None,
            gdrive_auto_backup: true,
            gdrive_email: None,
            gdrive_last_backup_at: None,
            gdrive_last_error: None,
            onepassword_enabled: false,
            google_client_id: None,
            google_client_secret: None,
        }
    }
}

impl Settings {
    pub fn load(path: &Path) -> Self {
        fs::read(path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> anyhow::Result<()> {
        crate::vault::write_bytes(path, &serde_json::to_vec_pretty(self)?)
    }
}

/// Partial update sent from the UI. `Some(None)` clears optional fields.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPatch {
    pub shortcut: Option<String>,
    pub keychain_unlock: Option<bool>,
    pub auto_lock_minutes: Option<u32>,
    pub clear_clipboard_seconds: Option<u32>,
    pub launch_at_login: Option<bool>,
    pub gdrive_auto_backup: Option<bool>,
    #[serde(default, with = "double_option")]
    pub google_client_id: Option<Option<String>>,
    #[serde(default, with = "double_option")]
    pub google_client_secret: Option<Option<String>>,
}

mod double_option {
    use serde::{Deserialize, Deserializer};
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
        Ok(Some(Option::<String>::deserialize(d)?.filter(|s| !s.trim().is_empty())))
    }
}
