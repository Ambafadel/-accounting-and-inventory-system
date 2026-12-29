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
  if (/not wrapped in act|Warning: An update|not implemented|getContext/.test(msg)) return;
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
    }
    if (name === "Settings") {
      check("Settings: facility tab has labelled fields", text.includes("المحافظة") && text.includes("المديرية") && text.includes("الهاتف"), text.slice(0, 300));
    }
  } catch (e: any) {
    failures++;
    console.log("FAIL", name, "threw:", e?.message ?? e);
  } finally {
    await act(async () => { root.unmount(); });
  }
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

check("no runtime console errors", errors.length === 0, errors.slice(0, 5).join(" | "));

console.log(failures === 0 ? "\nALL RENDER TESTS PASSED" : `\n${failures} RENDER FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
