import { useCallback, useEffect, useRef, useState } from "react";
import { api, isTauri, on, type Item, type Status } from "./lib/api";
import { Shell } from "./components/Shell";
import { ToastProvider, useToast } from "./components/ui";
import { Palette } from "./views/Palette";
import { AddAccount } from "./views/AddAccount";
import { Settings } from "./views/Settings";
import { Onboarding, Unlock } from "./views/Gate";

type View = "palette" | "add" | "settings";

function Main() {
  const toast = useToast();
  const [status, setStatus] = useState<Status | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [view, setView] = useState<View>(() => (new URLSearchParams(location.search).get("view") as View) || "palette");
  const [focusKey, setFocusKey] = useState(0);
  const refreshTimer = useRef<number>();

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await api.status());
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }, [toast]);

  const refreshItems = useCallback(async () => {
    try {
      setItems(await api.listItems());
    } catch {
      setItems([]);
    }
  }, []);

  const unlocked = !!status?.unlocked;

  // Initial load + backend events.
  useEffect(() => {
    refreshStatus();
    const subs = [
      on("window-shown", () => {
        setView("palette");
        setFocusKey((k) => k + 1);
        refreshStatus();
      }),
      on("navigate", (v) => setView(v === "add" || v === "settings" ? v : "palette")),
      on("vault-changed", () => refreshItems()),
      on("status-changed", () => refreshStatus()),
      on("locked", () => {
        setItems([]);
        refreshStatus();
      }),
    ];
    return () => subs.forEach((p) => p.then((off) => off()));
  }, [refreshStatus, refreshItems]);

  useEffect(() => {
    if (unlocked) refreshItems();
  }, [unlocked, view, focusKey, refreshItems]);

  // Fetch fresh codes the moment the earliest one expires.
  useEffect(() => {
    window.clearTimeout(refreshTimer.current);
    if (!unlocked || !items.length) return;
    const next = Math.min(...items.map((i) => i.expiresAt));
    refreshTimer.current = window.setTimeout(refreshItems, Math.max(50, next - Date.now() + 30));
    return () => window.clearTimeout(refreshTimer.current);
  }, [items, unlocked, refreshItems]);

  // The palette and lock screen dismiss on blur; forms and settings stay put
  // (native file pickers and the Google sign-in browser steal focus).
  const dismissible = !!status && status.hasVault && (!status.unlocked || view === "palette");
  useEffect(() => {
    api.setHideOnBlur(dismissible).catch(() => {});
  }, [dismissible]);

  if (!status) return <Shell>{null}</Shell>;

  let content;
  if (!status.hasVault) {
    content = <Onboarding status={status} onReady={setStatus} />;
  } else if (!status.unlocked) {
    content = <Unlock focusKey={focusKey} onUnlocked={setStatus} />;
  } else if (view === "add") {
    content = <AddAccount onDone={() => setView("palette")} />;
  } else if (view === "settings") {
    content = <Settings status={status} setStatus={setStatus} onBack={() => setView("palette")} />;
  } else {
    content = (
      <Palette
        status={status}
        items={items}
        focusKey={focusKey}
        onNavigate={setView}
        onChanged={() => {
          refreshItems();
          refreshStatus();
        }}
      />
    );
  }
  return <Shell>{content}</Shell>;
}

export default function App() {
  const frame = (
    <ToastProvider>
      <Main />
    </ToastProvider>
  );
  if (isTauri) return <div className="relative h-full">{frame}</div>;
  // Browser preview: show the palette as it floats over a desktop.
  return (
    <div className="flex h-full items-start justify-center pt-[12vh]">
      <div className="relative h-[480px] w-[720px]">{frame}</div>
    </div>
  );
}
