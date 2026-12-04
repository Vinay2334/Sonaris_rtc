// Transcript history detail lives only in chrome.sidePanel: the subtitle
// overlay keeps its clock button and session-list menu, but never renders
// a session itself — a menu row click opens that session in the sidebar,
// which owns the list and the detail view with every option pinned to its
// sticky top bar.
// Plain node (node --test tests/); no chrome.* or DOM needed.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import vm from "node:vm";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

// In-overlay detail surface: class names, state fields, and namespace
// functions for rendering a session inside the subtitle window. The clock
// button, the list menu, the backend historyUrl helper, and the recording
// metadata comments stay — only in-overlay rendering must be gone.
const OVERLAY_DETAIL_MARKERS = [
  "history-detail",
  "historyDetail",
  "createHistoryDetail",
  "openHistoryDetailInOverlay",
  "closeHistoryDetail",
];

test("manifest enables the sidebar with history as its default page", () => {
  const manifest = JSON.parse(read("../manifest.json"));
  assert.ok(
    (manifest.permissions || []).includes("sidePanel"),
    "sidePanel permission is required to render history in the sidebar",
  );
  assert.ok(
    (manifest.permissions || []).includes("contextMenus"),
    "contextMenus permission is required for the guaranteed sidebar opener",
  );
  assert.equal(
    manifest.side_panel?.default_path,
    "sidebar.html",
    "side_panel.default_path must point at the history sidebar",
  );
});

test("subtitle overlay keeps the clock menu but never renders history", () => {
  assert.ok(
    existsSync(new URL("../src/caption-overlay/components/history.js", import.meta.url)),
    "the overlay history menu module must exist",
  );
  const historySrc = read("../src/caption-overlay/components/history.js");
  for (const fn of ["createHistoryMenu", "toggleHistoryMenu", "openHistoryDetail"]) {
    assert.ok(historySrc.includes(fn), `history.js must define ${fn}`);
  }
  assert.ok(
    historySrc.includes("sonaris-open-history"),
    "a menu row click must ask the worker to open the sidebar",
  );
  assert.ok(
    historySrc.includes("supabaseAuth?.load"),
    "menu fetches must re-read storage when the in-memory token lags it",
  );
  for (const file of [
    "../src/caption-overlay/components/subtitle-panel.js",
    "../src/caption-overlay/lib/state.js",
    "../src/caption-overlay/lib/session.js",
    "../src/caption-overlay/styles/overlay.css.js",
    "../src/content-script.js",
    "../src/caption-overlay/components/history.js",
  ]) {
    const src = read(file);
    for (const marker of OVERLAY_DETAIL_MARKERS) {
      assert.ok(
        !src.includes(marker),
        `${file} must not render history detail in the overlay (${marker})`,
      );
    }
  }
});

test("service worker opens history sessions in chrome.sidePanel", () => {
  const src = read("../src/service-worker.js");
  assert.ok(
    src.includes("components/history.js"),
    "executeScript must inject the history menu module into tabs",
  );
  assert.ok(src.includes("sonaris-open-history"), "worker must handle the history open request");
  assert.ok(src.includes("sidebar.html?sessionId="), "worker must point the panel at the requested session");
  assert.ok(src.includes("sidePanel"), "worker must use chrome.sidePanel");
  // open() is gesture-gated: inside openHistoryInSidePanel it must stay
  // the first awaited sidePanel call so any activation behind the request
  // is still valid when it runs — awaiting setOptions first pushes the
  // open past it. (The close path may await setOptions: disabling is not
  // gesture-gated.)
  const openFn = src.slice(src.indexOf("async function openHistoryInSidePanel"));
  const openBody = openFn.slice(0, openFn.indexOf("\n}") + 1);
  assert.ok(openBody.includes("await chrome.sidePanel.open"), "open() must be the awaited gesture-gated call");
  assert.ok(!openBody.includes("await chrome.sidePanel.setOptions"), "setOptions must not be awaited before open()");
  // runtime.sendMessage does not always carry the click's gesture, so a
  // context-menu click (which does) must exist as the guaranteed opener.
  assert.ok(src.includes('"sonaris-history"'), "worker must register the Sonaris history context-menu entry");
  assert.ok(src.includes("contextMenus?.onClicked"), "context-menu clicks must open the history sidebar");
  assert.ok(src.includes("sonarisSidePanelTabId"), "worker must remember the tab for the sidebar Close button");
  assert.ok(src.includes("sonaris-close-history"), "worker must handle the sidebar Close request");
  assert.ok(
    src.includes("enabled: false"),
    "worker Close must disable the tab's panel to dismiss it",
  );
});

