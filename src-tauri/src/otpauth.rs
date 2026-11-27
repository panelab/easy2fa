//! `otpauth://` URIs (Key Uri Format) and Google Authenticator
//! `otpauth-migration://` export payloads.

use anyhow::{anyhow, bail, Context, Result};
use base64::Engine;
use percent_encoding::{percent_decode_str, utf8_percent_encode, NON_ALPHANUMERIC};
use serde::Serialize;
use url::Url;

use crate::totp::{encode_secret, normalize_secret, Algorithm, TotpParams};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedAccount {
    pub issuer: String,
    pub label: String,
    pub params: TotpParams,
}

fn split_label(label: &str) -> (String, String) {
    match label.split_once(':') {
        Some((issuer, account)) => (issuer.trim().to_string(), account.trim().to_string()),
        None => (String::new(), label.trim().to_string()),
    }
}

pub fn parse_otpauth(uri: &str) -> Result<ParsedAccount> {
    let url = Url::parse(uri.trim()).map_err(|_| anyhow!("That isn't a valid otpauth:// link"))?;
    if url.scheme() != "otpauth" {
        bail!("Expected an otpauth:// link");
    }
    match url.host_str().map(|h| h.to_ascii_lowercase()) {
        Some(h) if h == "totp" => {}
        Some(h) if h == "hotp" => bail!("Counter-based (HOTP) codes aren't supported yet"),
        _ => bail!("Unsupported otpauth type"),
    }

    let raw_label = url.path().trim_start_matches('/');
    let label = percent_decode_str(raw_label).decode_utf8_lossy().to_string();
    let (mut issuer, account) = split_label(&label);

    let mut secret = None;
    let mut algorithm = Algorithm::Sha1;
    let mut digits = 6;
    let mut period = 30;
    for (key, value) in url.query_pairs() {
        match key.to_ascii_lowercase().as_str() {
            "secret" => secret = Some(value.to_string()),
            "issuer" if !value.trim().is_empty() => issuer = value.trim().to_string(),
            "algorithm" => algorithm = Algorithm::parse(&value)?,
            "digits" => digits = value.trim().parse().context("Invalid digits value")?,
            "period" => period = value.trim().parse().context("Invalid period value")?,
            _ => {}
        }
    }

    let params = TotpParams {
        secret: normalize_secret(&secret.ok_or_else(|| anyhow!("The link has no secret key"))?),
        algorithm,
        digits,
        period,
    };
    params.validate()?;
    Ok(ParsedAccount { issuer, label: account, params })
}

pub fn to_otpauth(issuer: &str, label: &str, params: &TotpParams) -> String {
    let enc = |s: &str| utf8_percent_encode(s, NON_ALPHANUMERIC).to_string();
    let full_label = if issuer.is_empty() { enc(label) } else { format!("{}:{}", enc(issuer), enc(label)) };
    let mut uri = format!(
        "otpauth://totp/{full_label}?secret={}&algorithm={}&digits={}&period={}",
        params.secret,
        params.algorithm.as_str(),
        params.digits,
        params.period
    );
    if !issuer.is_empty() {
        uri.push_str(&format!("&issuer={}", enc(issuer)));
    }
    uri
}

/// Parses a secret that may be a bare Base32 key or an otpauth:// URI
/// (password managers store both forms).
pub fn parse_secret_or_uri(value: &str, fallback_issuer: &str, fallback_label: &str) -> Result<ParsedAccount> {
    let value = value.trim();
    if value.to_ascii_lowercase().starts_with("otpauth://") {
        let mut parsed = parse_otpauth(value)?;
        if parsed.issuer.is_empty() {
            parsed.issuer = fallback_issuer.to_string();
        }
        if parsed.label.is_empty() {
            parsed.label = fallback_label.to_string();
        }
        return Ok(parsed);
    }
    if value.to_ascii_lowercase().starts_with("steam://") {
        bail!("Steam Guard codes aren't supported yet");
    }
    let params = TotpParams::from_secret(value);
    params.validate()?;
    Ok(ParsedAccount { issuer: fallback_issuer.into(), label: fallback_label.into(), params })
}

// ---------------------------------------------------------------------------
// Google Authenticator "Transfer accounts" QR codes
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationBatch {
    pub accounts: Vec<ParsedAccount>,
    pub skipped: usize,
    pub batch_index: u64,
    pub batch_size: u64,
}

