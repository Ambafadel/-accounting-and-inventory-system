import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useI18n } from "@/i18n";
import { useSession, can } from "@/store/session";
import { db } from "@/db/schema";
import { uid, todayISO, num } from "@/lib/format";
import { computeFifoDraws, validatePackingLinks } from "@/domain/fifo";
import { applyReceipt, applyPacking, applyDisbursement } from "@/domain/balances";
import { canModifyVoucher } from "@/domain/closure";
import { enqueue } from "@/domain/sync";
import { rebuildDerived } from "@/domain/derived";
import { Card, Btn, Field, Input, Select, Tabs, Badge } from "@/components/ui";
import type { Item, Party, Voucher, VoucherLine, VoucherType, Warehouse, PackingReceiptLink } from "@/types";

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

  const [items, setItems] = useState<Item[]>([]);
  const [parties, setParties] = useState<Party[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [sizes, setSizes] = useState<{ id: string; label: string }[]>([]);
  const [packages, setPackages] = useState<{ id: string; label: string }[]>([]);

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
  const [links, setLinks] = useState<{ receiptVoucherId: string; receiptLineId: string; batchNo: string; qty: number }[]>([]);
  const [openReceipts, setOpenReceipts] = useState<{ voucher: Voucher; line: VoucherLine }[]>([]);
  const [msg, setMsg] = useState("");
  const [saving, setSaving] = useState(false);
  const [drafts, setDrafts] = useState<Voucher[]>([]);

  useEffect(() => {
    Promise.all([
      db.items.toArray(), db.parties.toArray(), db.warehouses.toArray(),
      db.sizes.toArray(), db.packages.toArray(),
    ]).then(([i, p, w, s, pk]) => {
      setItems(i); setParties(p); setWarehouses(w); setSizes(s); setPackages(pk);
      if (w[0]) { setWarehouseId(w[0].id); setLocation(w[0].location); }
    });
  }, []);

  const loadDrafts = async () => {
    const all = await db.vouchers.where("type").equals(type).toArray();
    setDrafts(all.filter((v) => v.status === "draft").sort((a, b) => b.createdAt - a.createdAt));
  };

  useEffect(() => { loadDrafts(); }, [type]);

  useEffect(() => {
    if (type !== "packing") return;
    (async () => {
      const vouchers = await db.vouchers.where("type").equals("receipt").toArray();
      const posted = vouchers.filter((v) => v.status === "posted");
      const out: { voucher: Voucher; line: VoucherLine }[] = [];
      for (const v of posted) {
        const ls = await db.voucherLines.where("voucherId").equals(v.id).toArray();
        ls.forEach((l) => out.push({ voucher: v, line: l }));
      }
      setOpenReceipts(out.slice(0, 20));
    })();
  }, [type]);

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
    setLinks(draws);
    setMsg(`${t("entry_autoFifo")}: ${draws.length} / 5`);
  };

  const addLink = (voucher: Voucher, line: VoucherLine) => {
    if (links.length >= 5) { setMsg("⚠ max 5"); return; }
    if (links.some((x) => x.receiptLineId === line.id)) return;
    setLinks((ls) => [...ls, { receiptVoucherId: voucher.id, receiptLineId: line.id, batchNo: line.batchNo ?? "", qty: line.qty }]);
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
        await applyPacking(
          v, vLines,
          links.map((l) => ({ receiptVoucherId: l.receiptVoucherId, receiptLineId: l.receiptLineId, batchNo: "", qty: l.qty })),
        );
      }
      if (v.type === "disbursement") await applyDisbursement(v, vLines);
      await enqueue("vouchers", v.id, "upsert", { ...v, status: "posted" });
      await db.audit.put({
        id: uid("au-"), at: Date.now(), userId: currentUser.id, action: "post",
        entity: "vouchers", entityId: v.id, detail: `post draft ${v.type} ${v.number}`,
      });
      await rebuildDerived();
      setMsg(t("msg_posted"));
      await loadDrafts();
    } catch {
      setMsg(t("msg_error"));
    } finally {
      setSaving(false);
    }
  };

  const save = async (asDraft: boolean) => {
    if (!currentUser) return;
    if (!can(currentUser.role, "entry")) { setMsg(t("msg_error")); return; }
    setSaving(true);
    try {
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

      if (type === "packing") {
        const plinksForCheck: PackingReceiptLink[] = links.map((l) => ({
          id: uid("lk-"), packingVoucherId: voucher.id, receiptVoucherId: l.receiptVoucherId,
          receiptLineId: l.receiptLineId, qty: l.qty,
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
        const plinks: PackingReceiptLink[] = links.map((l) => ({
          id: uid("lk-"), packingVoucherId: voucher.id, receiptVoucherId: l.receiptVoucherId,
          receiptLineId: l.receiptLineId, qty: l.qty,
        }));
        await db.packingLinks.bulkPut(plinks);
      }

      if (!asDraft) {
        if (type === "receipt") await applyReceipt(voucher, vLines);
        if (type === "packing") await applyPacking(voucher, vLines, links);
        if (type === "disbursement") await applyDisbursement(voucher, vLines);
      }
      await enqueue("vouchers", voucher.id, "upsert", voucher);
      await db.audit.put({
        id: uid("au-"), at: Date.now(), userId: currentUser.id,
        action: asDraft ? "draft" : "post", entity: "vouchers", entityId: voucher.id,
        detail: `${type} ${number}`,
      });
      await rebuildDerived();
      setMsg(asDraft ? t("draft") : t("msg_posted"));
      setLines([blankLine()]); setLinks([]); setNotes("");
      await loadDrafts();
    } catch (e) {
      setMsg(t("msg_error"));
    } finally {
      setSaving(false);
    }
  };

  const suppliers = parties.filter((p) => p.kind === "supplier");
  const customers = parties.filter((p) => p.kind === "customer");

  return (
    <div className="space-y-4">
      <h1 className="text-lg font-bold text-slate-800 dark:text-slate-100">{t("entry_title")}</h1>
      <Tabs
        active={type}
        onChange={(id) => setType(id as VoucherType)}
        tabs={[
          { id: "receipt", label: t("entry_receipt") },
          { id: "packing", label: t("entry_packing") },
          { id: "disbursement", label: t("entry_disbursement") },
        ]}
      />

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
          <Btn variant="ghost" onClick={() => setLines((ls) => [...ls, blankLine()])}>+ {t("add")}</Btn>
        </div>
        <div className="space-y-2">
          {lines.map((l, idx) => (
            <div key={idx} className="grid grid-cols-2 gap-2 rounded-xl bg-slate-800/50 p-2 sm:grid-cols-4 bg-slate-100 dark:bg-slate-800/50">
              <Field label={t("entry_item")}>
                <Select value={l.itemId} onChange={(e) => updateLine(idx, { itemId: e.target.value })}>
                  <option value="">—</option>
                  {items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.code})</option>)}
                </Select>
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
              <Btn variant="teal" onClick={autoFifo}>{t("entry_autoFifo")}</Btn>
              <Btn variant="ghost" onClick={() => setLinks([])}>{t("entry_clearLinks")}</Btn>
            </div>
          </div>
          {links.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {links.map((l) => (
                <Badge key={l.receiptLineId} tone="ok">
                  {l.batchNo} · {num(l.qty, locale)} kg
                  <button className="ms-1" onClick={() => setLinks((ls) => ls.filter((x) => x.receiptLineId !== l.receiptLineId))}>✕</button>
                </Badge>
              ))}
            </div>
          )}
          <p className="mb-1 text-[11px] text-slate-500">{t("entry_receiptMatch")}</p>
          <div className="max-h-40 space-y-1 overflow-y-auto">
            {openReceipts.map(({ voucher, line }) => (
              <button
                key={line.id}
                onClick={() => addLink(voucher, line)}
                className="flex w-full items-center justify-between rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-200 dark:bg-slate-800/50 dark:text-slate-300 dark:hover:bg-slate-700/60"
              >
                <span>{voucher.number} · {line.batchNo ?? "—"}</span>
                <span>{num(line.qty, locale)} kg</span>
              </button>
            ))}
          </div>
        </Card>
      )}

      {drafts.length > 0 && (
        <Card>
          <h2 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t("draft")} · {t("entry_docStatus")}</h2>
          <div className="space-y-1">
            {drafts.map((d) => (
              <div key={d.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs dark:bg-slate-800/50">
                <span className="font-semibold text-slate-700 dark:text-slate-200">{d.number}</span>
                <span className="text-slate-500">{d.date}</span>
                <Badge tone="warn">{t("draft")}</Badge>
                <Btn variant="teal" className="ms-auto" onClick={() => postDraft(d)} disabled={saving}>{t("post")}</Btn>
              </div>
            ))}
          </div>
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Btn onClick={() => save(false)} disabled={saving}>{t("save")} · {t("posted")}</Btn>
        <Btn variant="ghost" onClick={() => save(true)} disabled={saving}>{t("draft")}</Btn>
        {msg && <span className="text-xs text-teal-400">{msg}</span>}
      </div>
    </div>
  );
}
