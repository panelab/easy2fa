import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { mockInvoke, mockListen } from "./mock";

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export type Source = "local" | "1password" | "bitwarden";

export interface Item {
  id: string;
  source: Source;
  issuer: string;
  label: string;
  code: string;
  nextCode: string;
  period: number;
  digits: number;
  expiresAt: number;
  favorite: boolean;
  lastUsedAt: number;
}

export interface Settings {
  shortcut: string;
  keychainUnlock: boolean;
  autoLockMinutes: number;
  clearClipboardSeconds: number;
  launchAtLogin: boolean;
  syncFolder: string | null;
  gdriveAutoBackup: boolean;
  gdriveEmail: string | null;
  gdriveLastBackupAt: number | null;
  gdriveLastError: string | null;
  onepasswordEnabled: boolean;
  googleClientId: string | null;
  googleClientSecret: string | null;
}

export interface ProviderStatus {
  installed: boolean;
  connected: boolean;
  loading: boolean;
  count: number;
  error: string | null;
}

export interface Status {
  hasVault: boolean;
  unlocked: boolean;
  accountCount: number;
  settings: Settings;
  gdrive: {
    connected: boolean;
    configured: boolean;
    email: string | null;
    lastBackupAt: number | null;
    lastError: string | null;
    running: boolean;
  };
  folderError: string | null;
  onepassword: ProviderStatus;
  bitwarden: ProviderStatus;
  platform: "macos" | "windows" | "linux" | string;
  version: string;
}

export interface ImportResult {
  added: number;
  duplicates: number;
  skipped: number;
  batchIndex: number;
  batchSize: number;
}

export interface RemoteBackup {
  exists: boolean;
  modifiedTime: string | null;
  sameVault: boolean;
}

export type SettingsPatch = Partial<
  Pick<
    Settings,
    | "shortcut"
    | "keychainUnlock"
    | "autoLockMinutes"
    | "clearClipboardSeconds"
    | "launchAtLogin"
    | "gdriveAutoBackup"
    | "googleClientId"
    | "googleClientSecret"
  >
>;

function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const run = isTauri ? invoke<T>(cmd, args) : mockInvoke<T>(cmd, args);
  return run.catch((e: unknown) => {
    throw new Error(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
  });
}

export function on(event: string, handler: (payload: unknown) => void): Promise<UnlistenFn> {
  return isTauri ? listen(event, (e) => handler(e.payload)) : mockListen(event, handler);
}

export const api = {
  status: () => call<Status>("status"),
  createVault: (password: string) => call<Status>("create_vault", { password }),
  unlock: (password: string) => call<Status>("unlock", { password }),
  lock: () => call<void>("lock"),
  changePassword: (current: string, next: string) => call<void>("change_password", { current, new: next }),

  listItems: () => call<Item[]>("list_items"),
  copyCode: (id: string, next = false) => call<void>("copy_code", { id, next }),
  addAccount: (a: { issuer: string; label: string; secret: string; algorithm?: string; digits?: number; period?: number }) =>
    call<ImportResult>("add_account", a),
  importUri: (uri: string) => call<ImportResult>("import_uri", { uri }),
  updateAccount: (id: string, issuer: string, label: string) => call<void>("update_account", { id, issuer, label }),
  toggleFavorite: (id: string) => call<void>("toggle_favorite", { id }),
  deleteAccount: (id: string) => call<void>("delete_account", { id }),
  accountUri: (id: string) => call<string>("account_uri", { id }),

  updateSettings: (patch: SettingsPatch) => call<Status>("update_settings", { patch }),
  setHideOnBlur: (value: boolean) => call<void>("set_hide_on_blur", { value }),
  hideWindow: () => call<void>("hide_window"),
  openUrl: (url: string) => call<void>("open_url", { url }),

  exportBackup: (path: string) => call<void>("export_backup", { path }),
  importBackup: (path: string, password: string) => call<ImportResult>("import_backup", { path, password }),
  setSyncFolder: (path: string | null) => call<Status>("set_sync_folder", { path }),
  syncNow: () => call<Status>("sync_now"),

  onepasswordConnect: () => call<void>("onepassword_connect"),
  onepasswordDisconnect: () => call<Status>("onepassword_disconnect"),
  bitwardenConnect: (password: string) => call<Status>("bitwarden_connect", { password }),
  bitwardenDisconnect: () => call<Status>("bitwarden_disconnect"),

  gdriveConnect: () => call<Status>("gdrive_connect"),
  gdriveDisconnect: () => call<Status>("gdrive_disconnect"),
  gdriveInspect: () => call<RemoteBackup>("gdrive_inspect"),
  gdriveRestore: (password: string) => call<ImportResult>("gdrive_restore", { password }),
  gdriveBackup: (force = false) => call<Status>("gdrive_backup", { force }),
};

/** Native file pickers (no-ops in the browser preview). */
export const dialogs = {
  async pickFolder(title: string): Promise<string | null> {
    if (!isTauri) return "/Users/you/Library/Mobile Documents/com~apple~CloudDocs/easy2fa";
    const { open } = await import("@tauri-apps/plugin-dialog");
    const r = await open({ directory: true, title });
    return typeof r === "string" ? r : null;
  },
  async pickBackupFile(): Promise<string | null> {
    if (!isTauri) return "/Users/you/Downloads/easy2fa-backup.json";
    const { open } = await import("@tauri-apps/plugin-dialog");
    const r = await open({ title: "Choose an easy2fa backup", filters: [{ name: "easy2fa backup", extensions: ["json", "easy2fa"] }] });
    return typeof r === "string" ? r : null;
  },
  async saveBackupFile(): Promise<string | null> {
    if (!isTauri) return "/Users/you/Downloads/easy2fa-backup.json";
    const { save } = await import("@tauri-apps/plugin-dialog");
    const date = new Date().toISOString().slice(0, 10);
    return save({ title: "Export encrypted backup", defaultPath: `easy2fa-backup-${date}.json`, filters: [{ name: "easy2fa backup", extensions: ["json"] }] });
  },
};
