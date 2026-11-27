import { createContext, forwardRef, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { AlertCircle, Check, ChevronDown, Loader2 } from "lucide-react";
import { avatarColor } from "../lib/format";

export function cx(...c: Array<string | false | null | undefined>) {
  return c.filter(Boolean).join(" ");
}

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
  loading?: boolean;
  icon?: ReactNode;
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", loading, icon, className, children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={cx(
        "inline-flex items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors outline-none",
        "focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50 disabled:pointer-events-none",
        size === "sm" ? "h-7 px-2.5 text-[12px]" : "h-8 px-3 text-[13px]",
        variant === "primary" && "bg-accent text-white hover:bg-accent-hover shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]",
        variant === "secondary" && "bg-elevated text-fg border border-line-strong hover:bg-hover shadow-[0_1px_2px_rgba(0,0,0,0.04)]",
        variant === "ghost" && "text-muted hover:text-fg hover:bg-hover",
        variant === "danger" && "bg-danger-soft text-danger hover:bg-danger hover:text-white",
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="size-3.5 animate-spin-slow" /> : icon}
      {children}
    </button>
  );
});

export const Input = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }>(
  function Input({ className, invalid, ...rest }, ref) {
    return (
      <input
        ref={ref}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        className={cx(
          "h-8 w-full rounded-md border bg-inset px-2.5 text-[13px] text-fg placeholder:text-faint outline-none transition-[border,box-shadow]",
          invalid ? "border-danger" : "border-line-strong focus:border-accent",
          "focus:ring-[3px] focus:ring-[var(--ring)]/40",
          className,
        )}
        {...rest}
      />
    );
  },
);

export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={cx("flex flex-col gap-1.5", className)}>
      <span className="text-[12px] font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="text-[11.5px] text-faint">{hint}</span>}
    </label>
  );
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cx(
        "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[4px] border border-line-strong bg-subtle px-1",
        "font-sans text-[10.5px] font-medium text-muted",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

export function Switch({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        "relative h-[18px] w-[30px] shrink-0 rounded-full transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50",
        checked ? "bg-accent" : "bg-line-strong",
      )}
    >
      <span
        className={cx(
          "absolute top-[2px] left-[2px] size-[14px] rounded-full bg-white shadow-sm transition-transform",
          checked && "translate-x-[12px]",
        )}
      />
    </button>
  );
}

export function Select<T extends string | number>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (v: T) => void;
}) {
  return (
    <div className="relative inline-flex">
      <select
        value={String(value)}
        onChange={(e) => {
          const opt = options.find((o) => String(o.value) === e.target.value);
          if (opt) onChange(opt.value);
        }}
        className="h-7 appearance-none rounded-md border border-line-strong bg-elevated pr-7 pl-2 text-[12.5px] text-fg outline-none hover:bg-hover focus:ring-2 focus:ring-[var(--ring)]"
      >
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2 text-faint" />
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange }: { value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex rounded-lg border border-line bg-inset p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={cx(
            "h-7 rounded-md px-3 text-[12.5px] font-medium transition-colors outline-none",
            value === o.value ? "bg-elevated text-fg shadow-[0_0_0_1px_var(--border-strong),0_1px_2px_rgba(0,0,0,0.06)]" : "text-muted hover:text-fg",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Avatar({ name, size = 28, className }: { name: string; size?: number; className?: string }) {
  const color = avatarColor(name || "?");
  const letter = (name.trim()[0] ?? "?").toUpperCase();
  return (
    <div
      className={cx("grid shrink-0 place-items-center rounded-[7px] font-semibold text-white", className)}
      style={{
        width: size,
        height: size,
        fontSize: size * 0.44,
        background: `linear-gradient(160deg, color-mix(in srgb, ${color} 82%, white) 0%, ${color} 55%, color-mix(in srgb, ${color} 85%, black) 100%)`,
        boxShadow: "inset 0 0 0 1px rgba(255,255,255,0.12), 0 1px 2px rgba(0,0,0,0.18)",
      }}
    >
      {letter}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx("size-4 animate-spin-slow text-muted", className)} />;
}

export function ErrorText({ children }: { children?: ReactNode }) {
  if (!children) return null;
  return (
    <div className="flex items-start gap-1.5 text-[12px] text-danger animate-fade">
      <AlertCircle className="mt-[1px] size-3.5 shrink-0" />
      <span>{children}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

type Toast = { id: number; message: string; tone: "success" | "error" | "info" };
const ToastContext = createContext<(message: string, tone?: Toast["tone"]) => void>(() => {});

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(0);
  const push = useCallback((message: string, tone: Toast["tone"] = "success") => {
    const id = ++nextId.current;
    setToasts((t) => [...t.slice(-2), { id, message, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === "error" ? 4500 : 2200);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="pointer-events-none absolute inset-x-0 bottom-12 z-50 flex flex-col items-center gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="animate-pop flex max-w-[80%] items-center gap-2 rounded-lg border border-line-strong bg-elevated px-3 py-2 text-[12.5px] shadow-[var(--shadow)]"
          >
            {t.tone === "success" && <Check className="size-3.5 text-success" />}
            {t.tone === "error" && <AlertCircle className="size-3.5 text-danger" />}
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
