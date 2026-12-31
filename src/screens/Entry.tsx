import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useI18n } from "@/i18n";
import { useSession, can } from "@/store/session";
import { db } from "@/db/schema";
import { uid, todayISO, num, kg } from "@/lib/format";
import { computeFifoDraws, validatePackingLinks } from "@/domain/fifo";
import { autoLinkDraws, computeAutoLinks, loadUnpackedReceiptLines, MAX_PACKING_LINKS, type UnpackedReceiptLine } from "@/domain/packingAuto";
import { applyReceipt, applyPacking, applyDisbursement } from "@/domain/balances";
import { canModifyVoucher } from "@/domain/closure";
import { editVoucher, cancelVoucher, deleteDraftVoucher, VoucherEditError } from "@/domain/vouchers";
import { enqueue } from "@/domain/sync";
import { refreshHot, useData } from "@/store/data";
import { Card, Btn, Field, Input, Select, Tabs, Badge, Toast, Empty } from "@/components/ui";
import ShareButton from "@/components/ShareButton";
import { shareText } from "@/lib/share";
import ScanModal from "@/components/ScanModal";
import {
  IconReceipt, IconPackagePlus, IconTruck, IconPlus, IconSave, IconFilePen, IconCheckCheck,
  IconRefresh, IconX, IconClipboardList, IconScan, IconSquareCheck, IconLink, IconPencil, IconTrash, IconHistory,
} from "@/components/icons";
import type { Voucher, VoucherLine, VoucherType, PackingReceiptLink } from "@/types";

interface LineDraft {
  itemId: string; size: string; packageType: string; qty: number;
  unitCost: number; extraUnitCost: number; unitSalePrice: number; batchNo: string;
}

const blankLine = (): LineDraft => ({
  itemId: "", size: "", packageType: "", qty: 0, unitCost: 0, extraUnitCost: 0, unitSalePrice: 0, batchNo: "",
});

