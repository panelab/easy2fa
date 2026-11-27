import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight, CloudDownload, FileLock2, Lock, Plus, ShieldCheck, TriangleAlert } from "lucide-react";
import { api, dialogs, type Status } from "../lib/api";
import { isMac, shortcutKeys } from "../lib/format";
import { Logo, ViewHeader } from "../components/Shell";
import { Button, cx, ErrorText, Field, Input, Kbd, Switch } from "../components/ui";

// ---------------------------------------------------------------------------
// Unlock
// ---------------------------------------------------------------------------

export function Unlock({ onUnlocked, focusKey }: { onUnlocked: (s: Status) => void; focusKey: number }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [shake, setShake] = useState(0);
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    requestAnimationFrame(() => ref.current?.focus());
  }, [focusKey]);

  return (
    <div
      data-tauri-drag-region
      className="flex flex-1 flex-col items-center justify-center px-10"
      onKeyDown={(e) => e.key === "Escape" && api.hideWindow()}
    >
      <div className="mb-5 grid size-12 place-items-center rounded-2xl border border-line bg-subtle shadow-sm">
        <Lock className="size-5 text-muted" />
      </div>
      <div className="text-[16px] font-semibold tracking-[-0.01em]">easy2fa is locked</div>
      <div className="mt-1 text-[12.5px] text-muted">Enter your master password to see your codes.</div>
      <form
        key={shake}
        className={cx("mt-6 flex w-[300px] flex-col gap-2", shake > 0 && "animate-shake")}
        onSubmit={async (e) => {
          e.preventDefault();
          if (!password) return;
          setBusy(true);
          setError("");
          try {
            const s = await api.unlock(password);
            setPassword("");
            onUnlocked(s);
          } catch (err) {
            setError((err as Error).message);
            setShake((n) => n + 1);
            setBusy(false);
            requestAnimationFrame(() => ref.current?.select());
          }
        }}
      >
        <Input ref={ref} type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Master password" invalid={!!error} className="h-9" />
        <Button type="submit" variant="primary" loading={busy} className="h-9">
          Unlock
        </Button>
        <div className="h-5">
          <ErrorText>{error}</ErrorText>
        </div>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Onboarding
// ---------------------------------------------------------------------------

type Step = "welcome" | "create" | "drive" | "file";

export function Onboarding({ status, onReady }: { status: Status; onReady: (s: Status) => void }) {
  const [step, setStep] = useState<Step>("welcome");
  const back = () => setStep("welcome");

  if (step === "create") return <CreateVault onBack={back} onReady={onReady} />;
  if (step === "drive") return <RestoreDrive status={status} onBack={back} onReady={onReady} />;
  if (step === "file") return <RestoreFile onBack={back} onReady={onReady} />;

  const keys = shortcutKeys(status.settings.shortcut);
  return (
    <div data-tauri-drag-region className="flex flex-1 flex-col items-center justify-center px-12">
      <Logo size={44} />
      <h1 className="mt-5 text-[19px] font-semibold tracking-[-0.015em]">Welcome to easy2fa</h1>
      <p className="mt-1.5 flex items-center gap-1.5 text-[13px] text-muted">
        Your 2FA codes, one shortcut away
        <span className="flex gap-0.5">
          {keys.map((k) => (
            <Kbd key={k}>{k}</Kbd>
          ))}
        </span>
      </p>
      <div className="mt-7 w-full max-w-[420px] overflow-hidden rounded-xl border border-line bg-subtle">
        <Option icon={<Plus className="size-4" />} title="Create a new vault" body="Start fresh. Takes 10 seconds." onClick={() => setStep("create")} accent />
        <Option icon={<CloudDownload className="size-4" />} title="Restore from Google Drive" body="Get your accounts back, like a WhatsApp chat backup." onClick={() => setStep("drive")} />
        <Option icon={<FileLock2 className="size-4" />} title="Import a backup file" body="An encrypted file exported from easy2fa." onClick={() => setStep("file")} />
      </div>
      <p className="mt-6 flex items-center gap-1.5 text-[11.5px] text-faint">
        <ShieldCheck className="size-3.5" /> Open source. No account. Your secrets are encrypted on this device.
      </p>
    </div>
  );
}

function Option({ icon, title, body, onClick, accent }: { icon: ReactNode; title: string; body: string; onClick: () => void; accent?: boolean }) {
  return (
    <button
      onClick={onClick}
      autoFocus={accent}
      className="group flex w-full items-center gap-3 border-b border-line px-3.5 py-3 text-left outline-none last:border-b-0 hover:bg-hover focus-visible:bg-selected"
    >
      <div className={cx("grid size-8 shrink-0 place-items-center rounded-lg", accent ? "bg-accent text-white" : "border border-line bg-elevated text-muted")}>{icon}</div>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium">{title}</div>
        <div className="truncate text-[12px] text-muted">{body}</div>
      </div>
      <ChevronRight className="size-4 text-faint transition-transform group-hover:translate-x-0.5" />
    </button>
  );
}

function strength(pw: string) {
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (pw.length >= 16) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) score++;
  const level = Math.min(4, score);
  return { level, label: ["Too short", "Weak", "Okay", "Good", "Strong"][pw.length < 8 ? 0 : Math.max(1, level)] };
}

