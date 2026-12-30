import { useState } from "react";
import { useI18n } from "@/i18n";
import { Btn } from "@/components/ui";
import { IconShare } from "@/components/icons";
import { notify } from "@/lib/toast";
import type { ShareOutcome, ShareFile } from "@/lib/share";

// ---------------------------------------------------------------------------
// One «مشاركة» button used across every screen. It shows a spinner while the
// export/share runs, then reports the outcome in the app-wide toast.
// `action` returns a ShareOutcome (see src/lib/share.ts).
// ---------------------------------------------------------------------------

export default function ShareButton({
  action,
  label,
  title,
  variant = "teal",
  size = "md",
  disabled,
  className = "",
}: {
  action: () => Promise<ShareOutcome>;
  label?: string;
  title?: string;
  variant?: "primary" | "teal" | "ghost" | "danger" | "soft";
  size?: "sm" | "md";
  disabled?: boolean;
  className?: string;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);

  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await action();
      const tone = res.status === "shared" || res.status === "saved" ? "ok" : res.status === "cancelled" ? "warn" : "err";
      const key =
        res.status === "shared" ? "share_ok"
          : res.status === "saved" ? "share_saved"
            : res.status === "cancelled" ? "share_cancelled"
              : res.status === "unavailable" ? "share_unavailable"
                : "share_failed";
      notify(t(key), tone);
    } catch {
      notify(t("share_failed"), "err");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Btn variant={variant} size={size} icon={<IconShare />} loading={busy} disabled={disabled} title={title} onClick={run} className={className}>
      {label ?? t("share")}
    </Btn>
  );
}

/** Convenience: share a plain text message through the OS share sheet. */
export function shareTextOutcome(text: string, title?: string): Promise<ShareOutcome> {
  // Lazy import keeps the Capacitor plugins out of the initial bundle.
  return import("@/lib/share").then((m) => m.shareText(text, { title, dialogTitle: title }));
}

export type { ShareFile, ShareOutcome };
