import type { AccountingPeriod, Voucher } from "@/types";
import { db } from "@/db/schema";

// Period-closure governance. Spec: no edit/posting is allowed inside a closed
// period; reopening REQUIRES a reason.

export async function isPeriodClosed(periodId: string): Promise<boolean> {
  const p = await db.periods.get(periodId);
  return !!p?.closed;
}

export async function canModifyVoucher(v: Voucher): Promise<{ ok: boolean; reason?: string }> {
  const periodId = periodLabelFromDate(v.date);
  const p = await db.periods.get(periodId);
  if (p?.closed) {
    return { ok: false, reason: "الفترة المحاسبية مقفلة ولا يمكن التعديل أو الترحيل" };
  }
  return { ok: true };
}

export function periodLabelFromDate(isoDate: string): string {
  // monthly period label e.g. "2026-12"
  return isoDate.slice(0, 7);
}

export async function closePeriod(label: string, closedBy: string): Promise<void> {
  const id = label;
  const existing = await db.periods.get(id);
  await db.periods.put({
    id,
    label,
    closed: true,
    closedAt: Date.now(),
    closedBy,
  } as AccountingPeriod);
  void existing;
}

export async function reopenPeriod(label: string, reason: string, by: string): Promise<void> {
  if (!reason || !reason.trim()) {
    throw new Error("إعادة فتح الفترة تتطلب سبباً إلزامياً");
  }
  await db.periods.put({
    id: label,
    label,
    closed: false,
    closedBy: by,
    reopenReason: reason,
  } as AccountingPeriod);
}

export async function closeVoucherApprovalLimit(diffKg: number, limitKg: number): Promise<{ ok: boolean }> {
  // Approval of inventory count differences is bounded by a configured limit (kg).
  return { ok: diffKg <= limitKg };
}
