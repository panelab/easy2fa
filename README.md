<img src="assets/icon.svg" width="64" height="64" alt="">

# easy2fa

**Your 2FA codes, one shortcut away.** Press <kbd>⌘</kbd><kbd>⇧</kbd><kbd>K</kbd> (<kbd>Ctrl</kbd><kbd>Shift</kbd><kbd>K</kbd> on Windows/Linux), type a few letters, hit <kbd>Enter</kbd>, and the code is on your clipboard. No more unlocking your phone and retyping six digits.

Open source, local-first, no account.

**[Download the latest release](https://github.com/panelab/easy2fa/releases/latest)** for macOS, Windows or Linux.

## Features

- **⌘K palette.** Global shortcut, fuzzy search, favorites and recents, live countdown, copy the next code early, auto-clear the clipboard.
- **Add accounts any way.** Paste a screenshot of a QR code, drop an image, paste an `otpauth://` link, or type a setup key.
- **Import from Google Authenticator.** Decodes its *Transfer accounts* QR codes (`otpauth-migration://`, multi-batch).
- **1Password and Bitwarden.** Shows TOTP codes you already keep there, read-only through their official CLIs. Kept in memory only.
- **WhatsApp-style Google Drive backup.** An end-to-end encrypted copy in Drive's hidden *app data* folder. Backs up automatically on change, and you can restore on a new computer from the welcome screen.
- **Folder sync.** Point it at iCloud Drive, Dropbox or OneDrive for a two-way merge across computers, deletions included.
- **Encrypted export/import** of a single backup file.
- Tray / menu-bar app, launch at login, auto-lock, unlock through the OS keychain.

## Security model

| | |
|---|---|
| Key derivation | Argon2id (64 MiB, 3 iterations) from your master password |
| Encryption | XChaCha20-Poly1305, with the vault header authenticated as associated data |
| At rest | `vault.json` in the app data dir is always encrypted |
| Backups | The same ciphertext goes to Drive and sync folders. Google can't read it, and neither can we |
| Drive access | `drive.appdata` scope only: easy2fa can't see any of your other files |
| Integrations | 1Password/Bitwarden secrets are never written to disk |
| Keychain unlock | Optional. Stores the derived key in macOS Keychain / Windows Credential Manager / Secret Service |

Your master password can't be recovered, by design. Lose it and the backups can't be opened.

> Trade-off: keeping 2FA secrets on the same computer as your passwords makes them less of a *second* factor. 1Password and Bitwarden make the same trade-off. Use auto-lock if that matters to you.

## Development

Prerequisites: [Rust](https://rustup.rs), Node 20+, and the [Tauri system dependencies](https://v2.tauri.app/start/prerequisites/) for your OS.

```bash
npm install
npm run tauri dev       # run the desktop app with hot reload
npm run dev             # UI only, in a browser, with a mock backend
                        #   (?state=onboarding|locked|empty, ?view=add|settings)
cd src-tauri && cargo test
npm run tauri build     # release installers (.dmg / .msi / .deb / .AppImage)
```

To publish a release, bump the version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, then push a tag (`git tag v0.2.0 && git push origin v0.2.0`). GitHub Actions builds every installer and attaches it to the release.

In the browser preview, the mock vault's password is `password`.

## Google Drive setup

Google requires every app to have its own OAuth client:

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project and **enable the Google Drive API**.
2. **OAuth consent screen**: External, add the scope `.../auth/drive.appdata`, and add yourself as a test user.
3. **Credentials → Create OAuth client ID → Desktop app**.
4. Either bake the client into your build:
   ```bash
   EASY2FA_GOOGLE_CLIENT_ID=… EASY2FA_GOOGLE_CLIENT_SECRET=… npm run tauri build
   ```
   or paste both into **Settings → Backup & sync → Advanced**. (A desktop client "secret" isn't really secret; the flow is protected by PKCE.)

> While the consent screen is in *Testing* mode, Google expires refresh tokens after 7 days, so you'll have to reconnect weekly. Submit the app for verification before releasing it publicly. `drive.appdata` isn't one of Google's restricted scopes.

## How the pieces fit

```
src/                     React + Tailwind UI (Linear-style)
  views/Palette.tsx      the ⌘K list, actions menu (⌘K inside the palette)
  views/AddAccount.tsx   QR / setup key / Google Authenticator import
  views/Settings.tsx     general, security, backup & sync, integrations
  views/Gate.tsx         onboarding (create / restore from Drive / file) and unlock
  lib/mock.ts            in-browser fake backend for UI work
src-tauri/src/
  totp.rs                RFC 6238 codes (tested against the RFC vectors)
  otpauth.rs             otpauth:// and Google Authenticator migration parsing
  vault.rs               Argon2id + XChaCha20-Poly1305, merge with tombstones
  state.rs               unlocked session, folder sync, keychain
  gdrive.rs              OAuth (loopback + PKCE) and appDataFolder backup
  providers.rs           1Password `op` / Bitwarden `bw` CLIs
  commands.rs            everything the UI calls
  lib.rs / window.rs     tray, global shortcut, floating window
```

## Known limitations

- Counter-based (HOTP) and Steam Guard codes aren't supported yet.
- Microsoft Authenticator and Authy can't export. Re-enroll those accounts by scanning a fresh QR code.
- Bitwarden asks for its master password once per app launch.
- No mobile app. Your phone authenticator keeps working alongside easy2fa.

## License

MIT