function GateLayout({ title, onBack, children }: { title: string; onBack: () => void; children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={(e) => e.key === "Escape" && onBack()}>
      <ViewHeader title={title} onBack={onBack} />
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-10 py-6">
        <div className="w-full max-w-[360px]">{children}</div>
      </div>
    </div>
  );
}

function CreateVault({ onBack, onReady }: { onBack: () => void; onReady: (s: Status) => void }) {
  const [pw, setPw] = useState("");
  const [confirm, setConfirm] = useState("");
  const [keychain, setKeychain] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const s = strength(pw);
  const mismatch = confirm.length > 0 && confirm !== pw;

  return (
    <GateLayout title="Create your vault" onBack={onBack}>
      <form
        className="flex flex-col gap-3.5"
        onSubmit={async (e) => {
          e.preventDefault();
          if (pw !== confirm) return setError("Passwords don't match");
          setBusy(true);
          setError("");
          try {
            let status = await api.createVault(pw);
            if (status.settings.keychainUnlock !== keychain) {
              status = await api.updateSettings({ keychainUnlock: keychain }).catch(() => status);
            }
            onReady(status);
          } catch (err) {
            setError((err as Error).message);
            setBusy(false);
          }
        }}
      >
        <Field label="Master password">
          <Input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} placeholder="At least 8 characters" />
        </Field>
        <div className="-mt-1.5 flex items-center gap-2">
          <div className="flex flex-1 gap-1">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="h-1 flex-1 rounded-full transition-colors"
                style={{ background: pw && s.level >= i ? ["", "var(--danger)", "var(--warning)", "var(--success)", "var(--success)"][s.level] : "var(--border-strong)" }}
              />
            ))}
          </div>
          <span className="w-14 text-right text-[11px] text-faint">{pw ? s.label : ""}</span>
        </div>
        <Field label="Confirm password">
          <Input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} invalid={mismatch} />
        </Field>
        <div className="flex items-center justify-between gap-4 rounded-lg border border-line bg-subtle px-3 py-2.5">
          <div>
            <div className="text-[12.5px] font-medium">Unlock automatically on this computer</div>
            <div className="text-[11.5px] text-muted">Keeps the key in your {isMac ? "macOS Keychain" : "system keychain"}</div>
          </div>
          <Switch checked={keychain} onChange={setKeychain} />
        </div>
        <div className="flex gap-2 rounded-lg bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] px-3 py-2.5 text-[11.5px] leading-relaxed text-[color-mix(in_srgb,var(--warning)_80%,var(--fg))]">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span>We can't reset this password. It encrypts your vault and your backups, so write it down somewhere safe.</span>
        </div>
        <ErrorText>{error}</ErrorText>
        <Button type="submit" variant="primary" loading={busy} disabled={pw.length < 8 || pw !== confirm} className="h-9">
          Create vault
        </Button>
      </form>
    </GateLayout>
  );
}

function PasswordForm({ cta, hint, onSubmit }: { cta: string; hint: string; onSubmit: (pw: string) => Promise<void> }) {
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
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
      <Field label="Master password" hint={hint}>
        <Input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} invalid={!!error} />
      </Field>
      <ErrorText>{error}</ErrorText>
      <Button type="submit" variant="primary" loading={busy} disabled={!pw} className="h-9">
        {cta}
      </Button>
    </form>
  );
}

