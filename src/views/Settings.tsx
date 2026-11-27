import { useEffect, useState, type ReactNode } from "react";
import {
  ChevronDown,
  Cloud,
  CloudUpload,
  Download,
  ExternalLink,
  FolderSync,
  Info,
  KeyRound,
  Lock,
  Plug,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { api, dialogs, type Status } from "../lib/api";
import { acceleratorFromEvent, isMac, shortcutKeys, timeAgo } from "../lib/format";
import { Logo, ViewHeader } from "../components/Shell";
import { Button, cx, ErrorText, Field, Input, Kbd, Select, Switch, useToast } from "../components/ui";
import { ConfirmDialog, Modal } from "./Palette";

type Section = "general" | "security" | "backup" | "integrations" | "about";

const sections: Array<{ id: Section; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: "general", label: "General", icon: Settings2 },
  { id: "security", label: "Security", icon: ShieldCheck },
  { id: "backup", label: "Backup & sync", icon: Cloud },
  { id: "integrations", label: "Integrations", icon: Plug },
  { id: "about", label: "About", icon: Info },
];

export function Settings({
  status,
  setStatus,
  onBack,
  initial = "general",
}: {
  status: Status;
  setStatus: (s: Status) => void;
  onBack: () => void;
  initial?: Section;
}) {
  const [section, setSection] = useState<Section>(initial);
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !(e.target instanceof HTMLInputElement) && !document.querySelector("[data-recording]")) onBack();
      }}
    >
      <ViewHeader title="Settings" onBack={onBack} />
      <div className="flex min-h-0 flex-1">
        <nav className="flex w-[176px] shrink-0 flex-col gap-0.5 border-r border-line bg-subtle p-2">
          {sections.map((s) => (
            <button
              key={s.id}
              onClick={() => setSection(s.id)}
              className={cx(
                "flex h-7 items-center gap-2 rounded-md px-2 text-[12.5px] font-medium outline-none transition-colors",
                section === s.id ? "bg-selected text-fg" : "text-muted hover:bg-hover hover:text-fg",
              )}
            >
              <s.icon className="size-3.5" />
              {s.label}
            </button>
          ))}
        </nav>
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[500px] px-6 py-5">
            {section === "general" && <General status={status} setStatus={setStatus} />}
            {section === "security" && <Security status={status} setStatus={setStatus} />}
            {section === "backup" && <Backup status={status} setStatus={setStatus} />}
            {section === "integrations" && <Integrations status={status} setStatus={setStatus} />}
            {section === "about" && <About status={status} />}
          </div>
        </div>
      </div>
    </div>
  );
}

type SectionProps = { status: Status; setStatus: (s: Status) => void };

function H({ title, desc }: { title: string; desc?: string }) {
  return (
    <div className="mb-4">
      <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{title}</h2>
      {desc && <p className="mt-0.5 text-[12.5px] text-muted">{desc}</p>}
    </div>
  );
}

function Group({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="mb-5">
      {title && <div className="mb-1.5 text-[11.5px] font-medium text-faint">{title}</div>}
      <div className="overflow-hidden rounded-lg border border-line bg-elevated">{children}</div>
    </div>
  );
}

