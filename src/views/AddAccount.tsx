import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, CircleCheck, ImageUp, KeyRound, Link2, QrCode, Smartphone } from "lucide-react";
import { api, type ImportResult } from "../lib/api";
import { combo, isMac } from "../lib/format";
import { decodeQr, imageFromClipboard } from "../lib/qr";
import { Footer, Hint, ViewHeader } from "../components/Shell";
import { Button, cx, ErrorText, Field, Input, Segmented, Select, Spinner, useToast } from "../components/ui";

type Tab = "qr" | "key" | "google";

export function AddAccount({ onDone, initialTab = "qr" }: { onDone: () => void; initialTab?: Tab }) {
  const [tab, setTab] = useState<Tab>(initialTab);
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !(e.target instanceof HTMLSelectElement)) {
          e.preventDefault();
          onDone();
        }
      }}
    >
      <ViewHeader
        title="Add account"
        onBack={onDone}
        right={
          <Segmented
            value={tab}
            onChange={setTab}
            options={[
              { value: "qr", label: "QR code" },
              { value: "key", label: "Setup key" },
              { value: "google", label: "Google Authenticator" },
            ]}
          />
        }
      />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        {tab === "qr" && <QrTab onDone={onDone} />}
        {tab === "key" && <KeyTab onDone={onDone} />}
        {tab === "google" && <GoogleTab onDone={onDone} />}
      </div>
      <Footer
        left={<span className="text-faint">Secrets are encrypted before they're written to disk.</span>}
        right={<Hint label="Back" keys={["esc"]} onClick={onDone} />}
      />
    </div>
  );
}

function useQrImport(onImported: (r: ImportResult) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const importText = useCallback(
    async (text: string) => {
      setError("");
      setBusy(true);
      try {
        onImported(await api.importUri(text.trim()));
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [onImported],
  );

  const importImage = useCallback(
    async (blob: Blob) => {
      setError("");
      setBusy(true);
      try {
        const text = await decodeQr(blob);
        if (!text) throw new Error("No QR code found in that image. Try a sharper, closer screenshot.");
        onImported(await api.importUri(text));
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [onImported],
  );

  // ⌘V anywhere in the view: an image or an otpauth link.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      const image = imageFromClipboard(e);
      if (image) {
        e.preventDefault();
        importImage(image);
        return;
      }
      if (target?.tagName === "INPUT" || target?.tagName === "TEXTAREA") return;
      const text = e.clipboardData?.getData("text") ?? "";
      if (/^otpauth(-migration)?:\/\//i.test(text.trim())) {
        e.preventDefault();
        importText(text);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [importImage, importText]);

  return { busy, error, importText, importImage };
}

function DropZone({ busy, onFile, compact }: { busy: boolean; onFile: (f: Blob) => void; compact?: boolean }) {
  const [over, setOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const shot = isMac ? "⌃⇧⌘4" : "Win+Shift+S";
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const f = e.dataTransfer.files[0];
        if (f) onFile(f);
      }}
      onClick={() => fileRef.current?.click()}
      className={cx(
        "flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed text-center transition-colors",
        compact ? "h-[150px]" : "h-[200px]",
        over ? "border-accent bg-accent-soft" : "border-line-strong bg-subtle hover:bg-hover",
      )}
    >
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f);
          e.target.value = "";
        }}
      />
      {busy ? (
        <Spinner className="size-5" />
      ) : (
        <>
          <div className="mb-3 grid size-10 place-items-center rounded-xl border border-line bg-elevated shadow-sm">
            <ImageUp className="size-[18px] text-muted" />
          </div>
          <div className="text-[13px] font-medium">
            Paste a screenshot of the QR code <span className="text-muted">({combo("V")})</span>
          </div>
          <div className="mt-1 text-[12px] text-muted">
            Take one with <span className="font-medium text-fg">{shot}</span>, or drop an image / click to choose a file
          </div>
        </>
      )}
    </div>
  );
}

function Success({ result, onDone, onMore, moreLabel = "Add another" }: { result: ImportResult; onDone: () => void; onMore: () => void; moreLabel?: string }) {
  const multiBatch = result.batchSize > 1 && result.batchIndex + 1 < result.batchSize;
  const parts = [`${result.added} account${result.added === 1 ? "" : "s"} added`];
  if (result.duplicates) parts.push(`${result.duplicates} already in your vault`);
  if (result.skipped) parts.push(`${result.skipped} unsupported (counter-based) skipped`);
  return (
    <div className="animate-pop flex flex-col items-center px-8 py-10 text-center">
      <div className="mb-3 grid size-11 place-items-center rounded-full bg-success-soft">
        <CircleCheck className="size-5 text-success" />
      </div>
      <div className="text-[14px] font-medium">{parts[0]}</div>
      {parts.length > 1 && <div className="mt-1 text-[12.5px] text-muted">{parts.slice(1).join(" · ")}</div>}
      {multiBatch && (
        <div className="mt-3 rounded-lg border border-line bg-subtle px-3 py-2 text-[12.5px] text-muted">
          This was QR code {result.batchIndex + 1} of {result.batchSize}. Tap <span className="font-medium text-fg">Next</span> in Google Authenticator and import the next one.
        </div>
      )}
      <div className="mt-5 flex gap-2">
        <Button onClick={onMore}>{multiBatch ? "Import next QR code" : moreLabel}</Button>
        <Button variant="primary" onClick={onDone} autoFocus>
          Done
        </Button>
      </div>
    </div>
  );
}

