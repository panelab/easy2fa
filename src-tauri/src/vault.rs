//! The encrypted vault: Argon2id key derivation + XChaCha20-Poly1305.
//!
//! The same sealed file is used locally, in sync folders and in Google Drive,
//! so backups are end-to-end encrypted with the user's master password.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use anyhow::{anyhow, bail, Context, Result};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use rand::RngCore;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::totp::{now_ms, Algorithm, TotpParams};

pub const FORMAT: &str = "easy2fa-vault";

pub type Key = Zeroizing<[u8; 32]>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    pub issuer: String,
    pub label: String,
    pub secret: String,
    pub algorithm: Algorithm,
    pub digits: u32,
    pub period: u64,
    pub created_at: u64,
    pub updated_at: u64,
    #[serde(default)]
    pub favorite: bool,
    /// Tombstone so deletions propagate through sync/backup merges.
    #[serde(default)]
    pub deleted: bool,
}

impl Entry {
    pub fn new(issuer: String, label: String, params: TotpParams) -> Self {
        let now = now_ms();
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            issuer,
            label,
            secret: params.secret,
            algorithm: params.algorithm,
            digits: params.digits,
            period: params.period,
            created_at: now,
            updated_at: now,
            favorite: false,
            deleted: false,
        }
    }

    pub fn params(&self) -> TotpParams {
        TotpParams {
            secret: self.secret.clone(),
            algorithm: self.algorithm,
            digits: self.digits,
            period: self.period,
        }
    }

    pub fn same_account(&self, other: &TotpParams) -> bool {
        !self.deleted && self.secret == other.secret
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultData {
    pub entries: Vec<Entry>,
}

impl VaultData {
    pub fn live(&self) -> impl Iterator<Item = &Entry> {
        self.entries.iter().filter(|e| !e.deleted)
    }

    /// Merges `other` into `self` (last-writer-wins per entry, tombstones included).
    /// Returns how many entries changed.
    pub fn merge(&mut self, other: &VaultData) -> usize {
        let index: HashMap<String, usize> =
            self.entries.iter().enumerate().map(|(i, e)| (e.id.clone(), i)).collect();
        let mut changed = 0;
        for remote in &other.entries {
            match index.get(&remote.id) {
                Some(&i) if remote.updated_at > self.entries[i].updated_at => {
                    self.entries[i] = remote.clone();
                    changed += 1;
                }
                Some(_) => {}
                None => {
                    self.entries.push(remote.clone());
                    changed += 1;
                }
            }
        }
        changed
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KdfParams {
    pub algorithm: String,
    pub salt: String,
    pub memory_kib: u32,
    pub iterations: u32,
    pub parallelism: u32,
}

impl KdfParams {
    pub fn generate() -> Self {
        let mut salt = [0u8; 16];
        rand::rngs::OsRng.fill_bytes(&mut salt);
        Self {
            algorithm: "argon2id".into(),
            salt: B64.encode(salt),
            memory_kib: 64 * 1024,
            iterations: 3,
            parallelism: 1,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SealedFile {
    pub format: String,
    pub version: u32,
    pub kdf: KdfParams,
    pub cipher: String,
    pub nonce: String,
    pub ciphertext: String,
    pub updated_at: u64,
}

pub fn derive_key(password: &str, kdf: &KdfParams) -> Result<Key> {
    if kdf.algorithm != "argon2id" {
        bail!("Unsupported key derivation “{}”", kdf.algorithm);
    }
    // Refuse absurd parameters from untrusted files (memory DoS).
    if kdf.memory_kib > 1024 * 1024 || kdf.iterations > 20 || kdf.parallelism > 16 {
        bail!("Backup uses unsupported key derivation parameters");
    }
    let salt = B64.decode(&kdf.salt).context("Corrupt vault salt")?;
    let params = argon2::Params::new(kdf.memory_kib, kdf.iterations, kdf.parallelism, Some(32))
        .map_err(|e| anyhow!("Invalid key derivation parameters: {e}"))?;
    let argon = argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
    let mut key = Zeroizing::new([0u8; 32]);
    argon
        .hash_password_into(password.as_bytes(), &salt, key.as_mut())
        .map_err(|e| anyhow!("Key derivation failed: {e}"))?;
    Ok(key)
}

fn aad(kdf: &KdfParams) -> Vec<u8> {
    format!("{FORMAT}:v1:{}", kdf.salt).into_bytes()
}

pub fn seal<T: Serialize>(value: &T, key: &Key, kdf: &KdfParams) -> Result<SealedFile> {
    let cipher = XChaCha20Poly1305::new_from_slice(key.as_ref()).expect("32-byte key");
    let mut nonce = [0u8; 24];
    rand::rngs::OsRng.fill_bytes(&mut nonce);
    let plaintext = Zeroizing::new(serde_json::to_vec(value)?);
    let aad = aad(kdf);
    let ciphertext = cipher
        .encrypt(XNonce::from_slice(&nonce), Payload { msg: &plaintext, aad: &aad })
        .map_err(|_| anyhow!("Encryption failed"))?;
    Ok(SealedFile {
        format: FORMAT.into(),
        version: 1,
        kdf: kdf.clone(),
        cipher: "xchacha20poly1305".into(),
        nonce: B64.encode(nonce),
        ciphertext: B64.encode(ciphertext),
        updated_at: now_ms(),
    })
}

pub fn open<T: DeserializeOwned>(file: &SealedFile, key: &Key) -> Result<T> {
    if file.format != FORMAT || file.cipher != "xchacha20poly1305" {
        bail!("This isn't an easy2fa backup");
    }
    let cipher = XChaCha20Poly1305::new_from_slice(key.as_ref()).expect("32-byte key");
    let nonce = B64.decode(&file.nonce).context("Corrupt backup")?;
    if nonce.len() != 24 {
        bail!("Corrupt backup");
    }
    let ciphertext = B64.decode(&file.ciphertext).context("Corrupt backup")?;
    let aad = aad(&file.kdf);
    let plaintext = Zeroizing::new(
        cipher
            .decrypt(XNonce::from_slice(&nonce), Payload { msg: &ciphertext, aad: &aad })
            .map_err(|_| anyhow!("Wrong password"))?,
    );
    Ok(serde_json::from_slice(&plaintext).context("Corrupt vault contents")?)
}

pub fn parse_file(bytes: &[u8]) -> Result<SealedFile> {
    serde_json::from_slice(bytes).map_err(|_| anyhow!("This isn't an easy2fa backup file"))
}

pub fn read_file(path: &Path) -> Result<SealedFile> {
    parse_file(&fs::read(path).with_context(|| format!("Couldn't read {}", path.display()))?)
}

/// Atomic write (temp file + rename) so a crash never leaves a torn vault.
pub fn write_file(path: &Path, file: &SealedFile) -> Result<()> {
    write_bytes(path, &serde_json::to_vec_pretty(file)?)
}

pub fn write_bytes(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, bytes).with_context(|| format!("Couldn't write {}", tmp.display()))?;
    fs::rename(&tmp, path).with_context(|| format!("Couldn't write {}", path.display()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fast_kdf() -> KdfParams {
        KdfParams { memory_kib: 1024, iterations: 1, ..KdfParams::generate() }
    }

    #[test]
    fn seal_open_roundtrip() {
        let kdf = fast_kdf();
        let key = derive_key("correct horse", &kdf).unwrap();
        let mut data = VaultData::default();
        data.entries.push(Entry::new("GitHub".into(), "me".into(), TotpParams::from_secret("JBSWY3DPEHPK3PXP")));
        let sealed = seal(&data, &key, &kdf).unwrap();
        let opened: VaultData = open(&sealed, &key).unwrap();
        assert_eq!(opened.entries.len(), 1);

        let wrong = derive_key("wrong", &kdf).unwrap();
        assert_eq!(open::<VaultData>(&sealed, &wrong).unwrap_err().to_string(), "Wrong password");

        // Tampering with the header (salt) must break authentication.
        let mut tampered = sealed.clone();
        tampered.kdf.salt = fast_kdf().salt;
        assert!(open::<VaultData>(&tampered, &key).is_err());
    }

    #[test]
    fn merge_last_writer_wins() {
        let a = Entry::new("A".into(), "a".into(), TotpParams::from_secret("JBSWY3DPEHPK3PXP"));
        let mut local = VaultData { entries: vec![a.clone()] };
        let mut remote = local.clone();
        remote.entries[0].issuer = "A2".into();
        remote.entries[0].updated_at += 10;
        remote.entries.push(Entry::new("B".into(), "b".into(), TotpParams::from_secret("JBSWY3DPEHPK3PXQ")));
        assert_eq!(local.merge(&remote), 2);
        assert_eq!(local.entries[0].issuer, "A2");
        assert_eq!(local.merge(&remote), 0);

        let mut stale = remote.clone();
        stale.entries[0].issuer = "old".into();
        stale.entries[0].updated_at -= 100;
        assert_eq!(local.merge(&stale), 0);
    }
}
