// In-browser stand-in for the Rust backend so the UI can be developed and
// previewed with plain `npm run dev`. Use ?state=onboarding|locked|empty.
import type { Item, Status } from "./api";

type Handler = (payload: unknown) => void;
const listeners = new Map<string, Set<Handler>>();

const params = new URLSearchParams(typeof location !== "undefined" ? location.search : "");
const initial = params.get("state");

const sample: Array<[string, string, Item["source"], boolean]> = [
  ["GitHub", "octocat@github.com", "local", true],
  ["Google", "alex.morgan@gmail.com", "local", true],
  ["Stripe", "alex@acme.io", "local", false],
  ["AWS", "root · acme-prod", "1password", false],
  ["Linear", "alex@acme.io", "local", false],
  ["Cloudflare", "ops@acme.io", "local", false],
  ["Vercel", "alex-morgan", "bitwarden", false],
  ["Figma", "alex@acme.io", "local", false],
  ["Discord", "alexm#2041", "local", false],
  ["Notion", "alex@acme.io", "1password", false],
];

const db = {
  hasVault: initial !== "onboarding",
  unlocked: initial !== "onboarding" && initial !== "locked",
  items: (initial === "empty" ? [] : sample).map(([issuer, label, source, favorite], i) => ({
    id: `id-${i}`,
    issuer,
    label,
    source,
    favorite,
    period: 30,
    digits: 6,
    lastUsedAt: i < 4 ? Date.now() - i * 60000 : 0,
  })),
  settings: {
    shortcut: "CommandOrControl+Shift+K",
    keychainUnlock: true,
    autoLockMinutes: 0,
    clearClipboardSeconds: 30,
    launchAtLogin: true,
    syncFolder: null as string | null,
    gdriveAutoBackup: true,
    gdriveEmail: "alex.morgan@gmail.com" as string | null,
    gdriveLastBackupAt: Date.now() - 1000 * 60 * 42 as number | null,
    gdriveLastError: null,
    onepasswordEnabled: true,
    googleClientId: null,
    googleClientSecret: null,
  },
};

function code(seed: string, counter: number) {
  let h = 2166136261;
  for (const c of `${seed}:${counter}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return String(Math.abs(h) % 1_000_000).padStart(6, "0");
}

function items(): Item[] {
  const now = Date.now();
  return db.items.map((it) => {
    const counter = Math.floor(now / 1000 / it.period);
    return {
      ...it,
      code: code(it.id, counter),
      nextCode: code(it.id, counter + 1),
      expiresAt: (counter + 1) * it.period * 1000,
    };
  });
}

function status(): Status {
  return {
    hasVault: db.hasVault,
    unlocked: db.unlocked,
    accountCount: db.items.length,
    settings: { ...db.settings },
    gdrive: {
      connected: !!db.settings.gdriveEmail,
      configured: true,
      email: db.settings.gdriveEmail,
      lastBackupAt: db.settings.gdriveLastBackupAt,
      lastError: null,
      running: false,
    },
    folderError: null,
    onepassword: { installed: true, connected: true, loading: false, count: 2, error: null },
    bitwarden: { installed: true, connected: true, loading: false, count: 1, error: null },
    platform: navigator.platform.toLowerCase().includes("mac") ? "macos" : "windows",
    version: "0.1.0",
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const emit = (event: string) => listeners.get(event)?.forEach((h) => h(null));

export async function mockInvoke<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const a = args as Record<string, any>;
  const out = (v: unknown) => v as T;
  switch (cmd) {
    case "status":
      return out(status());
    case "create_vault":
      await wait(500);
      if (String(a.password).length < 8) throw "Use at least 8 characters for your master password";
      db.hasVault = db.unlocked = true;
      return out(status());
    case "unlock":
      await wait(400);
      if (a.password !== "password") throw "Wrong password";
      db.unlocked = true;
      return out(status());
    case "lock":
      db.unlocked = false;
      emit("locked");
      return out(undefined);
    case "list_items":
      return out(items());
    case "copy_code": {
      const it = items().find((i) => i.id === a.id);
      if (it) await navigator.clipboard?.writeText(a.next ? it.nextCode : it.code).catch(() => {});
      const raw = db.items.find((i) => i.id === a.id);
      if (raw) raw.lastUsedAt = Date.now();
      return out(undefined);
    }
    case "add_account":
      db.items.push({ id: `id-${Date.now()}`, issuer: a.issuer, label: a.label, source: "local", favorite: false, period: a.period ?? 30, digits: a.digits ?? 6, lastUsedAt: 0 });
      return out({ added: 1, duplicates: 0, skipped: 0, batchIndex: 0, batchSize: 1 });
    case "import_uri":
      await wait(300);
      return out({ added: 3, duplicates: 1, skipped: 0, batchIndex: 0, batchSize: 2 });
    case "toggle_favorite": {
      const raw = db.items.find((i) => i.id === a.id);
      if (raw) raw.favorite = !raw.favorite;
      return out(undefined);
    }
    case "update_account": {
      const raw = db.items.find((i) => i.id === a.id);
      if (raw) Object.assign(raw, { issuer: a.issuer, label: a.label });
      return out(undefined);
    }
    case "delete_account":
      db.items = db.items.filter((i) => i.id !== a.id);
      return out(undefined);
    case "account_uri":
      return out("otpauth://totp/Example:me?secret=JBSWY3DPEHPK3PXP");
    case "update_settings":
      Object.assign(db.settings, a.patch);
      return out(status());
    case "set_sync_folder":
      db.settings.syncFolder = a.path;
      return out(status());
    case "gdrive_connect":
      await wait(1200);
      db.settings.gdriveEmail = "alex.morgan@gmail.com";
      return out(status());
    case "gdrive_disconnect":
      db.settings.gdriveEmail = null;
      db.settings.gdriveLastBackupAt = null;
      return out(status());
    case "gdrive_backup":
      await wait(900);
      db.settings.gdriveLastBackupAt = Date.now();
      return out(status());
    case "gdrive_inspect":
      await wait(500);
      return out({ exists: true, modifiedTime: new Date(Date.now() - 86400000).toISOString(), sameVault: db.unlocked });
    case "gdrive_restore":
    case "import_backup":
      await wait(700);
      if (a.password !== "password") throw "Wrong password";
      db.hasVault = db.unlocked = true;
      return out({ added: 10, duplicates: 0, skipped: 0, batchIndex: 0, batchSize: 1 });
    case "bitwarden_connect":
    case "onepassword_disconnect":
    case "bitwarden_disconnect":
    case "sync_now":
      await wait(400);
      return out(status());
    default:
      return out(undefined);
  }
}

export async function mockListen(event: string, handler: Handler) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event)!.add(handler);
  return () => listeners.get(event)?.delete(handler);
}
