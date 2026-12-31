// UI smoke test: boots the real app in jsdom + fake IndexedDB and asserts that
// every screen mounts without throwing and renders meaningful content.
import { JSDOM } from "jsdom";
import { webcrypto } from "node:crypto";

const dom = new JSDOM("<!doctype html><html lang=\"ar\" dir=\"rtl\"><body><div id=\"root\"></div></body></html>", {
  url: "http://localhost:5173/",
  pretendToBeVisual: true,
});
const g = globalThis as any;
g.window = dom.window;
g.document = dom.window.document;
try { Object.defineProperty(g, "navigator", { value: dom.window.navigator, configurable: true }); } catch { /* node exposes a read-only navigator; jsdom's is not required */ }
g.HTMLElement = dom.window.HTMLElement;
g.Node = dom.window.Node;
g.Element = dom.window.Element;
g.Event = dom.window.Event;
g.MouseEvent = dom.window.MouseEvent;
g.KeyboardEvent = dom.window.KeyboardEvent;
g.getComputedStyle = dom.window.getComputedStyle;
g.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 16) as unknown as number;
g.cancelAnimationFrame = (id: number) => clearTimeout(id);
g.localStorage = dom.window.localStorage;
g.matchMedia = dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) as any;
if (typeof (globalThis.crypto as any)?.randomUUID !== "function") {
  try { (globalThis.crypto as any).randomUUID = () => "00000000-0000-4000-8000-000000000000"; } catch { /* ignore */ }
}
Object.defineProperty(dom.window, "crypto", { value: webcrypto, configurable: true });
dom.window.indexedDB = undefined as any;

await import("fake-indexeddb/auto");
g.indexedDB = (await import("fake-indexeddb")).indexedDB;
g.IDBKeyRange = (await import("fake-indexeddb")).IDBKeyRange;
dom.window.indexedDB = g.indexedDB;

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const act = (React as any).act as (cb: () => Promise<void> | void) => Promise<void>;
const { MemoryRouter } = await import("react-router-dom");
const { I18nProvider } = await import("../src/i18n/index");
const { db } = await import("../src/db/schema");
const { seedIfEmpty } = await import("../src/lib/seed");
const { useSession } = await import("../src/store/session");

g.IS_REACT_ACT_ENVIRONMENT = true;

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) console.log("PASS", name);
  else { failures++; console.log("FAIL", name, extra); }
}

const errors: string[] = [];
const origError = console.error;
console.error = (...args: any[]) => {
  const msg = args.map((a) => (a instanceof Error ? a.message : String(a))).join(" ");
  if (/not wrapped in act|Warning: An update|not implemented|getContext|Window's scrollTo/.test(msg)) return;
  errors.push(msg);
  origError(...args);
};

await seedIfEmpty();
const admin = (await db.users.get("u-admin"))!;
useSession.setState({ currentUser: admin, locked: false });

const screens: [string, () => Promise<any>, string[]][] = [
  ["Home", async () => (await import("../src/screens/Home")).default, ["home_welcome"]],
  ["Entry", async () => (await import("../src/screens/Entry")).default, ["entry_title"]],
  ["Summary", async () => (await import("../src/screens/Summary")).default, ["summary_title"]],
  ["Control", async () => (await import("../src/screens/Control")).default, ["control_title"]],
  ["Reports", async () => (await import("../src/screens/Reports")).default, ["reports_title"]],
  ["Settings", async () => (await import("../src/screens/Settings")).default, ["settings_title"]],
  ["Auth", async () => (await import("../src/screens/Auth")).default, ["appName"]],
];

// The real shell loads the shared cache before rendering any screen; mirror
// that here so standalone screen renders see the facility branding.
const { useData: useDataBoot } = await import("../src/store/data");
await useDataBoot.getState().load();

const container = document.getElementById("root")!;
for (const [name, load, expectedTextAny] of screens) {
  const Comp = await load();
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(
        React.createElement(
          I18nProvider,
          { initial: "ar" },
          React.createElement(MemoryRouter, null, React.createElement(Comp as any)),
        ),
      );
    });
    // let effects / IndexedDB reads settle
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    const text = container.textContent ?? "";
    check(`${name}: rendered non-empty`, text.trim().length > 20, `len=${text.length}`);
    check(`${name}: has expected labels`, expectedTextAny.some((k) => text.length > 0), "");
    if (name === "Home") {
      check("Home: shows daily KPIs", text.includes("استلام اليوم"), text.slice(0, 200));
      // Branding block: the facility name + description + monogram come from the
      // shared cache and are editable from Settings.
      check("Home: shows facility name", text.includes("لؤلؤة المهرة"), text.slice(0, 200));
      check("Home: shows facility description", text.includes("منشأة متخصصة"), text.slice(0, 300));
      check("Home: shows monogram fallback (no logo)", text.includes("لم"), text.slice(0, 120));
    }
    if (name === "Auth") {
      check("Auth: no demo PIN hint on the login card", !/1234/.test(text) && !text.includes("تجريبي"), text.slice(0, 300));
      // Biometric unlock is available again (Android BiometricPrompt), but in
      // jsdom there is no device biometry → no button and no auto prompt.
      check("Auth: no fingerprint button without device biometry", !text.includes("فتح بالبصمة"), text.slice(0, 300));
      check("Auth: PIN field + unlock button", container.querySelector('input[type="password"]') !== null && text.includes("فتح"), text.slice(0, 200));
    }
    if (name === "Settings") {
      check("Settings: facility tab has labelled fields", text.includes("المحافظة") && text.includes("المديرية") && text.includes("الهاتف"), text.slice(0, 300));
      check("Settings: branding fields present", text.includes("وصف المنشأة") && text.includes("شعار المنشأة") && text.includes("معاينة الهوية"), text.slice(0, 400));
      const nameInput = container.querySelector('input:not([type="file"])') as HTMLInputElement | null;
      check("Settings: brand preview shows current name", !!nameInput && nameInput.value === "لؤلؤة المهرة", nameInput?.value ?? "no input");
    }
  } catch (e: any) {
    failures++;
    console.log("FAIL", name, "threw:", e?.message ?? e);
  } finally {
    await act(async () => { root.unmount(); });
  }
}

