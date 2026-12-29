import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n";
import { Modal, Btn, Input, Field, Toast, Badge } from "@/components/ui";
import { IconScan, IconCamera, IconCameraOff, IconImagePlus, IconCheck } from "@/components/icons";
import {
  startCamera, detectFromImage, getDetector, cameraAvailable, isNativeScanAvailable, scanNative,
  type CameraScanner, type ScanResult,
} from "@/lib/barcode";

// Barcode capture dialog.
//   * «الباركود» → native ML Kit when packaged (Capacitor) or BarcodeDetector
//     + camera on the web;
//   * manual entry is always available (and is the only path in jsdom);
//   * optional file input decodes a photo/PDF label with BarcodeDetector.
// Emits the decoded value through `onDetected`.

export default function ScanModal({
  open, onClose, onDetected, title,
}: { open: boolean; onClose: () => void; onDetected: (value: string) => void; title?: string }) {
  const { t } = useI18n();
  const [manual, setManual] = useState("");
  const [msg, setMsg] = useState<{ tone: "ok" | "warn" | "err"; text: string } | null>(null);
  const [scanning, setScanning] = useState(false);
  const [nativeAvailable, setNativeAvailable] = useState(false);
  const [webAvailable, setWebAvailable] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const scannerRef = useRef<CameraScanner | null>(null);
  const rafRef = useRef(0);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setNativeAvailable(isNativeScanAvailable());
    setWebAvailable(cameraAvailable() && getDetector() !== null);
    setMsg(null);
    setManual("");
  }, [open]);

  const stopCamera = useCallback(() => {
    if (rafRef.current && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafRef.current);
    rafRef.current = 0;
    try { scannerRef.current?.stop(); } catch { /* ignore */ }
    scannerRef.current = null;
    setScanning(false);
  }, []);

  const accept = useCallback((value: string) => {
    const v = value.trim();
    if (!v) return;
    stopCamera();
    onDetected(v);
    onClose();
  }, [onClose, onDetected, stopCamera]);

  // Release the camera whenever the dialog closes/unmounts.
  useEffect(() => () => stopCamera(), [stopCamera]);
  useEffect(() => { if (!open) stopCamera(); }, [open, stopCamera]);

  const scanLoop = useCallback(async () => {
    const scanner = scannerRef.current;
    const video = videoRef.current;
    if (!scanner || !video) return;
    const res: ScanResult = await scanner.detect(video);
    if (res.ok && res.value) {
      setMsg({ tone: "ok", text: `${t("scan_got")}: ${res.value}` });
      accept(res.value);
      return;
    }
    rafRef.current = requestAnimationFrame(() => { void scanLoop(); });
  }, [accept, t]);

  const startScan = async () => {
    setMsg(null);
    if (nativeAvailable) {
      const res = await scanNative();
      if (res.ok && res.value) { accept(res.value); return; }
      if (res.error !== "cancelled") {
        setMsg({ tone: res.error === "denied" ? "err" : "warn", text: t(res.error === "denied" ? "scan_denied" : "scan_unavailable") });
      }
      return;
    }
    if (!webAvailable || !videoRef.current) {
      setMsg({ tone: "warn", text: t("scan_unavailable") });
      return;
    }
    const started = await startCamera(videoRef.current);
    if (!started.ok || !started.handle) {
      setMsg({ tone: started.error === "denied" ? "err" : "warn", text: t(started.error === "denied" ? "scan_denied" : "scan_unavailable") });
      return;
    }
    scannerRef.current = started.handle;
    setScanning(true);
    if (typeof requestAnimationFrame === "function") {
      rafRef.current = requestAnimationFrame(() => { void scanLoop(); });
    } else {
      // No rAF (should not happen in a browser): poll with a timer.
      const iv = setInterval(async () => {
        const s = scannerRef.current;
        const v = videoRef.current;
        if (!s || !v) { clearInterval(iv); return; }
        const r = await s.detect(v);
        if (r.ok && r.value) { clearInterval(iv); accept(r.value); }
      }, 300);
    }
  };

  const onPickImage = async (file: File) => {
    const res = await detectFromImage(file);
    if (res.ok && res.value) { accept(res.value); return; }
    setMsg({ tone: "warn", text: t(res.error === "unsupported" ? "scan_unavailable" : "scan_none") });
  };

  return (
    <Modal open={open} onClose={() => { stopCamera(); onClose(); }} title={title ?? t("scan_title")} icon={<IconScan size={16} className="text-teal-500" />}>
      <div className="space-y-3">
        <div className="relative overflow-hidden rounded-xl bg-slate-900">
          {/* Video stays mounted so startCamera can attach the stream. */}
          <video
            ref={videoRef}
            muted playsInline
            className={`h-48 w-full object-cover transition-opacity duration-200 ${scanning ? "opacity-100" : "opacity-0"}`}
          />
          {!scanning && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-400">
              <IconScan size={28} className="text-teal-500" />
              <span className="px-6 text-center text-[11px]">{t("scan_hint")}</span>
            </div>
          )}
          {scanning && (
            <div aria-hidden className="pointer-events-none absolute inset-x-8 top-1/2 h-0.5 -translate-y-1/2 animate-pulse rounded-full bg-teal-400/80 shadow-[0_0_12px_2px_rgba(45,212,191,0.6)]" />
          )}
          <div className="absolute bottom-2 start-2 flex gap-1.5">
            <Badge tone={nativeAvailable ? "ok" : webAvailable ? "info" : "warn"}>
              {nativeAvailable ? "ML Kit" : webAvailable ? "BarcodeDetector" : t("scan_manual")}
            </Badge>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {scanning ? (
            <Btn variant="ghost" icon={<IconCameraOff />} onClick={stopCamera}>{t("scan_stop")}</Btn>
          ) : (
            <Btn icon={<IconCamera />} disabled={!nativeAvailable && !webAvailable} onClick={() => void startScan()}>
              {t("scan_camera")}
            </Btn>
          )}
          <Btn variant="ghost" icon={<IconImagePlus />} onClick={() => fileRef.current?.click()}>{t("scan_fromImage")}</Btn>
          <input
            ref={fileRef} type="file" accept="image/*,application/pdf" className="hidden"
            onChange={(e) => e.target.files?.[0] && void onPickImage(e.target.files[0])}
          />
        </div>

        <Field label={t("scan_manual")}>
          <div className="flex gap-2">
            <Input
              value={manual} onChange={(e) => setManual(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") accept(manual); }}
              placeholder="6221000000011" autoFocus inputMode="numeric"
            />
            <Btn icon={<IconCheck />} onClick={() => accept(manual)} disabled={!manual.trim()}>{t("scan_apply")}</Btn>
          </div>
        </Field>
        {msg && <Toast tone={msg.tone === "ok" ? "ok" : msg.tone === "warn" ? "warn" : "err"}>{msg.text}</Toast>}
        {!nativeAvailable && !webAvailable && (
          <p className="text-[11px] text-slate-500">{t("scan_unavailable")}</p>
        )}
      </div>
    </Modal>
  );
}
