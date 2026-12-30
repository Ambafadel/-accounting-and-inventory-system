import { Capacitor } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";

// ---------------------------------------------------------------------------
// Cross-platform "share / export" helper.
//
// Why this exists: on the packaged Android app a plain `<a download>` click or
// `XLSX.writeFile()` does NOTHING — the WebView has no download manager and
// blob: URLs cannot be opened by other apps. Files must be written to the
// app cache with `@capacitor/filesystem` and handed to the system share sheet
// with `@capacitor/share` (FileProvider in android/app/res/xml/file_paths.xml).
//
// On the web the same call uses `navigator.share({ files })` when available
// (mobile Chrome / Safari) and otherwise falls back to a regular download.
//
// Every function resolves to a status so screens can show a toast:
//   "shared" | "saved" | "cancelled" | "failed" | "unavailable"
// ---------------------------------------------------------------------------

export type ShareStatus = "shared" | "saved" | "cancelled" | "failed" | "unavailable";

export interface ShareFile {
  /** File name with extension, e.g. "summary.xlsx". */
  name: string;
  /** MIME type, e.g. application/vnd.openxmlformats-officedocument.spreadsheetml.sheet */
  mime: string;
  /** Either raw bytes or a data/object URL. */
  data: Uint8Array | ArrayBuffer | Blob | string;
}

export interface ShareOutcome {
  status: ShareStatus;
  /** Where the file went (native path or "download"). */
  location?: string;
  error?: string;
}

export function isNative(): boolean {
  try { return Capacitor.isNativePlatform(); } catch { return false; }
}

function isBlob(v: unknown): v is Blob {
  return typeof Blob !== "undefined" && v instanceof Blob;
}

function isDataUrl(v: unknown): v is string {
  return typeof v === "string" && v.startsWith("data:");
}

/** bytes → base64 (chunked so large exports don't blow the call stack). */
export function toBase64(input: Uint8Array | ArrayBuffer): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]);
  }
  return btoa(binary);
}

/** data URL → { base64, mime }. Returns null when the URL is malformed. */
export function parseDataUrl(url: string): { base64: string; mime: string } | null {
  const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(url);
  if (!m) return null;
  return { mime: m[1] || "application/octet-stream", base64: m[2] ? m[3] : btoa(decodeURIComponent(m[3])) };
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  return toBase64(buf);
}

/** Normalise the many input shapes into a base64 payload for Filesystem.writeFile. */
async function payloadToBase64(data: ShareFile["data"]): Promise<string> {
  if (typeof data === "string") {
    if (isDataUrl(data)) {
      const parsed = parseDataUrl(data);
      if (!parsed) throw new Error("bad data url");
      return parsed.base64;
    }
    // Plain text → base64 of UTF-8 bytes.
    return toBase64(new TextEncoder().encode(data));
  }
  if (isBlob(data)) return blobToBase64(data);
  return toBase64(data);
}

function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "dat";
}

