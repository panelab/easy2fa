import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { cx, Kbd } from "./ui";

/** The rounded floating window chrome. Drag anywhere on the header. */
export function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full items-start justify-center">
      <div className="animate-pop relative flex h-full w-full flex-col overflow-hidden rounded-[14px] bg-bg shadow-[var(--shadow)]">
        {children}
      </div>
    </div>
  );
}

export function ViewHeader({ title, onBack, right }: { title: ReactNode; onBack?: () => void; right?: ReactNode }) {
  return (
    <div data-tauri-drag-region className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
      {onBack && (
        <button
          onClick={onBack}
          className="grid size-7 place-items-center rounded-md text-muted outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
          aria-label="Back"
        >
          <ArrowLeft className="size-4" />
        </button>
      )}
      <div data-tauri-drag-region className="flex-1 text-[13.5px] font-medium">
        {title}
      </div>
      {right}
    </div>
  );
}

export function Footer({ left, right }: { left?: ReactNode; right?: ReactNode }) {
  return (
    <div data-tauri-drag-region className="flex h-10 shrink-0 items-center justify-between gap-3 border-t border-line bg-subtle px-3 text-[12px] text-muted">
      <div className="flex min-w-0 items-center gap-2">{left}</div>
      <div className="flex shrink-0 items-center gap-3">{right}</div>
    </div>
  );
}

export function Hint({ keys, label, onClick }: { keys: string[]; label: string; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      tabIndex={-1}
      className={cx("flex items-center gap-1.5 rounded px-1 py-0.5 outline-none", onClick && "hover:bg-hover hover:text-fg")}
    >
      <span>{label}</span>
      <span className="flex gap-0.5">
        {keys.map((k) => (
          <Kbd key={k}>{k}</Kbd>
        ))}
      </span>
    </button>
  );
}

/** Ticking clock for countdowns. */
export function useNow(intervalMs = 250) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function CountdownRing({ expiresAt, period, now, size = 16 }: { expiresAt: number; period: number; now: number; size?: number }) {
  const remaining = Math.max(0, (expiresAt - now) / 1000);
  const fraction = Math.min(1, remaining / period);
  const r = size / 2 - 2;
  const c = 2 * Math.PI * r;
  const urgent = remaining <= 5;
  return (
    <div className="relative grid place-items-center" style={{ width: size, height: size }} title={`${Math.ceil(remaining)}s left`}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--border-strong)" strokeWidth={2} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={urgent ? "var(--danger)" : "var(--accent)"}
          strokeWidth={2}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - fraction)}
          style={{ transition: "stroke-dashoffset 250ms linear, stroke 200ms" }}
        />
      </svg>
    </div>
  );
}

export function Logo({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="64 64 896 896" aria-hidden>
      <defs>
        <linearGradient id="lg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8A93EE" />
          <stop offset="1" stopColor="#3F48B8" />
        </linearGradient>
      </defs>
      <rect x="64" y="64" width="896" height="896" rx="200" fill="url(#lg)" />
      <rect x="200" y="372" width="624" height="280" rx="76" fill="#fff" fillOpacity=".14" stroke="#fff" strokeOpacity=".55" strokeWidth="14" />
      <g fill="#fff">
        {[300, 386, 472, 566, 652, 738].map((x) => (
          <circle key={x} cx={x} cy="512" r="36" />
        ))}
      </g>
    </svg>
  );
}
