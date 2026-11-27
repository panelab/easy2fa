import jsQR from "jsqr";

/** Decodes a QR code from an image (screenshot, photo, pasted bitmap). */
export async function decodeQr(blob: Blob): Promise<string | null> {
  const bitmap = await createImageBitmap(blob);
  // Try full size first, then downscaled copies (large photos decode better smaller).
  for (const scale of [1, 0.6, 0.35]) {
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    if (w * h > 16_000_000) continue;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    const result = jsQR(data, w, h, { inversionAttempts: "attemptBoth" });
    if (result?.data) return result.data;
  }
  return null;
}

export function imageFromClipboard(e: ClipboardEvent | React.ClipboardEvent): Blob | null {
  const items = e.clipboardData?.items ?? [];
  for (const item of Array.from(items)) {
    if (item.type.startsWith("image/")) return item.getAsFile();
  }
  return null;
}