enum Wire<'a> {
    Varint(u64),
    Bytes(&'a [u8]),
    Skip,
}

struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    fn varint(&mut self) -> Result<u64> {
        let mut result = 0u64;
        for shift in (0..64).step_by(7) {
            let byte = *self.buf.get(self.pos).ok_or_else(|| anyhow!("Truncated export data"))?;
            self.pos += 1;
            result |= ((byte & 0x7f) as u64) << shift;
            if byte & 0x80 == 0 {
                return Ok(result);
            }
        }
        bail!("Malformed export data")
    }

    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let end = self.pos.checked_add(n).filter(|&e| e <= self.buf.len()).ok_or_else(|| anyhow!("Truncated export data"))?;
        let out = &self.buf[self.pos..end];
        self.pos = end;
        Ok(out)
    }

    fn next(&mut self) -> Result<Option<(u64, Wire<'a>)>> {
        if self.pos >= self.buf.len() {
            return Ok(None);
        }
        let tag = self.varint()?;
        let field = tag >> 3;
        let wire = match tag & 7 {
            0 => Wire::Varint(self.varint()?),
            1 => {
                self.take(8)?;
                Wire::Skip
            }
            2 => {
                let len = self.varint()? as usize;
                Wire::Bytes(self.take(len)?)
            }
            5 => {
                self.take(4)?;
                Wire::Skip
            }
            other => bail!("Unsupported wire type {other} in export data"),
        };
        Ok(Some((field, wire)))
    }
}

fn parse_otp_parameters(buf: &[u8]) -> Result<Option<ParsedAccount>> {
    let mut r = Reader::new(buf);
    let (mut secret, mut name, mut issuer) = (Vec::new(), String::new(), String::new());
    let (mut algorithm, mut digits, mut otp_type) = (0u64, 0u64, 0u64);
    while let Some((field, wire)) = r.next()? {
        match (field, wire) {
            (1, Wire::Bytes(b)) => secret = b.to_vec(),
            (2, Wire::Bytes(b)) => name = String::from_utf8_lossy(b).into_owned(),
            (3, Wire::Bytes(b)) => issuer = String::from_utf8_lossy(b).into_owned(),
            (4, Wire::Varint(v)) => algorithm = v,
            (5, Wire::Varint(v)) => digits = v,
            (6, Wire::Varint(v)) => otp_type = v,
            _ => {}
        }
    }
    // 1 = HOTP: not supported. 0 (unspecified) is treated as TOTP.
    if otp_type == 1 || secret.is_empty() {
        return Ok(None);
    }
    let algorithm = match algorithm {
        0 | 1 => Algorithm::Sha1,
        2 => Algorithm::Sha256,
        3 => Algorithm::Sha512,
        _ => return Ok(None), // MD5
    };
    let digits = if digits == 2 { 8 } else { 6 };

    let (name_issuer, account) = split_label(&name);
    if issuer.trim().is_empty() {
        issuer = name_issuer;
    }
    let label = if account.is_empty() { name.trim().to_string() } else { account };

    Ok(Some(ParsedAccount {
        issuer: issuer.trim().to_string(),
        label,
        params: TotpParams { secret: encode_secret(&secret), algorithm, digits, period: 30 },
    }))
}

