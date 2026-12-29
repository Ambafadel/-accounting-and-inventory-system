// Barcode capture — one API, three back-ends, picked at runtime:
//
//  1. Native (Capacitor Android build): if the optional
//     `@capacitor-mlkit/barcode-scanning` plugin is installed, we call it via
//     the Capacitor global (no npm dependency required to build this repo).
//     The plugin uses ML Kit on-device — fast, works offline.
//  2. Web: the `BarcodeDetector` API (Chromium / Android WebView) reading
//     frames from a `getUserMedia` stream into a <video> + <canvas>.
//  3. Manual entry: the dialog always offers a text field, so barcode capture
//     never blocks data entry on unsupported devices (iOS Safari, jsdom, …).
//
// `detectFromImage()` decodes a still photo/PDF file with `BarcodeDetector`
// when available, so the user can also pick a picture of the label.

export interface ScanResult {
  ok: boolean;
  value?: string;
  format?: string;
  error?: "unsupported" | "denied" | "cancelled" | "none" | "failed";
}

interface MlkitPlugin {
  isSupported?: () => Promise<{ supported: boolean }>;
  requestPermissions?: () => Promise<{ camera?: string }>;
  scan?: (opts?: { formats?: string[] }) => Promise<{ barcodes?: { rawValue?: string; displayValue?: string; format?: string }[] }>;
}

function capPlugins(): Record<string, MlkitPlugin> | null {
  try {
    const cap = (globalThis as unknown as { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: Record<string, MlkitPlugin> } }).Capacitor;
    if (!cap || typeof cap.isNativePlatform !== "function" || !cap.isNativePlatform()) return null;
    return cap.Plugins ?? null;
  } catch {
    return null;
  }
}

/** Native ML Kit scanning (Capacitor). Resolves unsupported when unavailable. */
export async function scanNative(): Promise<ScanResult> {
  const plugins = capPlugins();
  const plugin = plugins?.BarcodeScanning;
  if (!plugin || typeof plugin.scan !== "function") return { ok: false, error: "unsupported" };
  try {
    if (plugin.isSupported) {
      const s = await plugin.isSupported();
      if (!s?.supported) return { ok: false, error: "unsupported" };
    }
    if (plugin.requestPermissions) {
      const p = await plugin.requestPermissions();
      if (p?.camera && p.camera !== "granted" && p.camera !== "limited") {
        return { ok: false, error: "denied" };
      }
    }
    const res = await plugin.scan({ formats: ["QR_CODE", "CODE_128", "EAN_13", "EAN_8", "UPC_A", "CODE_39", "ITF"] });
    const first = res?.barcodes?.[0];
    const value = first?.rawValue || first?.displayValue;
    if (!value) return { ok: false, error: "cancelled" };
    return { ok: true, value, format: first?.format };
  } catch (e) {
    const msg = String(e);
    return { ok: false, error: /cancel/i.test(msg) ? "cancelled" : /permission|denied/i.test(msg) ? "denied" : "failed" };
  }
}

export function isNativeScanAvailable(): boolean {
  const plugins = capPlugins();
  return !!plugins?.BarcodeScanning && typeof plugins.BarcodeScanning.scan === "function";
}

// ---- web BarcodeDetector --------------------------------------------------

export interface BarcodeDetectorLike {
  detect: (source: CanvasImageSource | ImageBitmapSource) => Promise<{ rawValue?: string; format?: string }[]>;
}

export function getDetector(): BarcodeDetectorLike | null {
  try {
    const BD = (globalThis as unknown as {
      BarcodeDetector?: new (opts?: { formats?: string[] }) => BarcodeDetectorLike;
    }).BarcodeDetector;
    if (!BD) return null;
    return new BD({
      formats: ["qr_code", "code_128", "ean_13", "ean_8", "upc_a", "code_39", "itf", "code_93", "pdf417"],
    });
  } catch {
    return null;
  }
}

export function isWebScanAvailable(): boolean {
  return getDetector() !== null;
}

export function cameraAvailable(): boolean {
  try {
    return typeof navigator !== "undefined" && !!navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function";
  } catch {
    return false;
  }
}

/** Any automatic scanning path (native ML Kit or web BarcodeDetector + camera). */
export function canScan(): boolean {
  return isNativeScanAvailable() || (isWebScanAvailable() && cameraAvailable());
}

/** Decode a still image file (PNG/JPG/PDF label) with BarcodeDetector. */
export async function detectFromImage(file: Blob): Promise<ScanResult> {
  const detector = getDetector();
  if (!detector || typeof Image === "undefined") return { ok: false, error: "unsupported" };
  const urlApi = typeof URL !== "undefined" && typeof URL.createObjectURL === "function" ? URL : null;
  let url: string | null = null;
  try {
    let src: string;
    if (urlApi) {
      url = urlApi.createObjectURL(file);
      src = url;
    } else {
      src = await new Promise<string>((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result));
        fr.onerror = () => reject(new Error("read"));
        fr.readAsDataURL(file);
      });
    }
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("decode"));
      el.src = src;
    });
    const codes = await detector.detect(img);
    const first = codes[0];
    if (!first?.rawValue) return { ok: false, error: "none" };
    return { ok: true, value: first.rawValue, format: first.format };
  } catch {
    return { ok: false, error: "failed" };
  } finally {
    if (url && urlApi?.revokeObjectURL) {
      try { urlApi.revokeObjectURL(url); } catch { /* ignore */ }
    }
  }
}

export interface CameraScanner {
  /** Call on every animation frame while active. Returns a hit when decoded. */
  detect: (video: HTMLVideoElement) => Promise<ScanResult>;
  stop: () => void;
}

/** Start a camera stream bound to a <video>; returns a scanner handle. */
export async function startCamera(video: HTMLVideoElement): Promise<{ ok: boolean; handle?: CameraScanner; error?: ScanResult["error"] }> {
  const detector = getDetector();
  if (!detector) return { ok: false, error: "unsupported" };
  if (!cameraAvailable()) return { ok: false, error: "unsupported" };
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } }, audio: false,
    });
    video.srcObject = stream;
    video.setAttribute("playsinline", "true");
    await video.play().catch(() => { /* autoplay may be blocked; frames still arrive */ });

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    const handle: CameraScanner = {
      detect: async (v) => {
        if (!ctx || !v.videoWidth || !v.videoHeight) return { ok: false, error: "none" };
        // Downscale to at most 640px wide — plenty for a 1D/2D code and cheap on low-end phones.
        const scale = Math.min(1, 640 / v.videoWidth);
        canvas.width = Math.round(v.videoWidth * scale);
        canvas.height = Math.round(v.videoHeight * scale);
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
        try {
          const codes = await detector.detect(canvas);
          const first = codes[0];
          if (!first?.rawValue) return { ok: false, error: "none" };
          return { ok: true, value: first.rawValue, format: first.format };
        } catch {
          return { ok: false, error: "failed" };
        }
      },
      stop: () => {
        try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
        try { video.srcObject = null; } catch { /* ignore */ }
      },
    };
    return { ok: true, handle };
  } catch (e) {
    const name = (e as { name?: string } | null)?.name ?? "";
    return { ok: false, error: name === "NotAllowedError" ? "denied" : "failed" };
  }
}