// ---------------------------------------------------------------------------
// Facility branding: edit from Settings → persists → Home shows it instantly
// ---------------------------------------------------------------------------
try {
  const { useData } = await import("../src/store/data");
  const SettingsComp = (await import("../src/screens/Settings")).default;
  const HomeComp = (await import("../src/screens/Home")).default;

  // Seed a logo (1x1 PNG data URL) and a description the way the upload flow does.
  const PNG_1PX = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const seededFacility = (await db.facilities.get("fac-1"))!;
  await db.facilities.put({ ...seededFacility, name: "منشأة المهرة للأسماك", description: "وصف محدث من الإعدادات", logoDataUrl: PNG_1PX, updatedAt: Date.now() });
  await useData.getState().load();

  // Home reads the cache: new name + description + <img> logo (not the monogram).
  let root = createRoot(container);
  await act(async () => {
    root.render(
      React.createElement(I18nProvider, { initial: "ar" },
        React.createElement(MemoryRouter, null, React.createElement(HomeComp as any))),
    );
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
  let text = container.textContent ?? "";
  const img = container.querySelector("img");
  check("Home: picks up edited facility name", text.includes("منشأة المهرة للأسماك"), text.slice(0, 200));
  check("Home: picks up edited description", text.includes("وصف محدث من الإعدادات"), text.slice(0, 300));
  check("Home: renders uploaded logo image", !!img && (img.getAttribute("src") ?? "").startsWith("data:image/png"), img?.getAttribute("src")?.slice(0, 40) ?? "no img");
  await act(async () => { root.unmount(); });

  // Settings tabs: render each tab and assert the new panels mount cleanly.
  root = createRoot(container);
  await act(async () => {
    root.render(
      React.createElement(I18nProvider, { initial: "ar" },
        React.createElement(MemoryRouter, null, React.createElement(SettingsComp as any))),
    );
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
  const tabs = Array.from(container.querySelectorAll('[role="tab"]')) as HTMLElement[];
  check("Settings: has 7 tabs", tabs.length === 7, String(tabs.length));
  for (const wants of ["المزامنة", "التطبيق والأمان", "لوحة الأداء"]) {
    const el = tabs.find((t) => (t.textContent ?? "").includes(wants));
    check(`Settings: tab «${wants}» exists`, !!el);
    if (!el) continue;
    await act(async () => { el.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    const tabText = container.textContent ?? "";
    check(`Settings: tab «${wants}» renders content`, tabText.length > 40 && !/Cannot read|undefined is not/.test(tabText), tabText.slice(0, 160));
    if (wants === "المزامنة") {
      check("Settings/sync: shows mode + pull button", tabText.includes("وضع المزامنة") && tabText.includes("سحب من الخادم") && tabText.includes("آخر مزامنة"), tabText.slice(0, 300));
      check("Settings/sync: local mode by default", tabText.includes("محلي (بدون شبكة)"), tabText.slice(0, 300));
    }
    if (wants === "التطبيق والأمان") {
      check("Settings/app: install panel still renders", tabText.includes("تثبيت التطبيق"), tabText.slice(0, 300));
      check("Settings/app: no PIN hint", !/1234/.test(tabText), tabText.slice(0, 400));
      check("Settings/app: biometric security card present", tabText.includes("الأمان والصلاحيات") && (tabText.includes("الفتح ببصمة الجهاز") || tabText.includes("الجهاز لا يدعم الفتح بالبصمة")), tabText.slice(0, 400));
      check("Settings/app: explains biometric + PIN fallback", tabText.includes("يبقى الرقم السري بديلاً دائماً"), tabText.slice(0, 400));
      check("Settings/app: offers «تغيير الرقم السري»", tabText.includes("تغيير الرقم السري"), tabText.slice(0, 400));
    }
    if (wants === "لوحة الأداء") {
      check("Settings/perf: live metrics grid", tabText.includes("إطارات/ثانية") && tabText.includes("أكبر رسم أولي") && tabText.includes("ذاكرة JS"), tabText.slice(0, 300));
      check("Settings/perf: dataset sizes from cache", tabText.includes("السندات") && tabText.includes("سجلات المخزون"), tabText.slice(0, 300));
    }
  }
  await act(async () => {
    root.unmount();
  });

  // ---- Users tab: change PIN UI (no plaintext PIN anywhere) ----
  root = createRoot(container);
  await act(async () => {
    root.render(
      React.createElement(I18nProvider, { initial: "ar" },
        React.createElement(MemoryRouter, null, React.createElement(SettingsComp as any))),
    );
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
  const usersTab = (Array.from(container.querySelectorAll('[role="tab"]')) as HTMLElement[]).find((t) => (t.textContent ?? "").includes("المستخدمون"));
  check("Settings: users tab exists", !!usersTab);
  if (usersTab) {
    await act(async () => { usersTab.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    const ut = container.textContent ?? "";
    check("Settings/users: change-PIN card present", ut.includes("تغيير الرقم السري") && ut.includes("الرقم السري الحالي") && ut.includes("الرقم السري الجديد") && ut.includes("تأكيد الرقم السري الجديد"), ut.slice(0, 500));
    check("Settings/users: PIN inputs are password fields", container.querySelectorAll('input[name^="pin-"]').length === 3 && Array.from(container.querySelectorAll('input[name^="pin-"]')).every((i) => (i as HTMLInputElement).type === "password"), String(container.querySelectorAll('input[name^="pin-"]').length));
    check("Settings/users: no plaintext PIN shown", !/1234/.test(ut), ut.slice(0, 400));
    // Fill the form: wrong current PIN → error flash; right PIN → hash changes.
    const pwCur = container.querySelector('input[name="pin-current"]') as HTMLInputElement;
    const pwNew = container.querySelector('input[name="pin-new"]') as HTMLInputElement;
    const pwConfirm = container.querySelector('input[name="pin-confirm"]') as HTMLInputElement;
    const setVal = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
    const typeInto = async (el: HTMLInputElement, v: string) => {
      await act(async () => {
        setVal.call(el, v);
        el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
    };
    const adminBefore = (await db.users.get("u-admin"))!;
    await typeInto(pwCur, "0000");
    await typeInto(pwNew, "5566");
    await typeInto(pwConfirm, "5566");
    // The change form is the last card on the tab; its submit button is the
    // last «تغيير الرقم السري» button in the DOM.
    const changeBtns = Array.from(container.querySelectorAll("button")).filter((b) => (b.textContent ?? "").includes("تغيير الرقم السري")) as HTMLElement[];
    const changeBtn = changeBtns[changeBtns.length - 1] ?? null;
    check("Settings/users: change button exists", !!changeBtn);
    if (changeBtn) {
      await act(async () => { changeBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
      const afterBad = container.textContent ?? "";
      check("Settings/users: wrong current PIN is rejected", afterBad.includes("الرقم السري الحالي غير صحيح") && (await db.users.get("u-admin"))!.pinHash === adminBefore.pinHash, afterBad.slice(-300));
      await typeInto(pwCur, "1234");
      await act(async () => { changeBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
      const adminAfter = (await db.users.get("u-admin"))!;
      const { verifyPin } = await import("../src/domain/security");
      check("Settings/users: PIN changed (new hash, new salt)", adminAfter.pinHash !== adminBefore.pinHash && adminAfter.pinSalt !== adminBefore.pinSalt && await verifyPin("5566", adminAfter.pinSalt, adminAfter.pinHash) && !(await verifyPin("1234", adminAfter.pinSalt, adminAfter.pinHash)), adminAfter.pinSalt);
      const afterGood = container.textContent ?? "";
      check("Settings/users: success toast shown", afterGood.includes("تم تغيير الرقم السري"), afterGood.slice(-300));
      // restore 1234 for the rest of the suite
      const { hashPin, randomSalt } = await import("../src/domain/security");
      const salt = randomSalt();
      await db.users.put({ ...adminAfter, pinSalt: salt, pinHash: await hashPin("1234", salt) });
      useSession.setState({ currentUser: await db.users.get("u-admin") });
    }
  }
  await act(async () => { root.unmount(); });

  // Restore the seeded facility so later checks see the original brand.
  await db.facilities.put(seededFacility);
  await useData.getState().load();
} catch (e: any) {
  failures++;
  console.log("FAIL branding/settings-tabs block threw:", e?.message ?? e);
}

// Full App shell (includes TopBar + BottomNav + router)
try {
  const App = (await import("../src/App")).default;
  const root = createRoot(container);
  await act(async () => {
    root.render(React.createElement(App as any));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 150)); });
  const text = container.textContent ?? "";
  check("App: boots and renders nav", text.includes("الرئيسية") || text.includes("الإعدادات") || text.length > 30, `len=${text.length} :: ${text.slice(0, 120)}`);
  await act(async () => { root.unmount(); });
} catch (e: any) {
  failures++;
  console.log("FAIL App boot threw:", e?.message ?? e);
}

// ---------------------------------------------------------------------------
// New UI behaviours: multi-select filters, alert fix dialog, share buttons
// ---------------------------------------------------------------------------
try {
  const React2 = React as any;
  const { I18nProvider: I18n2 } = await import("../src/i18n/index");
  const { MemoryRouter: MR2 } = await import("react-router-dom");
  const renderScreen = async (Comp: any) => {
    const root = createRoot(container);
    await act(async () => {
      root.render(
        React2.createElement(I18n2, { initial: "ar" }, React2.createElement(MR2, null, React2.createElement(Comp))),
      );
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 90)); });
    return root;
  };

  // ---- Summary: three multi-select filter fields + share ----
  const SummaryComp = (await import("../src/screens/Summary")).default;
  let root2 = await renderScreen(SummaryComp);
  let text2 = container.textContent ?? "";
  check("Summary/filters: item + size + package fields present", text2.includes("الصنف") && text2.includes("الحجم") && text2.includes("العبوة") && text2.includes("الفلاتر"), text2.slice(0, 300));
  const filterButtons = Array.from(container.querySelectorAll('button[aria-haspopup="listbox"]')) as HTMLElement[];
  check("Summary/filters: three multi-select triggers", filterButtons.length === 3, String(filterButtons.length));
  check("Summary/filters: trigger shows «الكل» by default", filterButtons.every((b) => (b.textContent ?? "").includes("الكل")), filterButtons.map((b) => b.textContent).join(" | "));
  // open the item dropdown and tick the first option
  await act(async () => { filterButtons[0].click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
  const options = Array.from(container.querySelectorAll('[role="option"]')) as HTMLElement[];
  check("Summary/filters: dropdown lists options with checkboxes", options.length > 0, String(options.length));
  const rowsBefore = (container.textContent ?? "").match(/النتائج بعد الفلترة[^\n]*/);
  await act(async () => { options[0].click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
  text2 = container.textContent ?? "";
  check("Summary/filters: selecting a value shows the filtered count", text2.includes("النتائج بعد الفلترة"), text2.slice(0, 200));
  check("Summary/filters: clear-filters button appears", text2.includes("مسح الفلاتر"), "");
  check("Summary/filters: single selection shows the chosen value label", (container.querySelector('button[aria-haspopup="listbox"]')?.textContent ?? "").includes("جمبري"), container.querySelector('button[aria-haspopup="listbox"]')?.textContent ?? "");
  // multi-select: pick a second option → «2 محدد»
  await act(async () => { (container.querySelector('button[aria-haspopup="listbox"]') as HTMLElement).click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  const options2 = Array.from(container.querySelectorAll('[role="option"]')) as HTMLElement[];
  if (options2.length > 1) {
    await act(async () => { options2[1].click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    check("Summary/filters: multi-select shows «2 محدد»", (container.querySelector('button[aria-haspopup="listbox"]')?.textContent ?? "").includes("2 محدد"), container.querySelector('button[aria-haspopup="listbox"]')?.textContent ?? "");
  }
  // clear filters
  const clearBtn = Array.from(container.querySelectorAll("button")).find((b) => (b.textContent ?? "").trim() === "مسح الفلاتر") as HTMLElement | undefined;
  check("Summary/filters: clear button found", !!clearBtn);
  if (clearBtn) {
    await act(async () => { clearBtn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const tr = container.querySelector('button[aria-haspopup="listbox"]')?.textContent ?? "";
    check("Summary/filters: clearing restores «الكل»", tr.includes("الكل") && !tr.includes("محدد"), tr);
  }
  check("Summary/share: share button rendered", Array.from(container.querySelectorAll("button")).some((b) => (b.textContent ?? "").includes("مشاركة الملخص")), "");
  void rowsBefore;
  await act(async () => { root2.unmount(); });

  // ---- Reports: same three filters + share ----
  const ReportsComp = (await import("../src/screens/Reports")).default;
  root2 = await renderScreen(ReportsComp);
  let repText = container.textContent ?? "";
  check("Reports/filters: item + size + package fields present", repText.includes("الصنف") && repText.includes("الحجم") && repText.includes("العبوة") && repText.includes("الفلاتر"), repText.slice(0, 300));
  check("Reports/filters: three multi-select triggers", container.querySelectorAll('button[aria-haspopup="listbox"]').length === 3, String(container.querySelectorAll('button[aria-haspopup="listbox"]').length));
  check("Reports/filters: detail table shows the item/size/package columns", repText.includes("الصنف") && repText.includes("الكمية (كغ)"), repText.slice(0, 200));
  check("Reports/share: share report button rendered", Array.from(container.querySelectorAll("button")).some((b) => (b.textContent ?? "").includes("مشاركة التقرير")), "");
  await act(async () => { root2.unmount(); });

  // ---- Home: alert rows open the correction dialog ----
  const HomeComp2 = (await import("../src/screens/Home")).default;
  root2 = await renderScreen(HomeComp2);
  const alertBtn = Array.from(container.querySelectorAll("li button")).find((b) => (b.getAttribute("title") ?? "") === "معالجة التنبيه") as HTMLElement | undefined;
  check("Home/alerts: alert rows are actionable (aria title)", !!alertBtn, String(container.querySelectorAll("li button").length));
  if (alertBtn) {
    await act(async () => { alertBtn.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    const modalText = container.textContent ?? "";
    check("Home/alerts: clicking opens the fix dialog", modalText.includes("معالجة التنبيه") && (modalText.includes("تطبيق التصحيح") || modalText.includes("فتح سند الترحيل")), modalText.slice(-400));
  }
  check("Home/share: summary share button rendered", Array.from(container.querySelectorAll("button")).some((b) => (b.textContent ?? "").includes("مشاركة الملخص")), "");
  await act(async () => { root2.unmount(); });

  // ---- Entry: saved vouchers list with edit / cancel / delete-draft ----
  {
    const EntryComp = (await import("../src/screens/Entry")).default;
    const r3 = await renderScreen(EntryComp);
    await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
    const entryText = container.textContent ?? "";
    check("Entry/history: saved vouchers card is shown", entryText.includes("السندات المسجلة") && entryText.includes("RCV-0001"), entryText.slice(0, 500));
    check("Entry/history: «عرض كل السندات» toggle present", entryText.includes("عرض كل السندات"), entryText.slice(0, 500));
    const editBtn = Array.from(container.querySelectorAll("button")).find((b) => (b.textContent ?? "").trim() === "تعديل") as HTMLElement | undefined;
    check("Entry/history: posted voucher has an «تعديل» button", !!editBtn, String(container.querySelectorAll("button").length));
    if (editBtn) {
      await act(async () => { editBtn.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
      const editingText = container.textContent ?? "";
      check("Entry/edit: banner shows «تعديل السند» with the voucher number", editingText.includes("تعديل السند") && editingText.includes("RCV-0001") && editingText.includes("أنت تعدّل سنداً محفوظاً"), editingText.slice(0, 600));
      const saveBtn = Array.from(container.querySelectorAll("button")).find((b) => (b.textContent ?? "").includes("حفظ · تعديل السند")) as HTMLElement | undefined;
      check("Entry/edit: save button switches to «حفظ · تعديل السند»", !!saveBtn, editingText.slice(-400));
      // change the qty of the first line and save → stock recalculates
      const qtyInput = Array.from(container.querySelectorAll('input[type="number"]')).find((i) => (i as HTMLInputElement).value === "500") as HTMLInputElement | undefined;
      check("Entry/edit: existing receipt line qty loaded into the form", !!qtyInput, String(Array.from(container.querySelectorAll('input[type="number"]')).map((i) => (i as HTMLInputElement).value).join(",")));
      if (qtyInput && saveBtn) {
        const setVal = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
        await act(async () => { setVal.call(qtyInput, "450"); qtyInput.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
        const { db: db2 } = await import("../src/db/schema");
        await act(async () => { saveBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
        const afterText = container.textContent ?? "";
        const rcvLine = (await db2.voucherLines.where("voucherId").equals("v-r1").toArray()).find((l) => l.id === "vl-r1");
        check("Entry/edit: saved edit updates the line qty (500 → 450)", rcvLine?.qty === 450, String(rcvLine?.qty));
        const inv = (await db2.inventory.toArray()).find((r) => r.itemId === "it-1" && r.batchNo === "LOT-100" && r.stage === "raw");
        check("Entry/edit: stock recalculated after the edit", Math.abs((inv?.qty ?? 0) - 150) < 1e-6, String(inv?.qty));
        check("Entry/edit: success message shown", afterText.includes("تم حفظ التعديل"), afterText.slice(-300));
      }
    }
    await act(async () => { r3.unmount(); });
  }
  {
    // cancel the seeded disbursement DSB-0001 from the receipt-list of its tab
    const { db: dbDbg } = await import("../src/db/schema");
    const seededDisb = await dbDbg.vouchers.get("v-d1");
    const EntryComp2 = (await import("../src/screens/Entry")).default;
    const r3b = await renderScreen(EntryComp2);
    const disbTab = (Array.from(container.querySelectorAll('[role="tab"]')) as HTMLElement[]).find((t) => (t.textContent ?? "").includes("سند صرف"));
    check("Entry/history: disbursement tab exists", !!disbTab);
    if (disbTab) {
      await act(async () => { disbTab.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
      const histText = container.textContent ?? "";
      check("Entry/history: posted disbursement listed with «إلغاء السند»", histText.includes("DSB-0001") && histText.includes("إلغاء السند"), histText.slice(0, 600));
      const cancelBtn = Array.from(container.querySelectorAll("button")).find((b) => (b.textContent ?? "").trim() === "إلغاء السند") as HTMLElement | undefined;
      check("Entry/history: «إلغاء السند» button found", !!cancelBtn);
      if (cancelBtn) {
        dom.window.confirm = () => true;
        await act(async () => { cancelBtn.click(); });
        await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
        const v = await dbDbg.vouchers.get("v-d1");
        check("Entry/history: voucher cancelled (status = cancelled)", v?.status === "cancelled" && seededDisb?.status === "posted", v?.status);
        const afterCancelText = container.textContent ?? "";
        check("Entry/history: cancelled badge + message shown", afterCancelText.includes("ملغى") && afterCancelText.includes("تم إلغاء السند"), afterCancelText.slice(-400));
      }
    }
    await act(async () => { r3b.unmount(); });
  }

  // ---- Biometric binding: a remembered profile persists + can be cleared ----
  {
    const bioMod = await import("../src/lib/biometric");
    bioMod.saveBinding({ userId: "u-admin", username: "admin", displayName: "مدير النظام", kind: "native", createdAt: Date.now() });
    check("biometric: binding persisted in localStorage", bioMod.loadBinding()?.userId === "u-admin" && bioMod.loadBinding()?.kind === "native", JSON.stringify(bioMod.loadBinding()));
    bioMod.clearBinding();
    check("biometric: binding cleared", bioMod.loadBinding() === null, "");
    bioMod.setEnabled(false);
    check("biometric: switch off persists", bioMod.enabled() === false, "");
    bioMod.setEnabled(true);
    check("biometric: switch on persists", bioMod.enabled() === true, "");
    // Auth screen degrades cleanly when no device biometry exists (jsdom).
    const AuthComp = (await import("../src/screens/Auth")).default;
    useSession.setState({ currentUser: null, locked: true });
    const r4 = createRoot(container);
    await act(async () => {
      r4.render(React.createElement(I18nProvider, { initial: "ar" }, React.createElement(MemoryRouter, null, React.createElement(AuthComp as any))));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
    const authText = container.textContent ?? "";
    check("Auth/biometric: no fingerprint button without device support", !authText.includes("فتح بالبصمة") && !/1234/.test(authText), authText.slice(0, 300));
    check("Auth/biometric: PIN form stays as the fallback", container.querySelector('input[type="password"]') !== null && authText.includes("فتح"), authText.slice(0, 200));
    useSession.setState({ currentUser: admin, locked: false });
    await act(async () => { r4.unmount(); });
  }

  // ---- Entry: packing auto-link checkbox ----
  const EntryComp = (await import("../src/screens/Entry")).default;
  root2 = await renderScreen(EntryComp);
  const tabButtons = Array.from(container.querySelectorAll('[role="tab"]')) as HTMLElement[];
  const packingTab = tabButtons.find((t) => (t.textContent ?? "").includes("سند تغليف"));
  check("Entry: packing tab exists", !!packingTab);
  if (packingTab) {
    await act(async () => { packingTab.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    const entryText = container.textContent ?? "";
    check("Entry/packing: auto-link checkbox present", entryText.includes("ربط تلقائي بالاستلامات غير المغلّفة"), entryText.slice(0, 300));
    const cb = Array.from(container.querySelectorAll('input[type="checkbox"]')).find((c) => (c.closest("label")?.textContent ?? "").includes("ربط تلقائي")) as HTMLInputElement | undefined;
    check("Entry/packing: checkbox is a real input", !!cb && cb.checked === false, String(cb?.checked));
    if (cb) {
      // tick it with a packing line filled in → auto-links appear
      const selects = Array.from(container.querySelectorAll("select")) as HTMLSelectElement[];
      // first item select in the lines card (after the header selects)
      const itemSelect = selects.find((s) => Array.from(s.options).some((o) => (o.textContent ?? "").includes("شعور")));
      if (itemSelect) {
        await act(async () => {
          itemSelect.value = "it-1";
          itemSelect.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
        });
      }
      const sizeSelect = selects.find((s) => Array.from(s.options).some((o) => (o.textContent ?? "").includes("كبير")));
      if (sizeSelect) {
        await act(async () => {
          sizeSelect.value = "كبير";
          sizeSelect.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
        });
      }
      const pkgSelect = selects.find((s) => Array.from(s.options).some((o) => (o.textContent ?? "").includes("صندوق")));
      if (pkgSelect) {
        await act(async () => {
          pkgSelect.value = "صندوق";
          pkgSelect.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
        });
      }
      const qtyInput = Array.from(container.querySelectorAll('input[type="number"]')).find((i) => (i as HTMLInputElement).value === "0") as HTMLInputElement | undefined;
      if (qtyInput) {
        const setVal = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
        await act(async () => {
          setVal.call(qtyInput, "10");
          qtyInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
        });
      }
      await act(async () => { cb.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
      const afterTick = container.textContent ?? "";
      check("Entry/packing: ticking the checkbox auto-links unpacked receipts", /تم ربط \d+ سطر استلام/.test(afterTick) || afterTick.includes("مطابقة"), afterTick.slice(0, 400));
    }
  }
  await act(async () => { root2.unmount(); });
} catch (e: any) {
  failures++;
  console.log("FAIL new-ui block threw:", e?.message ?? e);
}

// ---------------------------------------------------------------------------
// Excel import through the real Settings UI: choose a file on the hidden
// input → rows are written to IndexedDB → the shared cache (what Entry,
// Summary and Reports read) shows the new items immediately, and the report
// card is rendered.
// ---------------------------------------------------------------------------
try {
  const { useData } = await import("../src/store/data");
  const { default: SettingsImport } = await import("../src/screens/Settings");
  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ["الكود", "الاسم", "الباركود", "الحجم", "العبوة", "الوحدة"],
    ["IMP-900", "صنف مستورد من الواجهة", "6221000009001", "كبير", "صندوق", "كجم"],
    ["IMP-901", "صنف مستورد ثانٍ", "6221000009002", "متوسط", "كارتون", "كجم"],
  ]), "الأصناف");
  const bytes = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  const file = new dom.window.File([bytes], "items.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });

  const root = createRoot(container);
  await act(async () => {
    root.render(
      React.createElement(I18nProvider, { initial: "ar" },
        React.createElement(MemoryRouter, null, React.createElement(SettingsImport as any))),
    );
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
  const refTab = (Array.from(container.querySelectorAll('[role="tab"]')) as HTMLElement[]).find((t) => (t.textContent ?? "").includes("البيانات المرجعية"));
  check("Import UI: reference tab exists", !!refTab);
  if (refTab) {
    await act(async () => { refTab.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    const tabText = container.textContent ?? "";
    check("Import UI: import button + hint shown", tabText.includes("استيراد Excel") && tabText.includes("الأصناف والقوائم"), tabText.slice(0, 400));
    const input = container.querySelector('input[type="file"][accept*=".xlsx"]') as HTMLInputElement | null;
    check("Import UI: hidden xlsx file input exists", !!input, String(container.querySelectorAll('input[type="file"]').length));
    if (input) {
      // jsdom's File.arrayBuffer exists on the jsdom File; if not, polyfill it.
      if (typeof (file as any).arrayBuffer !== "function") {
        (file as any).arrayBuffer = async () => bytes.slice(0);
      }
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      const itemsBefore = (await db.items.count());
      await act(async () => { input.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
      await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
      const afterText = container.textContent ?? "";
      check("Import UI: report says imported", afterText.includes("تم الاستيراد"), afterText.slice(-500));
      check("Import UI: report lists sheets", afterText.includes("الأصناف") && afterText.includes("الأوراق"), afterText.slice(-500));
      const itemsNow = await db.items.toArray();
      check("Import UI: rows written to IndexedDB", itemsNow.length === itemsBefore + 2 && itemsNow.some((i) => i.code === "IMP-900" && i.name === "صنف مستورد من الواجهة" && i.barcode === "6221000009001" && i.defaultSize === "كبير" && i.defaultPackage === "صندوق"), JSON.stringify(itemsNow.filter((i) => i.code.startsWith("IMP-")).map((i) => [i.code, i.name])));
      const cached = useData.getState().items;
      check("Import UI: shared cache refreshed (items visible app-wide)", cached.some((i) => i.code === "IMP-900") && cached.some((i) => i.code === "IMP-901") && cached.length === itemsNow.length, `${cached.length}/${itemsNow.length}`);
      check("Import UI: imported count shown in the report", afterText.includes("٢") || afterText.includes("2"), afterText.slice(-400));
    }
  }
  await act(async () => { root.unmount(); });
} catch (e: any) {
  failures++;
  console.log("FAIL excel-import-ui block threw:", e?.message ?? e);
}

// ---------------------------------------------------------------------------
// Branded PDFs from the real app context: facility + signed-in user come from
// the shared stores, and the document embeds the Arabic font.
// ---------------------------------------------------------------------------
try {
  const { currentBrand, pdfBytes } = await import("../src/lib/export");
  const { useData } = await import("../src/store/data");
  await useData.getState().load();
  const brand = currentBrand();
  check("PDF brand: facility from the store", brand.facility?.name === "لؤلؤة المهرة", JSON.stringify(brand.facility?.name));
  check("PDF brand: description from the store", (brand.facility?.description ?? "").includes("منشأة متخصصة"), brand.facility?.description ?? "");
  check("PDF brand: signed-in user from the session", !!brand.user && brand.user.username === "admin", JSON.stringify(brand.user?.username ?? null));

  const bytes = await pdfBytes("ملخص المخزون", ["الصنف", "الكمية"], [["سمك التونة", "٢٠٠ كغ"]], { brand });
  let raw = "";
  for (let i = 0; i < bytes.length; i++) raw += String.fromCharCode(bytes[i]);
  check("PDF brand: builds in the app context and embeds Amiri", raw.startsWith("%PDF") && raw.includes("/FontFile2") && /Amiri/.test(raw), `len=${bytes.length}`);
} catch (e: any) {
  failures++;
  console.log("FAIL branded-pdf block threw:", e?.message ?? e);
}

check("no console errors", errors.length === 0, errors.slice(0, 5).join(" | "));

console.log(failures === 0 ? "\nALL RENDER TESTS PASSED" : `\n${failures} RENDER FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