/** Fallback used when neither Share API nor native shell is usable. */
function browserDownload(file: ShareFile, payload: Blob | null): ShareOutcome {
  try {
    let blob = payload;
    if (!blob) {
      if (typeof file.data === "string" && isDataUrl(file.data)) {
        const parsed = parseDataUrl(file.data);
        if (parsed) {
          const bin = atob(parsed.base64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          blob = new Blob([bytes], { type: file.mime || parsed.mime });
        }
      }
      if (!blob) {
        const parts: BlobPart[] = typeof file.data === "string"
          ? [file.data]
          : [file.data instanceof Uint8Array ? (file.data.buffer as ArrayBuffer).slice(file.data.byteOffset, file.data.byteOffset + file.data.byteLength) : (file.data as ArrayBuffer)];
        blob = new Blob(parts, { type: file.mime });
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return { status: "saved", location: "download" };
  } catch (e) {
    return { status: "failed", error: String(e) };
  }
}

/**
 * Share a single file through the OS share sheet (native) / Web Share API
 * (mobile browsers), falling back to a download.
 */
export async function shareFile(file: ShareFile, opts?: { title?: string; text?: string; dialogTitle?: string }): Promise<ShareOutcome> {
  // ---- native path: write to cache, then hand the file:// URI to the OS ----
  if (isNative()) {
    try {
      const base64 = await payloadToBase64(file.data);
      // FileProvider paths allow the Cache dir (see res/xml/file_paths.xml).
      const written = await Filesystem.writeFile({
        path: file.name,
        data: base64,
        directory: Directory.Cache,
      });
      const uri = written?.uri ?? (await Filesystem.getUri({ path: file.name, directory: Directory.Cache })).uri;
      await Share.share({
        title: opts?.title,
        text: opts?.text,
        files: [uri],
        dialogTitle: opts?.dialogTitle ?? opts?.title,
      });
      return { status: "shared", location: uri };
    } catch (e) {
      const msg = String(e);
      if (/cancel/i.test(msg)) return { status: "cancelled" };
      return { status: "failed", error: msg };
    }
  }

  // ---- web: Web Share API with files (mobile Chrome/Safari) ----
  try {
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      let blob: Blob | null = null;
      if (isBlob(file.data)) blob = file.data;
      else if (file.data instanceof Uint8Array) blob = new Blob([file.data as unknown as BlobPart], { type: file.mime });
      else if (file.data instanceof ArrayBuffer) blob = new Blob([file.data], { type: file.mime });
      if (blob) {
        const canShareFn = (navigator as Navigator & { canShare?: (d: ShareData) => boolean }).canShare;
        const shareData: ShareData = {
          title: opts?.title,
          text: opts?.text,
          files: [new File([blob], file.name, { type: file.mime || "application/octet-stream" })],
        };
        if (!canShareFn || canShareFn(shareData)) {
          await navigator.share(shareData);
          return { status: "shared" };
        }
      }
    }
  } catch (e) {
    const name = (e as { name?: string } | null)?.name ?? "";
    if (name === "AbortError") return { status: "cancelled" };
    // NotAllowedError (not triggered by a user gesture) or unsupported → download.
  }

  return browserDownload(file, isBlob(file.data) ? file.data : null);
}

/** Share several files at once (native) — the web falls back to sharing the first. */
export async function shareFiles(files: ShareFile[], opts?: { title?: string; text?: string }): Promise<ShareOutcome> {
  if (files.length === 0) return { status: "unavailable" };
  if (files.length === 1) return shareFile(files[0], opts);

  if (isNative()) {
    try {
      const uris: string[] = [];
      for (const f of files) {
        const base64 = await payloadToBase64(f.data);
        const written = await Filesystem.writeFile({ path: f.name, data: base64, directory: Directory.Cache });
        uris.push(written?.uri ?? (await Filesystem.getUri({ path: f.name, directory: Directory.Cache })).uri);
      }
      await Share.share({ title: opts?.title, text: opts?.text, files: uris, dialogTitle: opts?.title });
      return { status: "shared", location: uris.join(", ") };
    } catch (e) {
      const msg = String(e);
      if (/cancel/i.test(msg)) return { status: "cancelled" };
      return { status: "failed", error: msg };
    }
  }
  // Web: share files together where supported, else download them one by one.
  try {
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      const out: File[] = [];
      for (const f of files) {
        if (isBlob(f.data)) out.push(new File([f.data], f.name, { type: f.mime }));
        else if (f.data instanceof Uint8Array) out.push(new File([f.data as unknown as BlobPart], f.name, { type: f.mime }));
      }
      if (out.length === files.length) {
        await navigator.share({ title: opts?.title, text: opts?.text, files: out });
        return { status: "shared" };
      }
    }
  } catch (e) {
    const name = (e as { name?: string } | null)?.name ?? "";
    if (name === "AbortError") return { status: "cancelled" };
  }
  for (const f of files) browserDownload(f, isBlob(f.data) ? f.data : null);
  return { status: "saved", location: "download" };
}

/** Share plain text (e.g. a voucher summary) through the share sheet. */
export async function shareText(text: string, opts?: { title?: string; dialogTitle?: string }): Promise<ShareOutcome> {
  if (isNative()) {
    try {
      await Share.share({ title: opts?.title, text, dialogTitle: opts?.dialogTitle ?? opts?.title });
      return { status: "shared" };
    } catch (e) {
      const msg = String(e);
      if (/cancel/i.test(msg)) return { status: "cancelled" };
      // Fall back to clipboard.
      try {
        await navigator.clipboard.writeText(text);
        return { status: "saved", location: "clipboard" };
      } catch {
        return { status: "failed", error: msg };
      }
    }
  }
  try {
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      await navigator.share({ title: opts?.title, text });
      return { status: "shared" };
    }
  } catch (e) {
    const name = (e as { name?: string } | null)?.name ?? "";
    if (name === "AbortError") return { status: "cancelled" };
  }
  try {
    await navigator.clipboard.writeText(text);
    return { status: "saved", location: "clipboard" };
  } catch {
    return { status: "unavailable" };
  }
}

/**
 * Save a file to the device (native: public Documents, falling back to the
 * app's external files dir on Android < 11 where public storage needs a
 * runtime permission the app does not declare; web: download).
 */
export async function saveFile(file: ShareFile): Promise<ShareOutcome> {
  if (isNative()) {
    try {
      const base64 = await payloadToBase64(file.data);
      try {
        const written = await Filesystem.writeFile({
          path: file.name,
          data: base64,
          directory: Directory.Documents,
          recursive: true,
        });
        return { status: "saved", location: written?.uri };
      } catch {
        const written = await Filesystem.writeFile({
          path: file.name,
          data: base64,
          directory: Directory.External,
          recursive: true,
        });
        return { status: "saved", location: written?.uri };
      }
    } catch (e) {
      return { status: "failed", error: String(e) };
    }
  }
  return browserDownload(file, isBlob(file.data) ? file.data : null);
}

export function mimeFor(name: string): string {
  switch (extOf(name)) {
    case "xlsx": return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    case "pdf": return "application/pdf";
    case "json": return "application/json";
    case "csv": return "text/csv";
    case "txt": return "text/plain";
    case "png": return "image/png";
    case "jpg":
    case "jpeg": return "image/jpeg";
    default: return "application/octet-stream";
  }
}