test("sidebar lists sessions and renders one with all options at top", () => {
  for (const file of ["../src/sidebar.html", "../src/sidebar.js", "../src/sidebar.css"]) {
    assert.ok(existsSync(new URL(file, import.meta.url)), `${file} must exist`);
  }
  const html = read("../src/sidebar.html");
  for (const id of [
    "sb-list", "sb-listbar", "sb-refresh", "sb-detail", "sb-back",
    "sb-close", "sidebar-actions", "sb-summarize", "sb-translate-dd",
    "sb-download", "sb-delete", "sb-view-switch", "sb-transcript",
  ]) {
    assert.ok(html.includes(id), `sidebar.html must contain #${id}`);
  }
  assert.ok(
    !html.includes("sb-translate-select"),
    "the native translate select must be gone in favor of the overlay dropdown",
  );
  assert.ok(
    html.includes("caption-overlay/components/dropdown.js"),
    "sidebar.html must load the shared dropdown component",
  );
  const css = read("../src/sidebar.css");
  assert.ok(css.includes("position: sticky"), "history options must stick to the top of the sidebar");
  assert.ok(css.includes(".sb-row"), "the sidebar must style the session list");
  const js = read("../src/sidebar.js");
  assert.ok(js.includes("loadList"), "the sidebar must load the session list without ?sessionId=");
  assert.ok(js.includes("sb-row-delete"), "list rows must have their own delete button");
  assert.ok(js.includes("stopPropagation"), "row delete must not trigger the row open");
  assert.ok(
    js.includes("supabaseAuth?.load"),
    "the sidebar must load the persisted Supabase session before reading the token",
  );
  assert.ok(js.includes("sb-close"), "the sidebar must wire the Close button");
  assert.ok(
    js.includes("sonaris-close-history"),
    "Close must ask the worker to dismiss the panel (sidePanel has no close())",
  );
  assert.ok(
    !js.includes("chrome.sidePanel"),
    "the sidebar itself must never touch sidePanel (disable only works from the worker)",
  );
  assert.ok(js.includes("sidebar.html?sessionId="), "list rows must open the detail view in the sidebar");
  assert.ok(js.includes("sb-back"), "the detail view must navigate back to the session list");
});

test("sidebar resolves remote config before the first history URL", async () => {
  let remoteLoaded = false;
  const sawLoadedAtBuild = [];
  const window = {
    SonarisOverlay: {
      sonarisConfig: {
        async loadRemoteConfig() {
          await Promise.resolve();
          remoteLoaded = true;
          return true;
        },
        historyUrl(id) {
          sawLoadedAtBuild.push(remoteLoaded);
          return `https://api.test/api/v1/history${id ? `/${id}` : ""}`;
        },
      },
      supabaseAuth: {
        async load() {},
        async getAccessToken() { return "test-token"; },
      },
    },
  };
  const context = vm.createContext({
    window,
    console,
    URL,
    document: {
      readyState: "complete",
      getElementById: (id) => (id === "sb-transcript" ? {} : null),
      addEventListener: () => {},
      createElement: () => { throw new Error("no DOM expected"); },
    },
    location: { search: "" },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ sessions: [] }) }),
  });
  vm.runInContext(read("../src/sidebar.js"), context);
  for (let i = 0; i < 10 && !remoteLoaded; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  for (let i = 0; i < 10 && sawLoadedAtBuild.length === 0; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(remoteLoaded, "boot must load the remote config");
  assert.ok(sawLoadedAtBuild.length > 0, "boot must fetch the session list");
  assert.ok(
    sawLoadedAtBuild.every(Boolean),
    "every history URL must be built after the remote config resolved",
  );
});

