import { useEffect, useMemo, useRef, useState } from "react";
import { Command } from "cmdk";
import {
  Clipboard,
  ClipboardCopy,
  Cloud,
  CloudAlert,
  Link2,
  Lock,
  Pencil,
  Plus,
  ScanLine,
  Search,
  Settings as SettingsIcon,
  ShieldCheck,
  Star,
  Trash2,
} from "lucide-react";
import { api, isTauri, type Item, type Status } from "../lib/api";
import { combo, formatCode, fuzzyScore, mod, timeAgo } from "../lib/format";
import { CountdownRing, Footer, Hint, useNow } from "../components/Shell";
import { Avatar, Button, cx, Field, Input, Kbd, useToast } from "../components/ui";

type View = "add" | "settings";

const sourceLabel: Record<Item["source"], string> = { local: "", "1password": "1Password", bitwarden: "Bitwarden" };

export function Palette({
  status,
  items,
  onNavigate,
  onChanged,
  focusKey,
}: {
  status: Status;
  items: Item[];
  onNavigate: (v: View) => void;
  onChanged: () => void;
  focusKey: number;
}) {
  const toast = useToast();
  const now = useNow();
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState("");
  const [actionsOpen, setActionsOpen] = useState(false);
  const [editing, setEditing] = useState<Item | null>(null);
  const [deleting, setDeleting] = useState<Item | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Reset to a clean palette each time the window is summoned.
  useEffect(() => {
    setSearch("");
    setActionsOpen(false);
    setEditing(null);
    setDeleting(null);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [focusKey]);

  const groups = useMemo(() => {
    if (search.trim()) {
      const results = items
        .map((it) => ({ it, score: fuzzyScore(`${it.issuer} ${it.label} ${sourceLabel[it.source]}`, search) }))
        .filter((r) => r.score > 0)
        .sort((a, b) => b.score - a.score || Number(b.it.favorite) - Number(a.it.favorite))
        .map((r) => r.it);
      return [{ heading: "Results", items: results }];
    }
    const favorites = items.filter((i) => i.favorite);
    const recent = items.filter((i) => !i.favorite && i.lastUsedAt > 0).slice(0, 4);
    const used = new Set([...favorites, ...recent].map((i) => i.id));
    const rest = items.filter((i) => !used.has(i.id)).sort((a, b) => a.issuer.localeCompare(b.issuer));
    return [
      { heading: "Favorites", items: favorites },
      { heading: "Recent", items: recent },
      { heading: favorites.length || recent.length ? "All accounts" : "Accounts", items: rest },
    ].filter((g) => g.items.length);
  }, [items, search]);

  const visible = groups.flatMap((g) => g.items);
  const current = visible.find((i) => i.id === selected) ?? visible[0];

  async function copy(item: Item | undefined, next = false) {
    if (!item) return;
    try {
      setCopiedId(item.id);
      await api.copyCode(item.id, next);
      if (!isTauri) toast(next ? "Next code copied" : `Copied ${item.issuer || item.label} code`);
      setTimeout(() => setCopiedId(null), 900);
      onChanged();
    } catch (e) {
      setCopiedId(null);
      toast((e as Error).message, "error");
    }
  }

  async function run(action: string) {
    setActionsOpen(false);
    requestAnimationFrame(() => inputRef.current?.focus());
    if (!current && !["add", "settings", "lock"].includes(action)) return;
    try {
      switch (action) {
        case "copy":
          return copy(current);
        case "copy-next":
          return copy(current, true);
        case "favorite":
          await api.toggleFavorite(current!.id);
          onChanged();
          return toast(current!.favorite ? "Removed from favorites" : "Added to favorites");
        case "edit":
          return setEditing(current!);
        case "uri": {
          const uri = await api.accountUri(current!.id);
          await navigator.clipboard.writeText(uri);
          return toast("Setup link copied. Paste it into another authenticator.");
        }
        case "delete":
          return setDeleting(current!);
        case "add":
          return onNavigate("add");
        case "settings":
          return onNavigate("settings");
        case "lock":
          return api.lock();
      }
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const cmd = e.metaKey || e.ctrlKey;
    if (editing || deleting) return;
    if (cmd && e.key.toLowerCase() === "k") {
      e.preventDefault();
      setActionsOpen((v) => !v);
    } else if (actionsOpen) {
      if (e.key === "Escape") {
        e.preventDefault();
        setActionsOpen(false);
        inputRef.current?.focus();
      }
    } else if (cmd && e.key === "Enter") {
      e.preventDefault();
      copy(current, true);
    } else if (cmd && e.key.toLowerCase() === "n") {
      e.preventDefault();
      onNavigate("add");
    } else if (cmd && e.key === ",") {
      e.preventDefault();
      onNavigate("settings");
    } else if (cmd && e.key.toLowerCase() === "l") {
      e.preventDefault();
      api.lock();
    } else if (cmd && e.key.toLowerCase() === "d") {
      e.preventDefault();
      run("favorite");
    } else if (cmd && e.key.toLowerCase() === "e") {
      e.preventDefault();
      run("edit");
    } else if (cmd && e.key === "Backspace" && current?.source === "local") {
      e.preventDefault();
      run("delete");
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (search) setSearch("");
      else api.hideWindow();
    }
  }

  const isLocal = current?.source === "local";

  return (
    <div className="relative flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <Command
        shouldFilter={false}
        value={current?.id ?? ""}
        onValueChange={setSelected}
        loop
        vimBindings={false}
        className="flex min-h-0 flex-1 flex-col"
        label="2FA codes"
      >
        <div data-tauri-drag-region className="flex h-[54px] shrink-0 items-center gap-2.5 border-b border-line px-4">
          <Search className="size-4 shrink-0 text-faint" />
          <Command.Input
            ref={inputRef}
            value={search}
            onValueChange={setSearch}
            autoFocus
            placeholder="Search 2FA codes…"
            className="h-full flex-1 bg-transparent text-[15px] text-fg outline-none placeholder:text-faint"
          />
          <button
            onClick={() => onNavigate("add")}
            className="flex h-7 items-center gap-1.5 rounded-md border border-line-strong bg-elevated px-2 text-[12px] font-medium text-muted outline-none hover:bg-hover hover:text-fg"
          >
            <Plus className="size-3.5" /> Add
            <Kbd className="ml-0.5">{combo("N")}</Kbd>
          </button>
        </div>

        <Command.List className="scroll-thin min-h-0 flex-1 overflow-y-auto py-1.5">
          {items.length === 0 ? (
            <EmptyVault onAdd={() => onNavigate("add")} />
          ) : visible.length === 0 ? (
            <div className="grid h-full place-items-center pb-6 text-center">
              <div>
                <div className="text-[13px] text-fg">No accounts match “{search}”</div>
                <div className="mt-1 text-[12px] text-muted">Try a different name, or press {combo("N")} to add one.</div>
              </div>
            </div>
          ) : (
            groups.map((g) => (
              <Command.Group
                key={g.heading}
                heading={g.heading}
                className="[&_[cmdk-group-heading]]:px-4 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11.5px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-faint"
              >
                {g.items.map((it) => (
                  <Row key={it.id} item={it} now={now} copied={copiedId === it.id} onSelect={() => copy(it)} />
                ))}
              </Command.Group>
            ))
          )}
        </Command.List>
      </Command>

      <Footer
        left={<SyncState status={status} />}
        right={
          <>
            <Hint label="Copy" keys={["↵"]} onClick={() => copy(current)} />
            <span className="h-3.5 w-px bg-line-strong" />
            <Hint label="Actions" keys={[mod, "K"]} onClick={() => setActionsOpen((v) => !v)} />
          </>
        }
      />

      {actionsOpen && (
        <ActionsMenu
          item={current}
          isLocal={isLocal}
          onRun={run}
          onClose={() => {
            setActionsOpen(false);
            inputRef.current?.focus();
          }}
        />
      )}
      {editing && (
        <EditDialog
          item={editing}
          onClose={() => {
            setEditing(null);
            inputRef.current?.focus();
          }}
          onSaved={() => {
            setEditing(null);
            onChanged();
            toast("Account updated");
            inputRef.current?.focus();
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete ${deleting.issuer || deleting.label}?`}
          body="Make sure 2FA is turned off for this account, or that you have it in another authenticator. Otherwise you could be locked out."
          confirm="Delete account"
          onClose={() => {
            setDeleting(null);
            inputRef.current?.focus();
          }}
          onConfirm={async () => {
            await api.deleteAccount(deleting.id);
            setDeleting(null);
            onChanged();
            toast("Account deleted");
            inputRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}

function Row({ item, now, copied, onSelect }: { item: Item; now: number; copied: boolean; onSelect: () => void }) {
  const remaining = (item.expiresAt - now) / 1000;
  const urgent = remaining <= 5;
  const title = item.issuer || item.label;
  const subtitle = item.issuer ? item.label : "";
  return (
    <Command.Item
      value={item.id}
      onSelect={onSelect}
      className="group mx-1.5 flex h-[46px] items-center gap-3 rounded-lg px-2.5 outline-none transition-colors duration-75"
    >
      <Avatar name={title} />
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="truncate text-[13.5px] font-medium text-fg">{title}</span>
        {subtitle && <span className="truncate text-[12.5px] text-muted">{subtitle}</span>}
      </div>
      {item.source !== "local" && (
        <span className="shrink-0 rounded-[5px] border border-line px-1.5 py-[1px] text-[10.5px] font-medium text-muted">
          {sourceLabel[item.source]}
        </span>
      )}
      {item.favorite && <Star className="size-3 shrink-0 fill-warning text-warning" />}
      <div className="flex w-[118px] shrink-0 items-center justify-end gap-2.5">
        {copied ? (
          <span className="animate-pop flex items-center gap-1 text-[12.5px] font-medium text-success">
            <Clipboard className="size-3.5" /> Copied
          </span>
        ) : (
          <span
            className={cx(
              "tabular text-[15px] font-semibold tracking-[0.04em] transition-colors",
              urgent ? "text-danger" : "text-fg",
            )}
          >
            {formatCode(item.code)}
          </span>
        )}
        <CountdownRing expiresAt={item.expiresAt} period={item.period} now={now} />
      </div>
    </Command.Item>
  );
}

function SyncState({ status }: { status: Status }) {
  const g = status.gdrive;
  if (g.connected && g.lastError) {
    return (
      <span className="flex items-center gap-1.5 truncate text-warning" title={g.lastError}>
        <CloudAlert className="size-3.5 shrink-0" /> Backup needs attention
      </span>
    );
  }
  if (g.connected) {
    return (
      <span className="flex items-center gap-1.5 truncate">
        <Cloud className="size-3.5 shrink-0 text-success" />
        {g.running ? "Backing up…" : `Backed up ${timeAgo(g.lastBackupAt)}`}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1.5 truncate">
      <ShieldCheck className="size-3.5 shrink-0 text-success" /> Encrypted on this device
    </span>
  );
}

function EmptyVault({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center px-10 pb-4 text-center">
      <div className="mb-4 grid size-11 place-items-center rounded-xl border border-line bg-subtle">
        <ScanLine className="size-5 text-muted" />
      </div>
      <div className="text-[14px] font-medium">Add your first account</div>
      <p className="mt-1 max-w-[340px] text-[12.5px] text-muted">
        Scan a 2FA QR code, paste a setup key, or move everything over from Google Authenticator in one go.
      </p>
      <Button variant="primary" className="mt-4" icon={<Plus className="size-3.5" />} onClick={onAdd}>
        Add account
      </Button>
    </div>
  );
}

function ActionsMenu({
  item,
  isLocal,
  onRun,
  onClose,
}: {
  item?: Item;
  isLocal: boolean;
  onRun: (a: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [onClose]);

  const accountActions = item
    ? [
        { id: "copy", label: "Copy code", icon: ClipboardCopy, keys: ["↵"] },
        { id: "copy-next", label: "Copy next code", icon: ClipboardCopy, keys: [mod, "↵"] },
        ...(isLocal
          ? [
              { id: "favorite", label: item.favorite ? "Remove from favorites" : "Add to favorites", icon: Star, keys: [mod, "D"] },
              { id: "edit", label: "Rename…", icon: Pencil, keys: [mod, "E"] },
            ]
          : []),
        { id: "uri", label: "Copy setup link", icon: Link2, keys: [] },
        ...(isLocal ? [{ id: "delete", label: "Delete…", icon: Trash2, keys: [mod, "⌫"], danger: true }] : []),
      ]
    : [];
  const general = [
    { id: "add", label: "Add account", icon: Plus, keys: [mod, "N"] },
    { id: "settings", label: "Settings", icon: SettingsIcon, keys: [mod, ","] },
    { id: "lock", label: "Lock vault", icon: Lock, keys: [mod, "L"] },
  ];

  return (
    <div ref={ref} className="animate-pop absolute right-2.5 bottom-12 z-30 w-[290px] overflow-hidden rounded-xl border border-line-strong bg-elevated shadow-[var(--shadow)]">
      <Command loop vimBindings={false} label="Actions">
        <div className="max-h-[300px] overflow-y-auto p-1">
          <Command.List>
            <Command.Empty className="px-3 py-6 text-center text-[12px] text-muted">No actions</Command.Empty>
            {item && (
              <Command.Group
                heading={item.issuer || item.label}
                className="[&_[cmdk-group-heading]]:truncate [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-1.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-faint"
              >
                {accountActions.map((a) => (
                  <ActionItem key={a.id} {...a} onSelect={() => onRun(a.id)} />
                ))}
              </Command.Group>
            )}
            <Command.Group
              heading="easy2fa"
              className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-1.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-faint"
            >
              {general.map((a) => (
                <ActionItem key={a.id} {...a} onSelect={() => onRun(a.id)} />
              ))}
            </Command.Group>
          </Command.List>
        </div>
        <div className="border-t border-line">
          <Command.Input autoFocus placeholder="Search actions…" className="h-9 w-full bg-transparent px-3 text-[12.5px] outline-none placeholder:text-faint" />
        </div>
      </Command>
    </div>
  );
}

function ActionItem({
  label,
  icon: Icon,
  keys,
  danger,
  onSelect,
}: {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  keys: string[];
  danger?: boolean;
  onSelect: () => void;
}) {
  return (
    <Command.Item
      onSelect={onSelect}
      className={cx("flex h-8 items-center gap-2.5 rounded-md px-2 text-[12.5px] outline-none", danger ? "text-danger" : "text-fg")}
    >
      <Icon className={cx("size-3.5", danger ? "text-danger" : "text-muted")} />
      <span className="flex-1">{label}</span>
      <span className="flex gap-0.5">
        {keys.map((k) => (
          <Kbd key={k}>{k}</Kbd>
        ))}
      </span>
    </Command.Item>
  );
}

export function Modal({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div
      className="animate-fade absolute inset-0 z-40 grid place-items-center bg-black/30 backdrop-blur-[1px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="animate-pop w-[380px] rounded-xl border border-line-strong bg-elevated p-4 shadow-[var(--shadow)]">{children}</div>
    </div>
  );
}

function EditDialog({ item, onClose, onSaved }: { item: Item; onClose: () => void; onSaved: () => void }) {
  const [issuer, setIssuer] = useState(item.issuer);
  const [label, setLabel] = useState(item.label);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Modal onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await api.updateAccount(item.id, issuer, label);
            onSaved();
          } catch (err) {
            setError((err as Error).message);
            setBusy(false);
          }
        }}
      >
        <div className="text-[14px] font-medium">Rename account</div>
        <Field label="Service">
          <Input autoFocus value={issuer} onChange={(e) => setIssuer(e.target.value)} placeholder="GitHub" />
        </Field>
        <Field label="Account">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="you@example.com" />
        </Field>
        {error && <div className="text-[12px] text-danger">{error}</div>}
        <div className="mt-1 flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function ConfirmDialog({
  title,
  body,
  confirm,
  onClose,
  onConfirm,
}: {
  title: string;
  body: string;
  confirm: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal onClose={onClose}>
      <div className="text-[14px] font-medium">{title}</div>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">{body}</p>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose} autoFocus>
          Cancel
        </Button>
        <Button
          variant="danger"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onConfirm();
            } finally {
              setBusy(false);
            }
          }}
        >
          {confirm}
        </Button>
      </div>
    </Modal>
  );
}