export default function Entry() {
  const { t, locale } = useI18n();
  const { currentUser } = useSession();
  const [params] = useSearchParams();
  const [type, setType] = useState<VoucherType>((params.get("type") as VoucherType) || "receipt");

  const items = useData((s) => s.items);
  const parties = useData((s) => s.parties);
  const warehouses = useData((s) => s.warehouses);
  const sizes = useData((s) => s.sizes);
  const packages = useData((s) => s.packages);
  const qtyByVoucher = useData((s) => s.qtyByVoucher);

  const [date, setDate] = useState(todayISO());
  const [partyId, setPartyId] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [location, setLocation] = useState("");
  const [batchNo, setBatchNo] = useState("");
  const [outBatchNo, setOutBatchNo] = useState("");
  const [invoiceNo, setInvoiceNo] = useState("");
  const [source, setSource] = useState("");
  const [notes, setNotes] = useState("");
  const [lossQty, setLossQty] = useState(0);
  const [packingCost, setPackingCost] = useState(0);
  const [laborCost, setLaborCost] = useState(0);
  const [transportCost, setTransportCost] = useState(0);
  const [lines, setLines] = useState<LineDraft[]>([blankLine()]);
  const [links, setLinks] = useState<{ receiptVoucherId: string; receiptLineId: string; batchNo: string; qty: number; key?: string }[]>([]);
  const [openReceipts, setOpenReceipts] = useState<{ voucher: Voucher; line: VoucherLine }[]>([]);
  const [msg, setMsg] = useState("");
  const [saving, setSaving] = useState(false);
  const [drafts, setDrafts] = useState<Voucher[]>([]);
  // Saved vouchers of the current type (posted / draft / cancelled) with
  // «تعديل» / «إلغاء» / «حذف مسودة» — corrections of wrong entries.
  const [history, setHistory] = useState<Voucher[]>([]);
  const [historyAll, setHistoryAll] = useState(false);
  // The voucher currently open for editing (null = new voucher form).
  const [editing, setEditing] = useState<Voucher | null>(null);
  // Lines loaded with `editing` (index-aligned with the form lines) so an
  // edit keeps each existing line's id.
  const [editingLines, setEditingLines] = useState<VoucherLine[]>([]);
  const [listBusy, setListBusy] = useState("");
  const [scanIdx, setScanIdx] = useState<number | null>(null);
  // «مربع صغير»: when ticked, saving a packing voucher auto-links the
  // un-packed / partly packed receipt lines (by inventory key, FIFO).
  const [autoLinkUnpacked, setAutoLinkUnpacked] = useState(false);
  const [autoLinkMsg, setAutoLinkMsg] = useState("");
  const [unpacked, setUnpacked] = useState<UnpackedReceiptLine[]>([]);

  // Reference lists come from the shared cache (loaded once at boot).
  useEffect(() => {
    if (!warehouseId && warehouses[0]) {
      setWarehouseId(warehouses[0].id);
      setLocation(warehouses[0].location);
    }
  }, [warehouses, warehouseId]);

  const loadDrafts = async () => {
    // Drafts are ordered by createdAt and capped: the list is a quick-pick, not
    // an archive. This keeps the query bounded no matter how old the database is.
    const all = await db.vouchers.where("type").equals(type).toArray();
    const sorted = all.sort((a, b) => b.createdAt - a.createdAt);
    setDrafts(sorted.filter((v) => v.status === "draft").slice(0, 10));
    // The «السندات المسجلة» list: newest first, newest 30 per type unless the
    // user asked for the full history (older vouchers stay reachable for edits).
    setHistory(historyAll ? sorted : sorted.slice(0, 30));
  };

  useEffect(() => { loadDrafts(); }, [type, historyAll]);

  useEffect(() => {
    if (type !== "packing") return;
    (async () => {
      // One query for receipt vouchers, one for all their lines (was N+1).
      const vouchers = (await db.vouchers.where("type").equals("receipt").toArray())
        .filter((v) => v.status === "posted")
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 12);
      if (vouchers.length === 0) { setOpenReceipts([]); return; }
      const byId = new Map(vouchers.map((v) => [v.id, v]));
      const allLines = await db.voucherLines.where("voucherId").anyOf(vouchers.map((v) => v.id)).toArray();
      const out: { voucher: Voucher; line: VoucherLine }[] = [];
      for (const l of allLines) {
        const v = byId.get(l.voucherId);
        if (v) out.push({ voucher: v, line: l });
      }
      setOpenReceipts(out.slice(0, 20));
    })();
  }, [type]);

  // Remaining unpacked quantity per receipt line — the auto-link checkbox
  // links only what is un-packed or not fully packed (by inventory key).
  useEffect(() => {
    if (type !== "packing") { setUnpacked([]); return; }
    let live = true;
    loadUnpackedReceiptLines().then((rows) => { if (live) setUnpacked(rows); }).catch(() => { if (live) setUnpacked([]); });
    return () => { live = false; };
  }, [type, saving]);

  const unpackedByLine = useMemo(() => new Map(unpacked.map((u) => [u.line.id, u])), [unpacked]);
  const totalUnpacked = useMemo(() => unpacked.reduce((s, u) => s + u.remaining, 0), [unpacked]);

  const totalQty = useMemo(() => lines.reduce((s, l) => s + (Number(l.qty) || 0), 0), [lines]);
  const totalCost = useMemo(
    () => lines.reduce((s, l) => s + (Number(l.qty) || 0) * ((Number(l.unitCost) || 0) + (Number(l.extraUnitCost) || 0)), 0),
    [lines],
  );

  const updateLine = (idx: number, patch: Partial<LineDraft>) =>
    setLines((ls) => ls.map((l, i) => (i === idx ? { ...l, ...patch } : l)));

  const autoFifo = async () => {
    const l = lines[0];
    if (!l.itemId || !l.size || !l.packageType || !warehouseId || !(l.qty > 0)) { setMsg(t("msg_error")); return; }
    const draws = await computeFifoDraws({
      itemId: l.itemId, size: l.size, packageType: l.packageType,
      warehouseId, location, neededQty: l.qty,
    });
    const withKey = await Promise.all(draws.map(async (d) => {
      const rv = await db.vouchers.get(d.receiptVoucherId);
      const rl = await db.voucherLines.get(d.receiptLineId);
      return { ...d, key: rv && rl ? receiptKey(rv, rl) : undefined };
    }));
    setLinks(withKey);
    setMsg(`${t("entry_autoFifo")}: ${draws.length} / 5`);
  };

  const addLink = (voucher: Voucher, line: VoucherLine) => {
    if (links.length >= MAX_PACKING_LINKS) { setMsg(t("entry_maxLinks") || "max 5"); return; }
    if (links.some((x) => x.receiptLineId === line.id)) return;
    setLinks((ls) => [...ls, {
      receiptVoucherId: voucher.id, receiptLineId: line.id, batchNo: line.batchNo ?? "", qty: line.qty,
      key: receiptKey(voucher, line),
    }]);
  };

  /** The raw inventory key of a receipt line — «الربط عن طريق المفتاح». */
  const receiptKey = (v: Voucher, l: VoucherLine) =>
    [l.itemId, l.size, l.packageType, v.warehouseId ?? "main", v.location ?? "default", l.batchNo ?? v.batchNo ?? "NA", "raw"].join("\u0000");

  const needsOf = (packingLines: LineDraft[]) =>
    packingLines
      .filter((l) => l.itemId && Number(l.qty) > 0)
      .map((l) => ({ itemId: l.itemId, size: l.size, packageType: l.packageType, qty: Number(l.qty) }));

  /**
   * «الربط عن طريق المفتاح»: compute the auto links for the current packing
   * lines from the un-packed / partly packed receipt lines (FIFO by key).
   * Live sync uses the already-loaded list (pure, no DB round-trip); `save()`
   * re-runs `computeAutoLinks` against the DB so it is never stale.
   */
  const runAutoLink = async (packingLines: LineDraft[], fresh = false): Promise<{ receiptVoucherId: string; receiptLineId: string; batchNo: string; qty: number; key?: string }[]> => {
    const needs = needsOf(packingLines);
    if (needs.length === 0) return [];
    const res = fresh
      ? await computeAutoLinks({ lines: needs, warehouseId, maxLinks: MAX_PACKING_LINKS })
      : autoLinkDraws(unpacked, needs, { warehouseId, maxLinks: MAX_PACKING_LINKS });
    return res.draws.map((d) => ({
      receiptVoucherId: d.receiptVoucherId, receiptLineId: d.receiptLineId,
      batchNo: d.batchNo, qty: d.qty, key: d.key,
    }));
  };

  const applyAutoLink = async (packingLines: LineDraft[]) => {
    const needs = needsOf(packingLines);
    const draws = await runAutoLink(packingLines);
    if (draws.length === 0) {
      setAutoLinkMsg(t("entry_autoLinkNone"));
      return draws;
    }
    setLinks(draws);
    // Report how much of the requested quantity could not be covered.
    const covered = draws.reduce((s, d) => s + d.qty, 0);
    const requested = needs.reduce((s, n) => s + n.qty, 0);
    const uncovered = Math.max(0, requested - covered);
    setAutoLinkMsg(
      uncovered > 1e-6
        ? `${t("entry_autoLinkDone", { n: draws.length })} · ${t("entry_unpackedRemaining")}: ${num(uncovered, locale)} kg`
        : t("entry_autoLinkDone", { n: draws.length }),
    );
    return draws;
  };

  // While the checkbox is on, keep the links in sync with the packing lines
  // (debounced so typing a quantity does not hammer IndexedDB).
  useEffect(() => {
    if (type !== "packing" || !autoLinkUnpacked) return;
    const hasLine = lines.some((l) => l.itemId && Number(l.qty) > 0);
    if (!hasLine) return;
    const timer = setTimeout(() => { void applyAutoLink(lines); }, 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, autoLinkUnpacked, lines, warehouseId, unpacked]);

  const toggleAutoLink = async (checked: boolean) => {
    setAutoLinkUnpacked(checked);
    if (!checked) { setAutoLinkMsg(""); return; }
    const hasLine = lines.some((l) => l.itemId && Number(l.qty) > 0);
    if (!hasLine) { setAutoLinkMsg(t("entry_autoLinkHint")); return; }
    // Links immediately; the debounced effect keeps them in sync afterwards.
    await applyAutoLink(lines);
  };

  /** Put the form into "new voucher" state. */
  const resetForm = () => {
    setDate(todayISO()); setPartyId(""); setBatchNo(""); setOutBatchNo(""); setInvoiceNo("");
    setSource(""); setNotes(""); setLossQty(0); setPackingCost(0); setLaborCost(0); setTransportCost(0);
    setLines([blankLine()]); setLinks([]); setAutoLinkUnpacked(false); setAutoLinkMsg("");
  };

  /**
   * Load a saved voucher into the form for correction. Posted vouchers are
   * re-applied on save (old effect reversed, new effect applied); drafts are
   * simply replaced.
   */
  const startEdit = async (v: Voucher) => {
    if (!currentUser) return;
    if (v.status === "posted" && !can(currentUser.role, "post")) { setMsg(t("entry_editPostedNeedPost")); return; }
    if (v.status === "cancelled") return;
    const vLines = await db.voucherLines.where("voucherId").equals(v.id).toArray();
    setEditing(v);
    setEditingLines(vLines);
    setDate(v.date);
    setPartyId(v.partyId ?? "");
    setWarehouseId(v.warehouseId ?? "");
    setLocation(v.location ?? "");
    setBatchNo(v.batchNo ?? "");
    setOutBatchNo(v.outBatchNo ?? "");
    setInvoiceNo(v.invoiceNo ?? "");
    setSource(v.source ?? "");
    setNotes(v.notes ?? "");
    setLossQty(v.lossQty ?? 0);
    setPackingCost(v.packingCost ?? 0);
    setLaborCost(v.laborCost ?? 0);
    setTransportCost(v.transportCost ?? 0);
    setLines(vLines.length > 0 ? vLines.map((l) => ({
      itemId: l.itemId, size: l.size, packageType: l.packageType, qty: l.qty,
      unitCost: l.unitCost ?? 0, extraUnitCost: l.extraUnitCost ?? 0,
      unitSalePrice: l.unitSalePrice ?? 0, batchNo: l.batchNo ?? "",
    })) : [blankLine()]);
    setLinks([]);
    setAutoLinkUnpacked(false);
    setAutoLinkMsg("");
    if (v.type === "packing") {
      const links = await db.packingLinks.where("packingVoucherId").equals(v.id).toArray();
      const resolved = await Promise.all(links.map(async (l) => {
        let batchNo = l.key ? l.key.split("\u0000")[5] ?? "" : "";
        if (!batchNo && l.receiptLineId) batchNo = (await db.voucherLines.get(l.receiptLineId))?.batchNo ?? "";
        if (!batchNo) batchNo = (await db.vouchers.get(l.receiptVoucherId))?.batchNo ?? "";
        return { receiptVoucherId: l.receiptVoucherId, receiptLineId: l.receiptLineId ?? "", batchNo, qty: l.qty, key: l.key };
      }));
      setLinks(resolved);
    }
    setMsg("");
    // bring the form into view (it sits above the saved-vouchers list)
    try { if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" }); } catch { /* ignore */ }
  };

  const stopEdit = () => { setEditing(null); setEditingLines([]); resetForm(); setMsg(""); };

  /** Cancel a posted voucher (reverses its stock effect) or remove a draft. */
  const cancelOrDelete = async (v: Voucher) => {
    if (!currentUser) return;
    if (v.status === "posted" && !can(currentUser.role, "post")) { setMsg(t("entry_editPostedNeedPost")); return; }
    const confirmText = v.status === "posted" ? t("entry_confirmCancel") : t("entry_confirmDelete");
    try {
      if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(confirmText)) return;
    } catch { /* jsdom without confirm() */ }
    setListBusy(v.id);
    try {
      if (v.status === "posted") {
        await cancelVoucher(v.id, currentUser.id);
        setMsg(t("entry_cancelled"));
      } else {
        await deleteDraftVoucher(v.id, currentUser.id);
        setMsg(t("entry_deleted"));
      }
      if (editing?.id === v.id) stopEdit();
      await refreshHot();
      await loadDrafts();
    } catch (e) {
      setMsg(e instanceof VoucherEditError ? e.message : t("msg_error"));
    } finally {
      setListBusy("");
    }
  };

  const nextNumber = async (tp: VoucherType) => {
    const prefix = tp === "receipt" ? "RCV" : tp === "packing" ? "PCK" : "DSB";
    const count = await db.vouchers.where("type").equals(tp).count();
    return `${prefix}-${String(count + 1).padStart(4, "0")}`;
  };

  // Post an existing draft: applies it to inventory/ledger exactly like a new
  // posted voucher, then flips the status. Keeps the draft trail auditable.
  const postDraft = async (v: Voucher) => {
    if (!currentUser || !can(currentUser.role, "post")) { setMsg(t("msg_error")); return; }
    const check = await canModifyVoucher(v);
    if (!check.ok) { setMsg(check.reason ?? t("msg_error")); return; }
    setSaving(true);
    try {
      const vLines = await db.voucherLines.where("voucherId").equals(v.id).toArray();
      const links = await db.packingLinks.where("packingVoucherId").equals(v.id).toArray();
      await db.vouchers.put({ ...v, status: "posted", updatedAt: Date.now() });
      if (v.type === "receipt") await applyReceipt(v, vLines);
      if (v.type === "packing") {
        // Resolve the source batch name for each stored link (the link row
        // itself only stores the ids + qty; the key carries the batch too).
        const resolved = await Promise.all(links.map(async (l) => {
          let batchNo = l.key ? l.key.split("\u0000")[5] ?? "" : "";
          if (!batchNo && l.receiptLineId) batchNo = (await db.voucherLines.get(l.receiptLineId))?.batchNo ?? "";
          if (!batchNo) batchNo = (await db.vouchers.get(l.receiptVoucherId))?.batchNo ?? "";
          return { receiptVoucherId: l.receiptVoucherId, receiptLineId: l.receiptLineId, batchNo, qty: l.qty };
        }));
        await applyPacking(v, vLines, resolved);
      }
      if (v.type === "disbursement") await applyDisbursement(v, vLines);
      await enqueue("vouchers", v.id, "upsert", { ...v, status: "posted" });
      await db.audit.put({
        id: uid("au-"), at: Date.now(), userId: currentUser.id, action: "post",
        entity: "vouchers", entityId: v.id, detail: `post draft ${v.type} ${v.number}`,
      });
      refreshHot();
      setMsg(t("msg_posted"));
      await loadDrafts();
    } catch {
      setMsg(t("msg_error"));
    } finally {
      setSaving(false);
    }
  };

  /** Build + persist an edit of the voucher currently open in the form. */
  const saveEdit = async (v: Voucher, asDraft: boolean) => {
    const check = await canModifyVoucher(v);
    if (!check.ok) { setMsg(check.reason ?? t("msg_error")); return; }
    const vLines: VoucherLine[] = lines
      .filter((l) => l.itemId && Number(l.qty) > 0)
      .map((l, i) => {
        const prev = editingLines[i];
        return {
          id: prev?.id ?? uid("vl-"), voucherId: v.id, itemId: l.itemId, size: l.size,
          packageType: l.packageType, qty: Number(l.qty), unitCost: Number(l.unitCost) || undefined,
          extraUnitCost: Number(l.extraUnitCost) || undefined, unitSalePrice: Number(l.unitSalePrice) || undefined,
          batchNo: l.batchNo || batchNo || undefined,
        };
      });
    if (vLines.length === 0) { setMsg(t("msg_error")); return; }

    // Packing links: auto-link when the box is ticked, otherwise keep what the
    // user chose (re-resolved against the DB so it is never stale).
    let effectiveLinks = links;
    if (type === "packing" && autoLinkUnpacked) {
      const auto = await runAutoLink(lines, true);
      if (auto.length > 0) effectiveLinks = auto;
    }

    if (type === "packing") {
      const plinksForCheck: PackingReceiptLink[] = effectiveLinks.map((l) => ({
        id: uid("lk-"), packingVoucherId: v.id, receiptVoucherId: l.receiptVoucherId,
        receiptLineId: l.receiptLineId, qty: l.qty, key: l.key,
      }));
      const receiptIds = [...new Set(plinksForCheck.map((l) => l.receiptVoucherId))];
      const receiptLines: VoucherLine[] = [];
      for (const rid of receiptIds) {
        receiptLines.push(...(await db.voucherLines.where("voucherId").equals(rid).toArray()));
      }
      const ok = await validatePackingLinks(receiptLines, plinksForCheck);
      if (!ok.ok) { setMsg(ok.errors[0] ?? t("msg_error")); return; }
    }

    const next: Voucher = {
      ...v,
      date, status: asDraft ? "draft" : "posted",
      partyId: partyId || undefined, warehouseId: warehouseId || undefined, location,
      batchNo: batchNo || undefined, outBatchNo: outBatchNo || undefined,
      invoiceNo: invoiceNo || undefined, source: source || undefined, notes: notes || undefined,
      lossQty: type === "packing" ? lossQty : undefined,
      packingCost: type === "packing" ? packingCost : undefined,
      laborCost: type === "packing" ? laborCost : undefined,
      transportCost: type === "packing" ? transportCost : undefined,
      updatedAt: Date.now(),
    };
    const plinks: PackingReceiptLink[] = type === "packing"
      ? effectiveLinks.map((l) => ({
        id: uid("lk-"), packingVoucherId: v.id, receiptVoucherId: l.receiptVoucherId,
        receiptLineId: l.receiptLineId, qty: l.qty, key: l.key,
      }))
      : [];

    await editVoucher({ voucher: next, lines: vLines, links: plinks }, currentUser?.id ?? "system");
    await refreshHot();
    setMsg(t("entry_updated"));
    setEditing(null);
    setEditingLines([]);
    resetForm();
    await loadDrafts();
  };

  const save = async (asDraft: boolean) => {
    if (!currentUser) return;
    if (!can(currentUser.role, "entry")) { setMsg(t("msg_error")); return; }
    setSaving(true);
    try {
      if (editing) {
        try {
          await saveEdit(editing, asDraft);
        } catch (e) {
          setMsg(e instanceof VoucherEditError ? e.message : t("msg_error"));
        }
        return;
      }
      const number = await nextNumber(type);
      const voucher: Voucher = {
        id: uid("v-"), type, number, date, status: asDraft ? "draft" : "posted",
        partyId: partyId || undefined, warehouseId: warehouseId || undefined, location,
        batchNo: batchNo || undefined, outBatchNo: outBatchNo || undefined,
        invoiceNo: invoiceNo || undefined, source: source || undefined, notes: notes || undefined,
        lossQty: type === "packing" ? lossQty : undefined,
        packingCost: type === "packing" ? packingCost : undefined,
        laborCost: type === "packing" ? laborCost : undefined,
        transportCost: type === "packing" ? transportCost : undefined,
        createdBy: currentUser.id, createdAt: Date.now(), updatedAt: Date.now(),
      };
      const check = await canModifyVoucher(voucher);
      if (!check.ok) { setMsg(check.reason ?? t("msg_error")); setSaving(false); return; }

      const vLines: VoucherLine[] = lines
        .filter((l) => l.itemId && l.qty > 0)
        .map((l) => ({
          id: uid("vl-"), voucherId: voucher.id, itemId: l.itemId, size: l.size,
          packageType: l.packageType, qty: Number(l.qty), unitCost: Number(l.unitCost) || undefined,
          extraUnitCost: Number(l.extraUnitCost) || undefined, unitSalePrice: Number(l.unitSalePrice) || undefined,
          batchNo: l.batchNo || batchNo || undefined,
        }));
      if (vLines.length === 0) { setMsg(t("msg_error")); setSaving(false); return; }

      // «مربع صغير»: when ticked, link the un-packed / partly packed receipt
      // lines automatically (by inventory key, FIFO) instead of using the
      // manual selection; otherwise keep whatever the user picked.
      let effectiveLinks = links;
      if (type === "packing" && autoLinkUnpacked) {
        const auto = await runAutoLink(lines, true);
        if (auto.length > 0) {
          effectiveLinks = auto;
          setLinks(auto);
        }
      }

      if (type === "packing") {
        const plinksForCheck: PackingReceiptLink[] = effectiveLinks.map((l) => ({
          id: uid("lk-"), packingVoucherId: voucher.id, receiptVoucherId: l.receiptVoucherId,
          receiptLineId: l.receiptLineId, qty: l.qty, key: l.key,
        }));
        const receiptIds = [...new Set(plinksForCheck.map((l) => l.receiptVoucherId))];
        const receiptLines: VoucherLine[] = [];
        for (const rid of receiptIds) {
          receiptLines.push(...(await db.voucherLines.where("voucherId").equals(rid).toArray()));
        }
        const v = await validatePackingLinks(receiptLines, plinksForCheck);
        if (!v.ok) { setMsg(v.errors[0] ?? t("msg_error")); setSaving(false); return; }
      }

      await db.vouchers.put(voucher);
      await db.voucherLines.bulkPut(vLines);
      if (type === "packing") {
        const plinks: PackingReceiptLink[] = effectiveLinks.map((l) => ({
          id: uid("lk-"), packingVoucherId: voucher.id, receiptVoucherId: l.receiptVoucherId,
          receiptLineId: l.receiptLineId, qty: l.qty, key: l.key,
        }));
        await db.packingLinks.bulkPut(plinks);
      }

      if (!asDraft) {
        if (type === "receipt") await applyReceipt(voucher, vLines);
        if (type === "packing") await applyPacking(voucher, vLines, effectiveLinks);
        if (type === "disbursement") await applyDisbursement(voucher, vLines);
      }
      await enqueue("vouchers", voucher.id, "upsert", voucher);
      await db.audit.put({
        id: uid("au-"), at: Date.now(), userId: currentUser.id,
        action: asDraft ? "draft" : "post", entity: "vouchers", entityId: voucher.id,
        detail: `${type} ${number}`,
      });
      refreshHot();
      setMsg(asDraft ? t("draft") : t("msg_posted"));
      resetForm();
      await loadDrafts();
    } catch (e) {
      setMsg(t("msg_error"));
    } finally {
      setSaving(false);
    }
  };

  // Share a text summary of the voucher being entered (works on every screen
  // via the OS share sheet on Android and the Web Share API in browsers).
  const shareDraft = async () => {
    const itemName = (id: string) => items.find((i) => i.id === id)?.name ?? id;
    const head = `${type === "receipt" ? t("entry_receipt") : type === "packing" ? t("entry_packing") : t("entry_disbursement")} — ${date}`;
    const body = lines
      .filter((l) => l.itemId && Number(l.qty) > 0)
      .map((l) => `• ${itemName(l.itemId)} · ${l.size} · ${l.packageType} · ${num(l.qty, locale)} kg`)
      .join("\n");
    const linksText = type === "packing" && links.length > 0
      ? `\n${t("entry_linkReceipts")}:\n` + links.map((l) => `• ${l.batchNo} — ${num(l.qty, locale)} kg`).join("\n")
      : "";
    return shareText(`${head}\n${body}${linksText}\n${t("entry_qty")}: ${num(totalQty, locale)} kg`, { title: head, dialogTitle: head });
  };

  const suppliers = parties.filter((p) => p.kind === "supplier");
  const customers = parties.filter((p) => p.kind === "customer");

  return (
    <div className="space-y-4">
      <h1 className="flex items-center gap-2 text-lg font-bold text-slate-800 dark:text-slate-100">
        <IconClipboardList size={18} className="text-teal-500" />
        {t("entry_title")}
      </h1>
      <Tabs
        active={type}
        onChange={(id) => {
          if (editing) { setMsg(t("entry_typeLocked")); return; }
          setType(id as VoucherType);
        }}
        tabs={[
          { id: "receipt", label: t("entry_receipt"), icon: <IconReceipt size={14} /> },
          { id: "packing", label: t("entry_packing"), icon: <IconPackagePlus size={14} /> },
          { id: "disbursement", label: t("entry_disbursement"), icon: <IconTruck size={14} /> },
        ]}
      />

      {editing && (
        <Card className="animate-enter border-amber-500/40 bg-amber-500/5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <IconPencil size={15} className="text-amber-500" />
            <span className="font-bold text-slate-700 dark:text-slate-100">
              {t("entry_editing")}: {editing.number}
            </span>
            <Badge tone={editing.status === "posted" ? "ok" : "warn"}>{t(editing.status)}</Badge>
            <span className="text-slate-500 dark:text-slate-400">{t("entry_editingHint")}</span>
            <Btn variant="ghost" size="sm" className="ms-auto" icon={<IconX />} onClick={stopEdit} disabled={saving}>
              {t("entry_cancelEdit")}
            </Btn>
          </div>
        </Card>
      )}

      <Card>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Field label={t("entry_date")}><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label={type === "receipt" ? t("entry_supplier") : t("entry_beneficiary")}>
            <Select value={partyId} onChange={(e) => setPartyId(e.target.value)}>
              <option value="">—</option>
              {(type === "receipt" ? suppliers : customers).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
          <Field label={t("entry_warehouse")}>
            <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          </Field>
          <Field label={t("entry_location")}><Input value={location} onChange={(e) => setLocation(e.target.value)} /></Field>
          {type === "receipt" && (
            <>
              <Field label={t("entry_source")}><Input value={source} onChange={(e) => setSource(e.target.value)} /></Field>
              <Field label={t("entry_batch")}><Input value={batchNo} onChange={(e) => setBatchNo(e.target.value)} /></Field>
              <Field label={t("entry_invoiceNo")}><Input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} /></Field>
            </>
          )}
          {type === "packing" && (
            <>
              <Field label={t("entry_outBatch")}><Input value={outBatchNo} onChange={(e) => setOutBatchNo(e.target.value)} /></Field>
              <Field label={t("entry_lossQty")}><Input type="number" value={lossQty} onChange={(e) => setLossQty(Number(e.target.value))} /></Field>
              <Field label={t("entry_packingCost")}><Input type="number" value={packingCost} onChange={(e) => setPackingCost(Number(e.target.value))} /></Field>
              <Field label={t("entry_laborCost")}><Input type="number" value={laborCost} onChange={(e) => setLaborCost(Number(e.target.value))} /></Field>
              <Field label={t("entry_transportCost")}><Input type="number" value={transportCost} onChange={(e) => setTransportCost(Number(e.target.value))} /></Field>
            </>
          )}
          <Field label={t("entry_notes")}><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        </div>
      </Card>

      <Card>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100">{t("entry_item")}</h2>
          <Btn variant="ghost" size="sm" icon={<IconPlus />} onClick={() => setLines((ls) => [...ls, blankLine()])}>{t("add")}</Btn>
        </div>
        <div className="space-y-2">
          {lines.map((l, idx) => (
            <div key={idx} className="animate-enter-up grid grid-cols-2 gap-2 rounded-xl bg-slate-100 p-2 transition-colors hover:bg-slate-100/70 sm:grid-cols-4 dark:bg-slate-800/50">
              <Field label={t("entry_item")}>
                <div className="flex gap-1">
                  <Select value={l.itemId} onChange={(e) => updateLine(idx, { itemId: e.target.value })} className="min-w-0 flex-1">
                    <option value="">—</option>
                    {items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.code})</option>)}
                  </Select>
                  <button
                    type="button" onClick={() => setScanIdx(idx)} title={t("summary_scan")} aria-label={t("summary_scan")}
                    className="flex w-9 shrink-0 items-center justify-center rounded-lg bg-teal-600/15 text-teal-600 transition-colors hover:bg-teal-600/25 dark:text-teal-300"
                  >
                    <IconScan size={16} />
                  </button>
                </div>
              </Field>
              <Field label={t("entry_size")}>
                <Select value={l.size} onChange={(e) => updateLine(idx, { size: e.target.value })}>
                  <option value="">—</option>
                  {sizes.map((s) => <option key={s.id} value={s.label}>{s.label}</option>)}
                </Select>
              </Field>
              <Field label={t("entry_package")}>
                <Select value={l.packageType} onChange={(e) => updateLine(idx, { packageType: e.target.value })}>
                  <option value="">—</option>
                  {packages.map((p) => <option key={p.id} value={p.label}>{p.label}</option>)}
                </Select>
              </Field>
              <Field label={t("entry_qty")}><Input type="number" value={l.qty} onChange={(e) => updateLine(idx, { qty: Number(e.target.value) })} /></Field>
              <Field label={t("entry_unitCost")}><Input type="number" value={l.unitCost} onChange={(e) => updateLine(idx, { unitCost: Number(e.target.value) })} /></Field>
              <Field label={t("entry_extraCost")}><Input type="number" value={l.extraUnitCost} onChange={(e) => updateLine(idx, { extraUnitCost: Number(e.target.value) })} /></Field>
              {type === "disbursement" && (
                <Field label={t("entry_salePrice")}><Input type="number" value={l.unitSalePrice} onChange={(e) => updateLine(idx, { unitSalePrice: Number(e.target.value) })} /></Field>
              )}
              <Field label={t("entry_batch")}><Input value={l.batchNo} onChange={(e) => updateLine(idx, { batchNo: e.target.value })} /></Field>
            </div>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-400">
          <span>{t("entry_qty")}: <b className="text-slate-700 dark:text-slate-200">{num(totalQty, locale)} kg</b></span>
          <span>{t("entry_unitCost")}: <b className="text-slate-700 dark:text-slate-200">{num(totalCost, locale)}</b></span>
        </div>
      </Card>

      {type === "packing" && (
        <Card>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100">{t("entry_linkReceipts")}</h2>
            <div className="flex gap-2">
              <Btn variant="teal" size="sm" icon={<IconRefresh />} onClick={autoFifo}>{t("entry_autoFifo")}</Btn>
              <Btn variant="ghost" size="sm" icon={<IconX />} onClick={() => { setLinks([]); setAutoLinkUnpacked(false); setAutoLinkMsg(""); }}>{t("entry_clearLinks")}</Btn>
            </div>
          </div>
          {/* «مربع صغير»: auto-link the un-packed / partly packed receipts by key */}
          <label
            className={`mb-2 flex cursor-pointer items-start gap-2 rounded-xl border p-2 text-xs transition-colors ${
              autoLinkUnpacked
                ? "border-teal-500/50 bg-teal-500/10"
                : "border-slate-200 bg-slate-50 dark:border-slate-700/60 dark:bg-slate-800/40"
            }`}
            title={t("entry_autoLinkHint")}
          >
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 shrink-0 accent-teal-600"
              checked={autoLinkUnpacked}
              onChange={(e) => { void toggleAutoLink(e.target.checked); }}
            />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-100">
                <IconSquareCheck size={13} className={autoLinkUnpacked ? "text-teal-500" : "text-slate-400"} />
                {t("entry_autoLinkUnpacked")}
              </span>
              <span className="mt-0.5 block text-[11px] text-slate-500">
                {autoLinkMsg || t("entry_autoLinkHint")}
                {totalUnpacked > 0 && ` · ${t("entry_unpackedRemaining")}: ${num(totalUnpacked, locale)} kg`}
              </span>
            </span>
          </label>
          {links.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {links.map((l) => (
                <Badge key={l.receiptLineId} tone="ok">
                  {l.batchNo} · {num(l.qty, locale)} kg
                  <button className="ms-1 inline-flex" aria-label="remove" onClick={() => setLinks((ls) => ls.filter((x) => x.receiptLineId !== l.receiptLineId))}><IconX size={12} /></button>
                </Badge>
              ))}
            </div>
          )}
          <p className="mb-1 text-[11px] text-slate-500">{t("entry_receiptMatch")}</p>
          <div className="scrollbar-thin max-h-40 space-y-1 overflow-y-auto">
            {openReceipts.length === 0 && <Empty text={t("empty")} icon={<IconReceipt size={20} />} />}
            {openReceipts.map(({ voucher, line }) => {
              const u = unpackedByLine.get(line.id);
              const remaining = u ? u.remaining : line.qty;
              const linked = links.some((x) => x.receiptLineId === line.id);
              return (
                <button
                  key={line.id}
                  onClick={() => addLink(voucher, line)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors ${
                    linked
                      ? "bg-teal-500/15 text-teal-700 dark:text-teal-300"
                      : remaining > 0
                        ? "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800/50 dark:text-slate-300 dark:hover:bg-slate-700/60"
                        : "bg-slate-100/60 text-slate-400 dark:bg-slate-800/30"
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate text-start">
                    {voucher.number} · {line.batchNo ?? "—"} · {line.size} · {line.packageType}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {u && remaining < line.qty - 1e-9
                      ? <>{t("entry_unpackedRemaining")}: <b>{num(remaining, locale)}</b> / {num(line.qty, locale)} kg</>
                      : <>{num(remaining, locale)} kg</>}
                  </span>
                </button>
              );
            })}
          </div>
        </Card>
      )}

      {history.length > 0 && (
        <Card>
          <h2 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-slate-800 dark:text-slate-100">
            <IconHistory size={15} className="text-teal-500" />{t("entry_history")}
            <span className="text-[11px] font-normal text-slate-400">({num(history.length, locale)})</span>
            <button
              type="button"
              onClick={() => setHistoryAll((x) => !x)}
              className="ms-auto text-[11px] font-semibold text-teal-600 hover:underline dark:text-teal-400"
            >
              {historyAll ? t("entry_historyLatest") : t("entry_historyAll")}
            </button>
          </h2>
          <div className="scrollbar-thin max-h-96 space-y-1 overflow-y-auto">
            {history.map((v) => {
              const isDraft = v.status === "draft";
              const isPosted = v.status === "posted";
              const isEditing = editing?.id === v.id;
              return (
                <div
                  key={v.id}
                  className={`flex flex-wrap items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors ${
                    isEditing ? "bg-amber-500/15 dark:bg-amber-500/10" : "bg-slate-100 hover:bg-slate-200/70 dark:bg-slate-800/50 dark:hover:bg-slate-800"
                  }`}
                >
                  <span className="font-semibold text-slate-700 dark:text-slate-200">{v.number}</span>
                  <span className="text-slate-500">{v.date}</span>
                  <span className="tabular-nums text-slate-500">{kg(qtyByVoucher[v.id] ?? 0, locale)}</span>
                  <Badge tone={isPosted ? "ok" : isDraft ? "warn" : "bad"}>{t(v.status)}</Badge>
                  <span className="ms-auto flex flex-wrap items-center gap-1.5">
                    {isDraft && (
                      <Btn variant="teal" size="sm" icon={<IconCheckCheck />} onClick={() => postDraft(v)} disabled={saving || listBusy === v.id}>{t("post")}</Btn>
                    )}
                    {(isDraft || (isPosted && can(currentUser?.role, "post"))) && (
                      <Btn variant="ghost" size="sm" icon={<IconPencil />} onClick={() => void startEdit(v)} disabled={saving || listBusy === v.id}>{t("edit")}</Btn>
                    )}
                    {isPosted && can(currentUser?.role, "post") && (
                      <Btn variant="ghost" size="sm" icon={<IconX />} onClick={() => void cancelOrDelete(v)} disabled={saving || listBusy === v.id}>{t("entry_cancelVoucher")}</Btn>
                    )}
                    {isDraft && (
                      <Btn variant="ghost" size="sm" icon={<IconTrash />} onClick={() => void cancelOrDelete(v)} disabled={saving || listBusy === v.id}>{t("entry_deleteDraft")}</Btn>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        </Card>
      )}
      {history.length === 0 && !editing && (
        <Card>
          <Empty text={t("entry_noHistory")} icon={<IconHistory size={20} />} />
        </Card>
      )}

      <ScanModal
        open={scanIdx !== null}
        onClose={() => setScanIdx(null)}
        onDetected={(code) => {
          // Match by barcode or SKU; if nothing matches, keep focus on the row
          // and show a hint so the user can pick manually.
          const hit = items.find((i) => (i.barcode ?? "") === code) ?? items.find((i) => i.code.toLowerCase() === code.toLowerCase())
            ?? items.find((i) => (i.barcode ?? "").includes(code) || code.includes(i.code));
          if (hit && scanIdx !== null) updateLine(scanIdx, { itemId: hit.id });
          else setMsg(`${t("scan_none")}: ${code}`);
        }}
      />

      <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center gap-2 rounded-xl border-t border-slate-200/80 bg-white/90 px-1 py-2 backdrop-blur dark:border-slate-700/60 dark:bg-slate-950/80">
        <Btn icon={<IconSave />} loading={saving} onClick={() => save(false)}>
          {editing ? `${t("save")} · ${t("entry_editing")}` : `${t("save")} · ${t("posted")}`}
        </Btn>
        <Btn variant="ghost" icon={<IconFilePen />} disabled={saving} onClick={() => save(true)}>{t("draft")}</Btn>
        {editing && (
          <Btn variant="ghost" icon={<IconX />} disabled={saving} onClick={stopEdit}>{t("entry_cancelEdit")}</Btn>
        )}
        <ShareButton variant="ghost" action={shareDraft} />
        {msg && <Toast tone={msg === t("msg_error") ? "err" : "ok"}>{msg}</Toast>}
      </div>
    </div>
  );
}