test("detail view links the source page in a new tab", () => {
  const html = read("../src/sidebar.html");
  assert.ok(
    html.includes('id="sb-source-link"'),
    "sidebar.html must contain the source-page link beside the session title",
  );
  assert.ok(html.includes('target="_blank"'), "the source link must open in a new tab");
  assert.ok(
    html.includes('rel="noopener noreferrer"'),
    "the new-tab link must be hardened with rel=noopener noreferrer",
  );
  const js = read("../src/sidebar.js");
  assert.ok(js.includes("sb-source-link"), "the sidebar must wire the source link in render()");
  assert.ok(
    js.includes("safeHttpUrl"),
    "page_url must go through the http(s) guard before becoming a link",
  );
  const css = read("../src/sidebar.css");
  assert.ok(css.includes(".sb-source-link"), "the sidebar must style the source link");
  assert.ok(
    css.includes(".sb-source-link[hidden]"),
    "the link must hide when there is no usable page_url",
  );
});

test("translate picker reuses the overlay language dropdown", () => {
  const js = read("../src/sidebar.js");
  assert.ok(
    js.includes("NS.makeDropdown"),
    "sidebar must build the translate picker from the shared dropdown",
  );
  assert.ok(
    js.includes("setValue"),
    "sidebar must sync the picker when the detail view renders",
  );
  assert.ok(
    !js.includes("sb-translate-select"),
    "sidebar must not reference the removed native select",
  );
  const css = read("../src/sidebar.css");
  assert.ok(css.includes(".sb-translate-dd .dd-menu"), "sidebar must style the dropdown menu");
  assert.ok(css.includes(".sb-translate-dd .dd-badge"), "sidebar must style the code badges");
  assert.ok(
    !css.includes(".sb-select"),
    "native select styles must be gone with the select",
  );
});

test("history UI keeps the black theme with subtle hover and gradient accents", () => {
  const sidebar = read("../src/sidebar.css");
  for (const snippet of [
    ".sb-close:hover", // red close hover
    ".sb-btn--danger:hover", // red delete hover
    ".sb-btn.sb-row-delete:hover", // red per-row delete hover
    "239, 68, 68", // danger red, never a flat bright fill
    ".sb-btn--ai", // quiet violet gradient on the AI action
    ".sb-summary .sb-section-title", // gradient AI summary heading
    ".sb-row:hover",
    "linear-gradient",
  ]) {
    assert.ok(sidebar.includes(snippet), `sidebar.css must contain ${snippet}`);
  }
  const overlay = read("../src/caption-overlay/styles/overlay.css.js");
  for (const snippet of [".hm-row:hover", "linear-gradient"]) {
    assert.ok(overlay.includes(snippet), `overlay history menu must contain ${snippet}`);
  }
});

test("build copies the sidebar page verbatim like the sign-in page", () => {
  const src = read("../vite.config.mjs");
  for (const file of ["sidebar.html", "sidebar.js", "sidebar.css"]) {
    assert.ok(src.includes(file), `vite.config.mjs must copy ${file} into dist/`);
  }
});

test("duplicate AI clicks wait for the in-flight result instead of restacking", () => {
  const js = read("../src/sidebar.js");
  assert.ok(
    js.includes("err.status = res.status"),
    "api() must surface the HTTP status so callers can spot a 409",
  );
  assert.ok(js.includes("e.status === 409"), "summarize/translate must handle 409 in-progress");
  assert.ok(
    js.includes("waitForSessionResult"),
    "a 409 must poll the saved session until the first call's result lands",
  );
  assert.ok(
    js.includes("already in progress"),
    "the status line must tell the user a request is already running",
  );
});