pub fn parse_migration(uri: &str) -> Result<MigrationBatch> {
    let url = Url::parse(uri.trim()).map_err(|_| anyhow!("That isn't a valid Google Authenticator export code"))?;
    if url.scheme() != "otpauth-migration" {
        bail!("Expected an otpauth-migration:// link");
    }
    let data = url
        .query_pairs()
        .find(|(k, _)| k == "data")
        .map(|(_, v)| v.into_owned())
        .ok_or_else(|| anyhow!("The export code has no data"))?
        // `+` in unescaped base64 is decoded as a space by form decoding.
        .replace(' ', "+");

    let engines = [
        base64::engine::general_purpose::STANDARD,
        base64::engine::general_purpose::STANDARD_NO_PAD,
        base64::engine::general_purpose::URL_SAFE,
        base64::engine::general_purpose::URL_SAFE_NO_PAD,
    ];
    let bytes = engines
        .iter()
        .find_map(|e| e.decode(data.as_bytes()).ok())
        .ok_or_else(|| anyhow!("Couldn't decode the export data"))?;

    let mut r = Reader::new(&bytes);
    let mut batch = MigrationBatch { accounts: Vec::new(), skipped: 0, batch_index: 0, batch_size: 1 };
    while let Some((field, wire)) = r.next()? {
        match (field, wire) {
            (1, Wire::Bytes(b)) => match parse_otp_parameters(b)? {
                Some(account) => batch.accounts.push(account),
                None => batch.skipped += 1,
            },
            (3, Wire::Varint(v)) => batch.batch_size = v.max(1),
            (4, Wire::Varint(v)) => batch.batch_index = v,
            _ => {}
        }
    }
    Ok(batch)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_otpauth() {
        let a = parse_otpauth("otpauth://totp/ACME%20Co:john@example.com?secret=JBSWY3DPEHPK3PXP&issuer=ACME%20Co&algorithm=SHA256&digits=8&period=60").unwrap();
        assert_eq!(a.issuer, "ACME Co");
        assert_eq!(a.label, "john@example.com");
        assert_eq!(a.params.algorithm, Algorithm::Sha256);
        assert_eq!(a.params.digits, 8);
        assert_eq!(a.params.period, 60);

        let b = parse_otpauth("otpauth://totp/GitHub:octocat?secret=jbswy3dpehpk3pxp").unwrap();
        assert_eq!(b.issuer, "GitHub");
        assert_eq!(b.params.secret, "JBSWY3DPEHPK3PXP");

        assert!(parse_otpauth("otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP").is_err());
        assert!(parse_otpauth("otpauth://totp/x").is_err());
    }

    #[test]
    fn roundtrips_otpauth() {
        let params = TotpParams::from_secret("JBSWY3DPEHPK3PXP");
        let uri = to_otpauth("Big Co", "me@x.com", &params);
        let parsed = parse_otpauth(&uri).unwrap();
        assert_eq!(parsed.issuer, "Big Co");
        assert_eq!(parsed.label, "me@x.com");
        assert_eq!(parsed.params, params);
    }

    fn varint(mut v: u64, out: &mut Vec<u8>) {
        loop {
            let b = (v & 0x7f) as u8;
            v >>= 7;
            if v == 0 {
                out.push(b);
                break;
            }
            out.push(b | 0x80);
        }
    }
    fn bytes_field(field: u64, data: &[u8], out: &mut Vec<u8>) {
        varint(field << 3 | 2, out);
        varint(data.len() as u64, out);
        out.extend_from_slice(data);
    }
    fn varint_field(field: u64, v: u64, out: &mut Vec<u8>) {
        varint(field << 3, out);
        varint(v, out);
    }

    #[test]
    fn parses_google_migration() {
        let mut p1 = Vec::new();
        bytes_field(1, b"12345678901234567890", &mut p1);
        bytes_field(2, b"Google:me@gmail.com", &mut p1);
        bytes_field(3, b"Google", &mut p1);
        varint_field(4, 1, &mut p1);
        varint_field(5, 1, &mut p1);
        varint_field(6, 2, &mut p1);

        let mut p2 = Vec::new(); // HOTP entry, should be skipped
        bytes_field(1, b"abcdefghij", &mut p2);
        bytes_field(2, b"legacy", &mut p2);
        varint_field(6, 1, &mut p2);

        let mut payload = Vec::new();
        bytes_field(1, &p1, &mut payload);
        bytes_field(1, &p2, &mut payload);
        varint_field(2, 1, &mut payload);
        varint_field(3, 2, &mut payload);
        varint_field(4, 0, &mut payload);

        let data = base64::engine::general_purpose::STANDARD.encode(&payload);
        let enc = utf8_percent_encode(&data, NON_ALPHANUMERIC).to_string();
        let batch = parse_migration(&format!("otpauth-migration://offline?data={enc}")).unwrap();
        assert_eq!(batch.accounts.len(), 1);
        assert_eq!(batch.skipped, 1);
        assert_eq!(batch.batch_size, 2);
        let a = &batch.accounts[0];
        assert_eq!(a.issuer, "Google");
        assert_eq!(a.label, "me@gmail.com");
        assert_eq!(a.params.secret, encode_secret(b"12345678901234567890"));

        // Unescaped '+' characters must survive too.
        let raw = parse_migration(&format!("otpauth-migration://offline?data={data}")).unwrap();
        assert_eq!(raw.accounts.len(), 1);
    }
}
