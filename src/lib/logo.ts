// Logo image handling for the facility branding block.
//
// The uploaded logo is downscaled on-device and stored as a small data URL in
// IndexedDB (`facility.logoDataUrl`), so it renders offline, inside the
// Capacitor WebView and in exported PDFs without any network or file URL.
// Everything here feature-detects: jsdom / old WebViews without canvas or
// Image simply get a safe `{ ok: false }` instead of a crash.

export const LOGO_MAX_BYTES = 8 * 1024 * 1024; // raw upload guard
const LOGO_MAX_SIDE = 256; // px — plenty for a 40–96px avatar, tiny in DB
const LOGO_MAX_DATAURL = 400_000; // chars — keeps IndexedDB rows small

export interface LogoResult {
  ok: boolean;
  dataUrl?: string;
  error?: "type" | "size" | "decode" | "unsupported";
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("decode"));
    img.src = src;
  });
}

export async function processLogoFile(file: File): Promise<LogoResult> {
  if (!file.type.startsWith("image/")) return { ok: false, error: "type" };
  if (file.size > LOGO_MAX_BYTES) return { ok: false, error: "size" };
  if (typeof window === "undefined" || typeof Image === "undefined" || typeof document === "undefined") {
    return { ok: false, error: "unsupported" };
  }

  const urlApi = typeof URL !== "undefined" && typeof URL.createObjectURL === "function" ? URL : null;
  let objectUrl: string | null = null;
  try {
    let src: string;
    if (urlApi) {
      objectUrl = urlApi.createObjectURL(file);
      src = objectUrl;
    } else {
      src = await new Promise<string>((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result));
        fr.onerror = () => reject(new Error("decode"));
        fr.readAsDataURL(file);
      });
    }
    const img = await loadImage(src);
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) return { ok: false, error: "decode" };

    const scale = Math.min(1, LOGO_MAX_SIDE / Math.max(w, h));
    const tw = Math.max(1, Math.round(w * scale));
    const th = Math.max(1, Math.round(h * scale));

    const canvas = document.createElement("canvas");
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext("2d");
    if (!ctx) return { ok: false, error: "unsupported" };
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, tw, th);

    // Keep transparency for PNG-style logos; compress photos harder as JPEG.
    const keepAlpha = file.type === "image/png" || file.type === "image/webp" || file.type === "image/svg+xml";
    let out = keepAlpha ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.86);
    if (!keepAlpha && out.length > LOGO_MAX_DATAURL) out = canvas.toDataURL("image/jpeg", 0.7);
    if (out.length > LOGO_MAX_DATAURL * 1.25) return { ok: false, error: "size" };
    return { ok: true, dataUrl: out };
  } catch {
    return { ok: false, error: "decode" };
  } finally {
    if (objectUrl && urlApi?.revokeObjectURL) {
      try { urlApi.revokeObjectURL(objectUrl); } catch { /* ignore */ }
    }
  }
}

/**
 * Compact monogram for the logo tile when no image is uploaded.
 * «لؤلؤة المهرة» → «لم» (the Arabic definite article «ال» is skipped so the
 * tile shows a meaningful letter, not the bare alif).
 */
export function logoTileText(logoText?: string, name?: string): string {
  const raw = (logoText || name || "").trim();
  if (!raw) return "";
  if (raw.length <= 2) return raw;
  const strip = (w: string) => {
    const bare = w.replace(/^ال(?=\p{L}{2,})/u, "");
    return bare || w;
  };
  const words = raw.split(/\s+/).filter(Boolean).map(strip);
  if (words.length === 1) return words[0].slice(0, 2);
  return (words[0].slice(0, 1) + words[1].slice(0, 1)).trim();
}