function RestoreDrive({ status, onBack, onReady }: { status: Status; onBack: () => void; onReady: (s: Status) => void }) {
  const [connected, setConnected] = useState(status.gdrive.connected);
  const [email, setEmail] = useState(status.gdrive.email);
  const [phase, setPhase] = useState<"idle" | "connecting" | "looking" | "found" | "none">("idle");
  const [modified, setModified] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function inspect() {
    setPhase("looking");
    try {
      const r = await api.gdriveInspect();
      setModified(r.modifiedTime);
      setPhase(r.exists ? "found" : "none");
    } catch (e) {
      setError((e as Error).message);
      setPhase("idle");
    }
  }

  useEffect(() => {
    if (connected) inspect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);

  return (
    <GateLayout title="Restore from Google Drive" onBack={onBack}>
      <div className="flex flex-col items-center text-center">
        <div className="mb-4 grid size-12 place-items-center rounded-2xl border border-line bg-subtle">
          <CloudDownload className="size-5 text-muted" />
        </div>
        {!connected ? (
          <>
            <div className="text-[14px] font-medium">Sign in to the Google account you backed up to</div>
            <p className="mt-1 text-[12.5px] text-muted">easy2fa can only see its own hidden backup file, not the rest of your Drive.</p>
            <Button
              variant="primary"
              className="mt-5 h-9 w-full"
              loading={phase === "connecting"}
              disabled={!status.gdrive.configured}
              onClick={async () => {
                setPhase("connecting");
                setError("");
                try {
                  const s = await api.gdriveConnect();
                  setEmail(s.gdrive.email);
                  setConnected(true);
                } catch (e) {
                  setError((e as Error).message);
                  setPhase("idle");
                }
              }}
            >
              {phase === "connecting" ? "Waiting for your browser…" : "Continue with Google"}
            </Button>
            {!status.gdrive.configured && (
              <p className="mt-2 text-[11.5px] text-faint">This build has no Google client ID yet. See the README to add one.</p>
            )}
          </>
        ) : phase === "looking" ? (
          <div className="text-[13px] text-muted">Looking for a backup in {email ?? "your Drive"}…</div>
        ) : phase === "none" ? (
          <>
            <div className="text-[14px] font-medium">No backup found</div>
            <p className="mt-1 text-[12.5px] text-muted">{email} has no easy2fa backup. Create a new vault instead, and it will be backed up here.</p>
          </>
        ) : phase === "found" ? (
          <div className="w-full">
            <div className="text-[14px] font-medium">Backup found</div>
            <p className="mt-1 mb-5 text-[12.5px] text-muted">
              {email} · last backed up {modified ? new Date(modified).toLocaleString() : "recently"}
            </p>
            <div className="text-left">
              <PasswordForm
                cta="Restore"
                hint="The master password you used when this backup was made."
                onSubmit={async (pw) => {
                  await api.gdriveRestore(pw);
                  onReady(await api.status());
                }}
              />
            </div>
          </div>
        ) : null}
        <div className="mt-3 w-full text-left">
          <ErrorText>{error}</ErrorText>
        </div>
      </div>
    </GateLayout>
  );
}

function RestoreFile({ onBack, onReady }: { onBack: () => void; onReady: (s: Status) => void }) {
  const [path, setPath] = useState<string | null>(null);
  return (
    <GateLayout title="Import a backup file" onBack={onBack}>
      <div className="flex flex-col gap-4">
        <button
          onClick={async () => setPath((await dialogs.pickBackupFile()) ?? path)}
          className="flex items-center gap-3 rounded-xl border border-dashed border-line-strong bg-subtle px-4 py-4 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
        >
          <FileLock2 className="size-5 shrink-0 text-muted" />
          <div className="min-w-0">
            <div className="text-[13px] font-medium">{path ? path.split(/[\\/]/).pop() : "Choose backup file…"}</div>
            <div className="truncate text-[11.5px] text-muted">{path ?? "easy2fa-backup-….json"}</div>
          </div>
        </button>
        {path && (
          <PasswordForm
            cta="Import"
            hint="The master password used when this file was exported."
            onSubmit={async (pw) => {
              await api.importBackup(path, pw);
              onReady(await api.status());
            }}
          />
        )}
      </div>
    </GateLayout>
  );
}
