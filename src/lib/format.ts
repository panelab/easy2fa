export const isMac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent);
export const mod = isMac ? "⌘" : "Ctrl";
/** "⌘N" on macOS, "Ctrl+N" elsewhere. */
export const combo = (key: string) => (isMac ? `⌘${key}` : `Ctrl+${key}`);

export function formatCode(code: string) {
  if (code.length === 6) return `${code.slice(0, 3)} ${code.slice(3)}`;
  if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`;
  if (code.length === 7) return `${code.slice(0, 3)} ${code.slice(3)}`;
  return code;
}

const keyGlyphs: Record<string, string> = isMac
  ? { CommandOrControl: "⌘", Command: "⌘", Control: "⌃", Ctrl: "⌃", Alt: "⌥", Option: "⌥", Shift: "⇧", Super: "⌘", Space: "Space", Enter: "↵" }
  : { CommandOrControl: "Ctrl", Command: "Win", Control: "Ctrl", Ctrl: "Ctrl", Alt: "Alt", Option: "Alt", Shift: "Shift", Super: "Win", Space: "Space", Enter: "Enter" };

export function shortcutKeys(accelerator: string): string[] {
  return accelerator.split("+").map((k) => keyGlyphs[k] ?? k.toUpperCase());
}

/** Converts a keydown into a Tauri accelerator string, or null if incomplete. */
export function acceleratorFromEvent(e: KeyboardEvent | React.KeyboardEvent): string | null {
  const parts: string[] = [];
  if (e.metaKey || (!isMac && e.ctrlKey)) parts.push("CommandOrControl");
  if (isMac && e.ctrlKey) parts.push("Control");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  const code = e.code;
  let key: string | null = null;
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
  else if (/^F([1-9]|1[0-2])$/.test(code)) key = code;
  else if (code === "Space") key = "Space";
  else if (["Semicolon", "Quote", "Comma", "Period", "Slash", "Backslash", "BracketLeft", "BracketRight", "Backquote", "Minus", "Equal"].includes(code)) key = code;
  if (!key || parts.length === 0) return null;
  return [...parts, key].join("+");
}

export function timeAgo(ms: number | null | undefined) {
  if (!ms) return "never";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr${h > 1 ? "s" : ""} ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} day${d > 1 ? "s" : ""} ago`;
  return new Date(ms).toLocaleDateString();
}

/** Lightweight fuzzy score for the palette (0 = no match). */
export function fuzzyScore(haystack: string, needle: string): number {
  const h = haystack.toLowerCase();
  const terms = needle.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return 1;
  let total = 0;
  for (const t of terms) {
    const idx = h.indexOf(t);
    if (idx === 0) total += 1;
    else if (idx > 0) total += /[\s@.·:_-]/.test(h[idx - 1]) ? 0.85 : 0.6;
    else {
      // subsequence
      let i = 0;
      for (const c of h) if (c === t[i]) i++;
      if (i < t.length) return 0;
      total += 0.25;
    }
  }
  return total / terms.length;
}

const palette = ["#5e6ad2", "#2f9e6a", "#d9730d", "#d0457e", "#0b8ec9", "#8b5cf6", "#c2410c", "#0f9488", "#b45309", "#4f46e5"];
const brand: Record<string, string> = {
  github: "#24292f", google: "#4285f4", gmail: "#ea4335", microsoft: "#00a4ef", stripe: "#635bff", aws: "#ff9900",
  amazon: "#ff9900", linear: "#5e6ad2", cloudflare: "#f38020", vercel: "#000000", figma: "#a259ff", discord: "#5865f2",
  notion: "#191919", slack: "#4a154b", dropbox: "#0061ff", apple: "#1d1d1f", facebook: "#1877f2", twitter: "#1d9bf0",
  x: "#111111", instagram: "#e1306c", gitlab: "#fc6d26", digitalocean: "#0080ff", heroku: "#430098", npm: "#cb3837",
  coinbase: "#0052ff", binance: "#f0b90b", reddit: "#ff4500", paypal: "#003087", openai: "#10a37f", atlassian: "#0052cc",
};

export function avatarColor(name: string) {
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (brand[key]) return brand[key];
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return palette[h % palette.length];
}
