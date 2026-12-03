// History language tags must stay bounded: with many translations the
// row shows the first two plus a +N overflow badge (tooltip lists the
// rest), in the sidebar list and in the overlay history menu alike.
// Plain node string checks, mirroring sidebar.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("sidebar rows cap language tags with an overflow badge", () => {
  const js = read("../src/sidebar.js");
  assert.ok(js.includes("langs.slice(0, 2)"), "sidebar must show at most two language badges");
  assert.ok(js.includes("`+${langs.length - 2}`"), "sidebar must add a +N overflow badge");
  assert.ok(
    js.includes("langs.slice(2)"),
    "sidebar overflow badge must carry the remaining languages",
  );
  const css = read("../src/sidebar.css");
  assert.ok(css.includes(".sb-badges"), "sidebar must style the badge container");
  assert.ok(
    css.includes("overflow: hidden"),
    "sidebar badge container must clip instead of pushing the layout",
  );
});

test("overlay history menu caps language tags with an overflow badge", () => {
  const js = read("../src/caption-overlay/components/history.js");
  assert.ok(js.includes("langs.slice(0, 2)"), "overlay menu must show at most two language badges");
  assert.ok(js.includes("`+${langs.length - 2}`"), "overlay menu must add a +N overflow badge");
  assert.ok(
    js.includes("langs.slice(2)"),
    "overlay overflow badge must carry the remaining languages",
  );
  const css = read("../src/caption-overlay/styles/overlay.css.js");
  assert.ok(css.includes(".hm-badges"), "overlay must style the badge container");
  assert.ok(
    css.includes(".hm-badges { display: flex; gap: 4px; flex-shrink: 0; overflow: hidden; }"),
    "overlay badge container must clip instead of pushing the layout",
  );
});