function Row({ label, desc, children }: { label: ReactNode; desc?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-h-[48px] items-center justify-between gap-4 border-b border-line px-3.5 py-2.5 last:border-b-0">
      <div className="min-w-0">
        <div className="text-[12.5px] font-medium">{label}</div>
        {desc && <div className="mt-0.5 text-[11.5px] leading-snug text-muted">{desc}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

function usePatch(setStatus: (s: Status) => void) {
  const toast = useToast();
  return async (patch: Parameters<typeof api.updateSettings>[0]) => {
    try {
      setStatus(await api.updateSettings(patch));
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };
}

// ---------------------------------------------------------------------------

function ShortcutRecorder({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [recording, setRecording] = useState(false);
  return (
    <button
      data-recording={recording || undefined}
      onClick={() => setRecording(true)}
      onBlur={() => setRecording(false)}
      onKeyDown={(e) => {
        if (!recording) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") return setRecording(false);
        const acc = acceleratorFromEvent(e);
        if (acc) {
          setRecording(false);
          onChange(acc);
        }
      }}
      className={cx(
        "flex h-7 min-w-[96px] items-center justify-center gap-1 rounded-md border px-2 text-[12px] outline-none transition-colors",
        recording ? "border-accent bg-accent-soft text-accent ring-[3px] ring-[var(--ring)]/40" : "border-line-strong bg-elevated hover:bg-hover",
      )}
    >
      {recording ? (
        "Press keys…"
      ) : (
        shortcutKeys(value).map((k) => (
          <Kbd key={k} className="bg-elevated">
            {k}
          </Kbd>
        ))
      )}
    </button>
  );
}

function General({ status, setStatus }: SectionProps) {
  const patch = usePatch(setStatus);
  const s = status.settings;
  return (
    <>
      <H title="General" desc="How easy2fa opens and behaves." />
      <Group>
        <Row label="Open easy2fa" desc="Global shortcut that works from any app. Click to record a new one.">
          <ShortcutRecorder value={s.shortcut} onChange={(shortcut) => patch({ shortcut })} />
        </Row>
        <Row label="Launch at login" desc="Start quietly in the menu bar when you log in.">
          <Switch checked={s.launchAtLogin} onChange={(launchAtLogin) => patch({ launchAtLogin })} />
        </Row>
      </Group>
      <Group title="Clipboard">
        <Row label="Clear copied codes" desc="Removes the code from your clipboard after it's no longer needed.">
          <Select
            value={s.clearClipboardSeconds}
            onChange={(clearClipboardSeconds) => patch({ clearClipboardSeconds })}
            options={[
              { value: 15, label: "After 15 seconds" },
              { value: 30, label: "After 30 seconds" },
              { value: 60, label: "After 1 minute" },
              { value: 0, label: "Never" },
            ]}
          />
        </Row>
      </Group>
    </>
  );
}

function Security({ status, setStatus }: SectionProps) {
  const patch = usePatch(setStatus);
  const toast = useToast();
  const s = status.settings;
  const [changing, setChanging] = useState(false);
  return (
    <>
      <H title="Security" desc="Your vault is encrypted with Argon2id + XChaCha20-Poly1305." />
      <Group>
        <Row
          label="Unlock automatically"
          desc={`Store the vault key in ${isMac ? "macOS Keychain" : status.platform === "windows" ? "Windows Credential Manager" : "the system keyring"}, so the shortcut opens straight to your codes.`}
        >
          <Switch checked={s.keychainUnlock} onChange={(keychainUnlock) => patch({ keychainUnlock })} />
        </Row>
        <Row label="Auto-lock" desc="Forget the key from memory after a period of inactivity.">
          <Select
            value={s.autoLockMinutes}
            onChange={(autoLockMinutes) => patch({ autoLockMinutes })}
            options={[
              { value: 0, label: "Never" },
              { value: 5, label: "After 5 minutes" },
              { value: 15, label: "After 15 minutes" },
              { value: 60, label: "After 1 hour" },
              { value: 240, label: "After 4 hours" },
            ]}
          />
        </Row>
      </Group>
      <Group>
        <Row label="Master password" desc="Re-encrypts your vault and future backups.">
          <Button size="sm" icon={<KeyRound className="size-3.5" />} onClick={() => setChanging(true)}>
            Change…
          </Button>
        </Row>
        <Row label="Lock now" desc="Requires your master password to open again.">
          <Button size="sm" icon={<Lock className="size-3.5" />} onClick={() => api.lock()}>
            Lock
          </Button>
        </Row>
      </Group>
      {changing && (
        <ChangePassword
          onClose={() => setChanging(false)}
          onDone={() => {
            setChanging(false);
            toast("Master password changed");
          }}
        />
      )}
    </>
  );
}

function ChangePassword({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Modal onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (next !== confirm) return setError("New passwords don't match");
          setBusy(true);
          setError("");
          try {
            await api.changePassword(current, next);
            onDone();
          } catch (err) {
            setError((err as Error).message);
            setBusy(false);
          }
        }}
      >
        <div className="text-[14px] font-medium">Change master password</div>
        <Field label="Current password">
          <Input type="password" autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <Field label="New password">
          <Input type="password" value={next} onChange={(e) => setNext(e.target.value)} placeholder="At least 8 characters" />
        </Field>
        <Field label="Confirm new password">
          <Input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} invalid={!!confirm && confirm !== next} />
        </Field>
        <ErrorText>{error}</ErrorText>
        <div className="mt-1 flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!current || next.length < 8}>
            Change password
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------

function GoogleGlyph() {
  return (
    <svg viewBox="0 0 48 48" className="size-[18px]">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2c-2 1.5-4.5 2.4-7.2 2.4-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

function Backup({ status, setStatus }: SectionProps) {
  const toast = useToast();
  const patch = usePatch(setStatus);
  const g = status.gdrive;
  const [busy, setBusy] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [importPath, setImportPath] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(false);

  async function act(name: string, fn: () => Promise<void>) {
    setBusy(name);
    try {
      await fn();
    } catch (e) {
      const msg = (e as Error).message;
      if (msg.startsWith("CONFLICT:")) setConflict(true);
      else toast(msg, "error");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <H title="Backup & sync" desc="Backups are end-to-end encrypted with your master password. Google and we can't read them." />

      <div className="mb-5 overflow-hidden rounded-lg border border-line bg-elevated">
        <div className="flex items-start gap-3 p-3.5">
          <div className="grid size-9 shrink-0 place-items-center rounded-lg border border-line bg-subtle">
            <GoogleGlyph />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <div className="text-[13px] font-medium">Google Drive backup</div>
              {g.connected && <span className="rounded-full bg-success-soft px-1.5 py-[1px] text-[10.5px] font-medium text-success">On</span>}
            </div>
            <div className="mt-0.5 text-[11.5px] leading-snug text-muted">
              {g.connected ? (
                <>
                  {g.email ?? "Connected"} · {g.running || busy === "backup" ? "backing up…" : `last backup ${timeAgo(g.lastBackupAt)}`}
                </>
              ) : (
                "Like WhatsApp: a hidden, encrypted copy in your Drive's app folder. Restore it on any computer."
              )}
            </div>
            {g.connected && g.lastError && !g.lastError.startsWith("CONFLICT:") && <div className="mt-1.5"><ErrorText>{g.lastError}</ErrorText></div>}
            {g.connected && g.lastError?.startsWith("CONFLICT:") && (
              <div className="mt-1.5">
                <ErrorText>
                  Drive has a backup from a different vault.{" "}
                  <button className="underline" onClick={() => setConflict(true)}>
                    Resolve…
                  </button>
                </ErrorText>
              </div>
            )}
          </div>
          {!g.connected && (
            <Button
              size="sm"
              variant="primary"
              loading={busy === "connect"}
              disabled={!g.configured}
              onClick={() =>
                act("connect", async () => {
                  const s = await api.gdriveConnect();
                  setStatus(s);
                  toast("Google Drive connected");
                  setStatus(await api.gdriveBackup().catch((e) => {
                    if ((e as Error).message.startsWith("CONFLICT:")) setConflict(true);
                    return s;
                  }));
                })
              }
            >
              {busy === "connect" ? "Check your browser…" : "Connect"}
            </Button>
          )}
        </div>
        {!g.configured && !g.connected && (
          <div className="border-t border-line bg-subtle px-3.5 py-2 text-[11.5px] text-muted">
            Needs a Google OAuth client ID. Add one under <b className="font-medium">Advanced</b> below (see README).
          </div>
        )}
        {g.connected && (
          <>
            <div className="flex items-center justify-between border-t border-line px-3.5 py-2.5">
              <span className="text-[12.5px]">Back up automatically when something changes</span>
              <Switch checked={status.settings.gdriveAutoBackup} onChange={(gdriveAutoBackup) => patch({ gdriveAutoBackup })} />
            </div>
            <div className="flex items-center gap-2 border-t border-line bg-subtle px-3.5 py-2.5">
              <Button size="sm" icon={<CloudUpload className="size-3.5" />} loading={busy === "backup"} onClick={() => act("backup", async () => setStatus(await api.gdriveBackup()))}>
                Back up now
              </Button>
              <Button size="sm" icon={<Download className="size-3.5" />} onClick={() => setRestoring(true)}>
                Restore…
              </Button>
              <div className="flex-1" />
              <Button size="sm" variant="ghost" onClick={() => setDisconnecting(true)}>
                Disconnect
              </Button>
            </div>
          </>
        )}
      </div>

      <Group title="Sync folder">
        <Row
          label={
            <span className="flex items-center gap-1.5">
              <FolderSync className="size-3.5 text-muted" /> Sync through a cloud folder
            </span>
          }
          desc={
            status.settings.syncFolder ? (
              <span className="break-all">{status.settings.syncFolder}</span>
            ) : (
              "Pick a folder in iCloud Drive, Dropbox or OneDrive. Every computer using that folder stays in sync."
            )
          }
        >
          {status.settings.syncFolder ? (
            <>
              <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} loading={busy === "sync"} onClick={() => act("sync", async () => setStatus(await api.syncNow()))} />
              <Button size="sm" onClick={() => act("folder", async () => setStatus(await api.setSyncFolder(null)))}>
                Stop
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              onClick={() =>
                act("folder", async () => {
                  const p = await dialogs.pickFolder("Choose a sync folder");
                  if (p) setStatus(await api.setSyncFolder(p));
                })
              }
            >
              Choose…
            </Button>
          )}
        </Row>
        {status.folderError && (
          <div className="border-t border-line px-3.5 py-2">
            <ErrorText>{status.folderError}</ErrorText>
          </div>
        )}
      </Group>

      <Group title="Encrypted file">
        <Row label="Export backup" desc="Save an encrypted copy anywhere. Opens with your master password.">
          <Button
            size="sm"
            icon={<Upload className="size-3.5" />}
            onClick={() =>
              act("export", async () => {
                const p = await dialogs.saveBackupFile();
                if (p) {
                  await api.exportBackup(p);
                  toast("Encrypted backup saved");
                }
              })
            }
          >
            Export…
          </Button>
        </Row>
        <Row label="Import backup" desc="Merge accounts from an easy2fa backup file.">
          <Button
            size="sm"
            icon={<Download className="size-3.5" />}
            onClick={async () => {
              const p = await dialogs.pickBackupFile();
              if (p) setImportPath(p);
            }}
          >
            Import…
          </Button>
        </Row>
      </Group>

      <button onClick={() => setAdvanced((v) => !v)} className="mb-2 flex items-center gap-1 text-[12px] text-muted outline-none hover:text-fg">
        <ChevronDown className={cx("size-3.5 transition-transform", !advanced && "-rotate-90")} /> Advanced
      </button>
      {advanced && <GoogleClient status={status} setStatus={setStatus} />}

      {conflict && (
        <ConfirmDialog
          title="Replace the backup in Google Drive?"
          body="Drive already has an easy2fa backup made with a different master password, maybe from another computer. To keep its accounts, choose Cancel and use Restore… to merge it first. Otherwise this vault will replace it."
          confirm="Replace backup"
          onClose={() => setConflict(false)}
          onConfirm={async () => {
            try {
              setStatus(await api.gdriveBackup(true));
              toast("Backup replaced");
            } catch (e) {
              toast((e as Error).message, "error");
            }
            setConflict(false);
          }}
        />
      )}
      {disconnecting && (
        <ConfirmDialog
          title="Turn off Google Drive backup?"
          body="easy2fa will stop backing up and lose access to your Drive. The existing encrypted backup stays in your Drive."
          confirm="Disconnect"
          onClose={() => setDisconnecting(false)}
          onConfirm={async () => {
            setStatus(await api.gdriveDisconnect());
            setDisconnecting(false);
          }}
        />
      )}
      {restoring && (
        <PasswordPrompt
          title="Restore from Google Drive"
          body="Accounts from the backup are merged into this vault. Nothing here gets deleted. Enter the master password the backup was made with."
          cta="Restore & merge"
          onClose={() => setRestoring(false)}
          onSubmit={async (pw) => {
            const r = await api.gdriveRestore(pw);
            setRestoring(false);
            setStatus(await api.status());
            toast(r.added ? `${r.added} account${r.added === 1 ? "" : "s"} restored` : "Everything was already up to date");
          }}
        />
      )}
      {importPath && (
        <PasswordPrompt
          title="Import backup"
          body={`Enter the master password for ${importPath.split(/[\\/]/).pop()}.`}
          cta="Import"
          onClose={() => setImportPath(null)}
          onSubmit={async (pw) => {
            const r = await api.importBackup(importPath, pw);
            setImportPath(null);
            toast(r.added ? `${r.added} account${r.added === 1 ? "" : "s"} imported` : "No new accounts in that backup");
          }}
        />
      )}
    </>
  );
}

function GoogleClient({ status, setStatus }: SectionProps) {
  const patch = usePatch(setStatus);
  const [id, setId] = useState(status.settings.googleClientId ?? "");
  const [secret, setSecret] = useState("");
  return (
    <Group>
      <div className="flex flex-col gap-3 p-3.5">
        <p className="text-[11.5px] leading-relaxed text-muted">
          Use your own Google Cloud OAuth client (type <b className="font-medium">Desktop app</b>, Drive API enabled). Builds can also bake one in with{" "}
          <code className="rounded bg-inset px-1 text-[11px]">EASY2FA_GOOGLE_CLIENT_ID</code>.
        </p>
        <Field label="Client ID">
          <Input value={id} onChange={(e) => setId(e.target.value)} placeholder="1234-abc.apps.googleusercontent.com" />
        </Field>
        <Field label="Client secret">
          <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={status.settings.googleClientSecret ? "Saved, type to replace" : "GOCSPX-…"} />
        </Field>
        <div className="flex justify-end">
          <Button
            size="sm"
            onClick={() => patch({ googleClientId: id || null, ...(secret ? { googleClientSecret: secret } : {}) })}
          >
            Save
          </Button>
        </div>
      </div>
    </Group>
  );
}

function PasswordPrompt({
  title,
  body,
  cta,
  placeholder = "Master password",
  onClose,
  onSubmit,
}: {
  title: string;
  body: string;
  cta: string;
  placeholder?: string;
  onClose: () => void;
  onSubmit: (pw: string) => Promise<void>;
}) {
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Modal onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            await onSubmit(pw);
          } catch (err) {
            setError((err as Error).message);
            setBusy(false);
          }
        }}
      >
        <div className="text-[14px] font-medium">{title}</div>
        <p className="-mt-1 text-[12.5px] leading-relaxed text-muted">{body}</p>
        <Input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} placeholder={placeholder} invalid={!!error} />
        <ErrorText>{error}</ErrorText>
        <div className="mt-1 flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!pw}>
            {cta}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------

function ProviderCard({
  name,
  mark,
  status,
  installHint,
  installUrl,
  description,
  onConnect,
  onRefresh,
  onDisconnect,
  busy,
}: {
  name: string;
  mark: ReactNode;
  status: Status["onepassword"];
  installHint: string;
  installUrl: string;
  description: string;
  onConnect: () => void;
  onRefresh?: () => void;
  onDisconnect: () => void;
  busy: boolean;
}) {
  return (
    <div className="mb-3 overflow-hidden rounded-lg border border-line bg-elevated">
      <div className="flex items-start gap-3 p-3.5">
        {mark}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-medium">{name}</span>
            {status.connected && (
              <span className="rounded-full bg-success-soft px-1.5 py-[1px] text-[10.5px] font-medium text-success">
                {status.count} code{status.count === 1 ? "" : "s"}
              </span>
            )}
          </div>
          <div className="mt-0.5 text-[11.5px] leading-snug text-muted">
            {status.installed ? description : <>Install the CLI first: <code className="rounded bg-inset px-1 text-[11px]">{installHint}</code></>}
          </div>
          {status.error && (
            <div className="mt-1.5">
              <ErrorText>{status.error}</ErrorText>
            </div>
          )}
        </div>
        {!status.installed ? (
          <Button size="sm" variant="ghost" icon={<ExternalLink className="size-3.5" />} onClick={() => api.openUrl(installUrl)}>
            Get CLI
          </Button>
        ) : status.connected ? (
          <div className="flex gap-1.5">
            {onRefresh && <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} loading={busy || status.loading} onClick={onRefresh} />}
            <Button size="sm" onClick={onDisconnect}>
              Disconnect
            </Button>
          </div>
        ) : (
          <Button size="sm" variant="primary" loading={busy || status.loading} onClick={onConnect}>
            Connect
          </Button>
        )}
      </div>
    </div>
  );
}

function Integrations({ status, setStatus }: SectionProps) {
  const toast = useToast();
  const [bwPrompt, setBwPrompt] = useState(false);
  const [busy, setBusy] = useState(false);

  // Refresh while 1Password loads in the background.
  useEffect(() => {
    if (!status.onepassword.loading) return;
    const t = setInterval(async () => setStatus(await api.status()), 800);
    return () => clearInterval(t);
  }, [status.onepassword.loading, setStatus]);

  const mark = (bg: string, text: string) => (
    <div className="grid size-9 shrink-0 place-items-center rounded-lg text-[12px] font-bold text-white" style={{ background: bg }}>
      {text}
    </div>
  );

  return (
    <>
      <H title="Integrations" desc="Already keep 2FA codes in a password manager? Show them in the palette. Read-only, and kept in memory only." />
      <ProviderCard
        name="1Password"
        mark={mark("linear-gradient(160deg,#2b7cf5,#0a5bd6)", "1P")}
        status={status.onepassword}
        installHint="brew install 1password-cli"
        installUrl="https://developer.1password.com/docs/cli/get-started/"
        description="Uses the 1Password CLI with app integration, so you approve with Touch ID or Windows Hello."
        busy={busy}
        onConnect={async () => {
          await api.onepasswordConnect().catch((e) => toast((e as Error).message, "error"));
          setStatus(await api.status());
        }}
        onRefresh={async () => {
          await api.onepasswordConnect();
          setStatus(await api.status());
        }}
        onDisconnect={async () => setStatus(await api.onepasswordDisconnect())}
      />
      <ProviderCard
        name="Bitwarden"
        mark={mark("linear-gradient(160deg,#2a72e5,#175ddc)", "BW")}
        status={status.bitwarden}
        installHint="npm i -g @bitwarden/cli"
        installUrl="https://bitwarden.com/help/cli/"
        description="Unlocks with your Bitwarden master password each time easy2fa starts. Run `bw login` once first."
        busy={busy}
        onConnect={() => setBwPrompt(true)}
        onDisconnect={async () => setStatus(await api.bitwardenDisconnect())}
      />
      <p className="mt-4 text-[11.5px] leading-relaxed text-faint">
        Google Authenticator and Microsoft Authenticator don't offer an API, by design. To bring Google Authenticator accounts over, use <b className="font-medium">Add account → Google Authenticator</b>.
      </p>
      {bwPrompt && (
        <PasswordPrompt
          title="Connect Bitwarden"
          body="Your Bitwarden master password unlocks the CLI once. It isn't stored."
          placeholder="Bitwarden master password"
          cta="Connect"
          onClose={() => setBwPrompt(false)}
          onSubmit={async (pw) => {
            setBusy(true);
            try {
              setStatus(await api.bitwardenConnect(pw));
              setBwPrompt(false);
              toast("Bitwarden connected");
            } finally {
              setBusy(false);
            }
          }}
        />
      )}
    </>
  );
}

function About({ status }: { status: Status }) {
  return (
    <div className="flex flex-col items-center pt-6 text-center">
      <Logo size={52} />
      <div className="mt-4 text-[16px] font-semibold">easy2fa</div>
      <div className="text-[12px] text-muted">Version {status.version}</div>
      <p className="mt-4 max-w-[340px] text-[12.5px] leading-relaxed text-muted">
        Open-source, local-first authenticator. No accounts, no servers, no tracking. Your secrets are encrypted on your device and in every backup.
      </p>
      <div className="mt-5 grid w-full max-w-[340px] grid-cols-2 gap-2 text-left">
        {[
          ["Key derivation", "Argon2id · 64 MiB"],
          ["Encryption", "XChaCha20-Poly1305"],
          ["Codes", "RFC 6238 TOTP"],
          ["Backup scope", "drive.appdata only"],
        ].map(([k, v]) => (
          <div key={k} className="rounded-lg border border-line bg-elevated px-3 py-2">
            <div className="text-[11px] text-faint">{k}</div>
            <div className="text-[12px] font-medium">{v}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