function QrTab({ onDone }: { onDone: () => void }) {
  const [result, setResult] = useState<ImportResult | null>(null);
  const [link, setLink] = useState("");
  const { busy, error, importText, importImage } = useQrImport(setResult);

  if (result) return <Success result={result} onDone={onDone} onMore={() => setResult(null)} />;

  return (
    <div className="flex flex-col gap-4 p-5">
      <DropZone busy={busy} onFile={importImage} />
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (link.trim()) importText(link);
        }}
      >
        <div className="relative flex-1">
          <Link2 className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
          <Input value={link} onChange={(e) => setLink(e.target.value)} placeholder="…or paste an otpauth:// link" className="pl-8" />
        </div>
        <Button type="submit" disabled={!link.trim()} loading={busy && !!link}>
          Import
        </Button>
      </form>
      <ErrorText>{error}</ErrorText>
      <p className="text-[12px] leading-relaxed text-faint">
        When a site shows “Set up authenticator app”, screenshot its QR code and paste it here. You can scan the same QR code with your phone too, so both devices show the same codes.
      </p>
    </div>
  );
}

function KeyTab({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const [issuer, setIssuer] = useState("");
  const [label, setLabel] = useState("");
  const [secret, setSecret] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [algorithm, setAlgorithm] = useState("SHA1");
  const [digits, setDigits] = useState(6);
  const [period, setPeriod] = useState(30);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  return (
    <form
      className="flex flex-col gap-3.5 p-5"
      onSubmit={async (e) => {
        e.preventDefault();
        setError("");
        setBusy(true);
        try {
          await api.addAccount({ issuer, label, secret, algorithm, digits, period });
          toast(`${issuer || label} added`);
          onDone();
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Service">
          <Input autoFocus value={issuer} onChange={(e) => setIssuer(e.target.value)} placeholder="GitHub" />
        </Field>
        <Field label="Account">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="you@example.com" />
        </Field>
      </div>
      <Field label="Setup key" hint="The code shown under “Can't scan the QR code?” when you turn on 2FA.">
        <div className="relative">
          <KeyRound className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
          <Input value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="JBSW Y3DP EHPK 3PXP" className="pl-8 font-mono tracking-wide" />
        </div>
      </Field>

      <button type="button" onClick={() => setAdvanced((v) => !v)} className="flex w-fit items-center gap-1 text-[12px] text-muted outline-none hover:text-fg">
        <ChevronDown className={cx("size-3.5 transition-transform", !advanced && "-rotate-90")} /> Advanced
      </button>
      {advanced && (
        <div className="animate-fade flex gap-4">
          <Field label="Algorithm">
            <Select value={algorithm} onChange={setAlgorithm} options={["SHA1", "SHA256", "SHA512"].map((v) => ({ value: v, label: v }))} />
          </Field>
          <Field label="Digits">
            <Select value={digits} onChange={setDigits} options={[6, 7, 8].map((v) => ({ value: v, label: String(v) }))} />
          </Field>
          <Field label="Period">
            <Select value={period} onChange={setPeriod} options={[30, 60].map((v) => ({ value: v, label: `${v} seconds` }))} />
          </Field>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" loading={busy} disabled={!secret.trim() || !(issuer.trim() || label.trim())}>
          Add account
        </Button>
      </div>
    </form>
  );
}

function GoogleTab({ onDone }: { onDone: () => void }) {
  const [result, setResult] = useState<ImportResult | null>(null);
  const { busy, error, importImage } = useQrImport(setResult);

  if (result) return <Success result={result} onDone={onDone} onMore={() => setResult(null)} moreLabel="Import more" />;

  const steps = [
    <>Open <b className="font-medium text-fg">Google Authenticator</b> on your phone</>,
    <>Tap <b className="font-medium text-fg">☰ → Transfer accounts → Export accounts</b></>,
    <>Pick the accounts, then tap <b className="font-medium text-fg">Next</b> to show a QR code</>,
    <>Take a photo of it, AirDrop or send it to this computer, and paste or drop it below</>,
  ];
  return (
    <div className="grid grid-cols-[220px_1fr] gap-5 p-5">
      <div>
        <div className="mb-3 flex items-center gap-2">
          <div className="grid size-7 place-items-center rounded-lg bg-accent-soft">
            <Smartphone className="size-3.5 text-accent" />
          </div>
          <div className="text-[13px] font-medium">Move all accounts at once</div>
        </div>
        <ol className="flex flex-col gap-2.5">
          {steps.map((s, i) => (
            <li key={i} className="flex gap-2.5 text-[12.5px] leading-snug text-muted">
              <span className="grid size-[18px] shrink-0 place-items-center rounded-full border border-line-strong text-[10.5px] font-semibold text-muted">
                {i + 1}
              </span>
              <span>{s}</span>
            </li>
          ))}
        </ol>
        <p className="mt-4 flex items-start gap-1.5 text-[11.5px] leading-relaxed text-faint">
          <QrCode className="mt-0.5 size-3 shrink-0" />
          Your phone keeps working too. Both apps will show the same codes.
        </p>
      </div>
      <div className="flex flex-col gap-3">
        <DropZone busy={busy} onFile={importImage} compact />
        <ErrorText>{error}</ErrorText>
        <p className="text-[11.5px] leading-relaxed text-faint">
          Microsoft Authenticator and Authy don't allow exporting. For those accounts, turn 2FA off and on again on each site and scan the new QR code here and on your phone.
        </p>
      </div>
    </div>
  );
}
