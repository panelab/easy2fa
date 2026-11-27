//! RFC 4226 (HOTP) / RFC 6238 (TOTP) code generation.

use std::sync::LazyLock;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, bail, Result};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "UPPERCASE")]
pub enum Algorithm {
    #[default]
    Sha1,
    Sha256,
    Sha512,
}

impl Algorithm {
    pub fn parse(s: &str) -> Result<Self> {
        match s.trim().to_ascii_uppercase().replace('-', "").as_str() {
            "SHA1" => Ok(Self::Sha1),
            "SHA256" => Ok(Self::Sha256),
            "SHA512" => Ok(Self::Sha512),
            other => bail!("Unsupported algorithm “{other}”"),
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Sha1 => "SHA1",
            Self::Sha256 => "SHA256",
            Self::Sha512 => "SHA512",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TotpParams {
    /// Base32-encoded shared secret.
    pub secret: String,
    pub algorithm: Algorithm,
    pub digits: u32,
    pub period: u64,
}

impl TotpParams {
    pub fn from_secret(secret: &str) -> Self {
        Self {
            secret: normalize_secret(secret),
            algorithm: Algorithm::Sha1,
            digits: 6,
            period: 30,
        }
    }

    pub fn validate(&self) -> Result<()> {
        decode_secret(&self.secret)?;
        if !(6..=8).contains(&self.digits) {
            bail!("Codes must be 6–8 digits long");
        }
        if !(1..=300).contains(&self.period) {
            bail!("Period must be between 1 and 300 seconds");
        }
        Ok(())
    }
}

/// Lenient Base32: authenticator secrets often have odd padding/trailing bits.
static BASE32: LazyLock<data_encoding::Encoding> = LazyLock::new(|| {
    let mut spec = data_encoding::BASE32_NOPAD.specification();
    spec.check_trailing_bits = false;
    spec.encoding().expect("valid base32 spec")
});

pub fn normalize_secret(secret: &str) -> String {
    secret
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect::<String>()
        .to_ascii_uppercase()
        .trim_end_matches('=')
        .to_string()
}

pub fn decode_secret(secret: &str) -> Result<Vec<u8>> {
    let cleaned = normalize_secret(secret);
    if cleaned.is_empty() {
        bail!("Secret key is empty");
    }
    let bytes = BASE32
        .decode(cleaned.as_bytes())
        .map_err(|_| anyhow!("That secret key isn't valid (expected Base32: letters A–Z and digits 2–7)"))?;
    if bytes.len() < 5 {
        bail!("Secret key is too short");
    }
    Ok(bytes)
}

pub fn encode_secret(bytes: &[u8]) -> String {
    data_encoding::BASE32_NOPAD.encode(bytes)
}

fn mac<M: Mac + hmac::digest::KeyInit>(key: &[u8], msg: &[u8]) -> Vec<u8> {
    let mut m = <M as hmac::digest::KeyInit>::new_from_slice(key).expect("HMAC accepts any key length");
    m.update(msg);
    m.finalize().into_bytes().to_vec()
}

pub fn hotp(key: &[u8], counter: u64, algorithm: Algorithm, digits: u32) -> String {
    let msg = counter.to_be_bytes();
    let hash = match algorithm {
        Algorithm::Sha1 => mac::<Hmac<sha1::Sha1>>(key, &msg),
        Algorithm::Sha256 => mac::<Hmac<sha2::Sha256>>(key, &msg),
        Algorithm::Sha512 => mac::<Hmac<sha2::Sha512>>(key, &msg),
    };
    let offset = (hash[hash.len() - 1] & 0x0f) as usize;
    let bin = ((hash[offset] as u32 & 0x7f) << 24)
        | ((hash[offset + 1] as u32) << 16)
        | ((hash[offset + 2] as u32) << 8)
        | (hash[offset + 3] as u32);
    let digits = digits.clamp(6, 9);
    format!("{:0width$}", bin % 10u32.pow(digits), width = digits as usize)
}

pub struct Code {
    pub current: String,
    pub next: String,
    /// Unix time (ms) at which `current` stops being valid.
    pub expires_at: u64,
}

pub fn generate(params: &TotpParams, unix_ms: u64) -> Result<Code> {
    let key = decode_secret(&params.secret)?;
    let period = params.period.max(1);
    let counter = (unix_ms / 1000) / period;
    Ok(Code {
        current: hotp(&key, counter, params.algorithm, params.digits),
        next: hotp(&key, counter + 1, params.algorithm, params.digits),
        expires_at: (counter + 1) * period * 1000,
    })
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    // RFC 6238 Appendix B test vectors.
    #[test]
    fn rfc6238_vectors() {
        let k1 = b"12345678901234567890";
        let k256 = b"12345678901234567890123456789012";
        let k512 = b"1234567890123456789012345678901234567890123456789012345678901234";
        let cases: [(u64, &str, &str, &str); 3] = [
            (59, "94287082", "46119246", "90693936"),
            (1111111109, "07081804", "68084774", "25091201"),
            (20000000000, "65353130", "77737706", "47863826"),
        ];
        for (t, s1, s256, s512) in cases {
            assert_eq!(hotp(k1, t / 30, Algorithm::Sha1, 8), s1);
            assert_eq!(hotp(k256, t / 30, Algorithm::Sha256, 8), s256);
            assert_eq!(hotp(k512, t / 30, Algorithm::Sha512, 8), s512);
        }
    }

    #[test]
    fn generate_via_base32() {
        let params = TotpParams {
            secret: encode_secret(b"12345678901234567890").to_lowercase(),
            algorithm: Algorithm::Sha1,
            digits: 8,
            period: 30,
        };
        let code = generate(&params, 59_000).unwrap();
        assert_eq!(code.current, "94287082");
        assert_eq!(code.expires_at, 60_000);
    }

    #[test]
    fn secret_normalisation() {
        assert!(decode_secret("jbsw y3dp ehpk 3pxp").is_ok());
        assert!(decode_secret("JBSWY3DPEHPK3PXP====").is_ok());
        assert!(decode_secret("not base32!").is_err());
    }
}
