// The subtitle overlay injects an <img> into arbitrary pages: its src must
// always be an absolute chrome-extension:// URL covered by
// web_accessible_resources. A bare relative src would resolve against the
// page origin and fail (the "Unsafe attempt to load URL" console error).
// Plain node (node --test tests/).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../src/", import.meta.url));

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out = walk(full, out);
    else if (/\.(js|html)$/.test(entry)) out.push(full);
  }
  return out;
}

test("brand logo resolves only through chrome.runtime.getURL", () => {
  const src = readFileSync(new URL("../src/caption-overlay/components/status-bar.js", import.meta.url), "utf8");
  assert.ok(
    src.includes("getURL") && src.includes("icons/logo-overlay.png"),
    "logo src must come from chrome.runtime.getURL",
  );
  assert.ok(
    !/=\s*["']icons\//.test(src),
    "logo src must never be a bare relative path (it would resolve against the page)",
  );
});

test("no page-injected file references images/ paths", () => {
  const offenders = [];
  for (const file of walk(ROOT)) {
    const src = readFileSync(file, "utf8");
    if (/(["']|\()images\//.test(src)) offenders.push(file);
  }
  assert.deepEqual(offenders, [], "overlay-injected code must not reference images/ URLs");
});

test("overlay image is listed in web_accessible_resources", () => {
  const manifest = JSON.parse(
    readFileSync(new URL("../manifest.json", import.meta.url), "utf8"),
  );
  const resources = (manifest.web_accessible_resources || []).flatMap((e) => e.resources || []);
  assert.ok(
    resources.includes("icons/logo-overlay.png"),
    "icons/logo-overlay.png must stay web-accessible for the in-page brand logo",
  );
});
