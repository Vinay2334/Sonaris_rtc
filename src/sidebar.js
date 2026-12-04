// Sidebar history home (sidebar.html): the full transcript history lives
// in the browser sidebar because the subtitle overlay carries no history UI
// at all. Without ?sessionId= the panel lists past sessions; with one it
// renders that session with every option pinned to the sticky top bar.
// Classic script, no imports.
(function () {
  const NS = (window.SonarisOverlay = window.SonarisOverlay || {});

  function sessionIdFromQuery(location) {
    try {
      const search = String((location && location.search) || "").replace(/^[?#]/, "");
      for (const part of search.split("&")) {
        if (!part) continue;
        const eq = part.indexOf("=");
        const key = eq < 0 ? part : part.slice(0, eq);
        if (decodeURIComponent(key) === "sessionId") {
          const raw = eq < 0 ? "" : decodeURIComponent(part.slice(eq + 1));
          return raw ? raw : null;
        }
      }
    } catch (e) {
      // Malformed query: no session to load.
    }
    return null;
  }

  function fmtDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString();
  }

  function fmtDuration(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(sec / 60), s = sec % 60;
    return m ? `${m}m ${String(s).padStart(2, "0")}s` : `${s}s`;
  }

  function sanitizeFilename(name) {
    return String(name || "transcript").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80) || "transcript";
  }

  // page_url arrives with the backend record: only surface it as a link
  // when it is a real http(s) page — never chrome:, file:, or
  // javascript: URLs.
  function safeHttpUrl(raw) {
    try {
      const u = new URL(String(raw || "").trim());
      if (u.protocol === "http:" || u.protocol === "https:") return u.href;
    } catch (e) { /* unusable URL: no link */ }
    return null;
  }

  // Boot only on the real sidebar document (ids below exist there). The
  // module-load-order test runs every classic script in a bare vm without
  // a DOM, so this must stay a no-op without document/getElementById.
  function createSidebarPage(deps) {
    const { document, location, supabaseAuth, sonarisConfig } = deps;
    const $ = (id) => document.getElementById(id);
    const actions = $("sidebar-actions");
    const viewSwitch = $("sb-view-switch");
    const statusEl = $("sb-status");
    const titleEl = $("sb-title");
    const metaEl = $("sb-meta");
    const summaryEl = $("sb-summary");
    const summaryBody = $("sb-summary-body");
    const transcriptEl = $("sb-transcript");
    const summarizeBtn = $("sb-summarize");
    const downloadBtn = $("sb-download");
    const deleteBtn = $("sb-delete");
    const backBtn = $("sb-back");
    const closeBtn = $("sb-close");
    const refreshBtn = $("sb-refresh");
    const listbar = $("sb-listbar");
    const listEl = $("sb-list");
    const detailEl = $("sb-detail");
    const headingEl = $("sidebar-heading");

    let current = null;
    let showTranslated = false;
    let translatedLang = null;
    let busy = null;

    const languages = (sonarisConfig && sonarisConfig.LANGUAGES) ||
      (NS.constants && NS.constants.LANGUAGES) || [["es", "Spanish"]];

    // Translate picker: the same custom dropdown as the subtitle
    // overlay's language menu (colorful badge + name per language),
    // driving the translate flow below through onChange. Only the badge
    // is colorful — the option rows keep the panel surface.
    let translateDd = null;
    const translateHolder = $("sb-translate-dd");
    if (translateHolder && NS.makeDropdown) {
      translateDd = NS.makeDropdown(languages, "es", "", (code) => { void translateTo(code); });
      translateHolder.appendChild(translateDd.el);
    }

    function isBusyMessage(msg) {
      return /…|\.\.\.$/.test(msg) || /Loading|Summarizing|Translating|Deleting/i.test(msg);
    }

    function isErrorMessage(msg) {
      return /failed|Could not|expired|Sign in/i.test(msg);
    }

    function makeLoader(labelText) {
      const wrap = document.createElement("span");
      wrap.className = "sb-loading-inline";
      const spin = document.createElement("span");
      spin.className = "sb-spinner";
      spin.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.className = "sb-status-text sb-status-text--busy";
      label.textContent = labelText;
      wrap.append(spin, label);
      return wrap;
    }

    function setStatus(msg) {
      if (!statusEl) return;
      statusEl.replaceChildren();
      statusEl.classList.remove("is-busy", "is-error");
      if (!msg) return;
      if (isBusyMessage(msg)) {
        statusEl.classList.add("is-busy");
        statusEl.appendChild(makeLoader(msg));
      } else if (isErrorMessage(msg)) {
        statusEl.classList.add("is-error");
        statusEl.textContent = msg;
      } else {
        statusEl.textContent = msg;
      }
    }

    async function workerFetch(url, { method = "GET", headers = {}, body } = {}) {
      try {
        if (typeof chrome !== "undefined" && chrome?.runtime?.sendMessage) {
          const res = await chrome.runtime.sendMessage({
            type: "sonaris-overlay-data", url, headers, method,
            body: body == null ? null : (typeof body === "string" ? body : JSON.stringify(body)),
          });
          if (res && typeof res === "object" && res.status !== undefined) return res;
        }
      } catch (e) { /* fall through to direct fetch */ }
      try {
        const res = await fetch(url, {
          method, headers,
          body: body == null ? undefined : (typeof body === "string" ? body : JSON.stringify(body)),
        });
        let parsed = null;
        try { parsed = await res.json(); } catch (e) { /* non-JSON */ }
        return { status: res.status, ok: res.ok, body: parsed };
      } catch (e) {
        return { status: 0, ok: false, body: null };
      }
    }

    // The auth module keeps its session in memory: it must load() the
    // persisted Supabase session from storage before the first token
    // read, or every call looks signed out. This runs once per page boot
    // and api() retries it below for sessions written after boot.
    let authLoaded = false;
    async function ensureAuthLoaded() {
      if (authLoaded) return;
      authLoaded = true;
      try { await supabaseAuth?.load?.(); } catch (e) { /* memory-only */ }
    }

    async function api(path, opts = {}) {
      try { await sonarisConfig?.loadRemoteConfig?.(); } catch (e) {}
      await ensureAuthLoaded();
      let token = await supabaseAuth?.getAccessToken?.();
      if (!token) {
        // Signed in from another context after this panel booted (the
        // in-memory session missed the write): re-read storage once.
        authLoaded = false;
        await ensureAuthLoaded();
        token = await supabaseAuth?.getAccessToken?.();
      }
      if (!token) throw new Error("Sign in to view history.");
      const headers = { Authorization: `Bearer ${token}` };
      if (opts.body != null) headers["Content-Type"] = "application/json";
      const res = await workerFetch(path, { ...opts, headers });
      if (res.status === 401) throw new Error("Session expired. Sign in again.");
      if (!res.ok) {
        const err = new Error(res.body?.detail || `Request failed (${res.status})`);
        err.status = res.status;
        throw err;
      }
      return res.body;
    }

    function navigateTo(path) {
      try {
        if (location && typeof location.assign === "function") location.assign(path);
        else if (location) location.href = path;
      } catch (e) { /* non-navigable context (tests) */ }
    }

    function showListMode() {
      if (listbar) listbar.hidden = false;
      if (listEl) listEl.hidden = false;
      if (actions) actions.hidden = true;
      if (detailEl) detailEl.hidden = true;
      if (viewSwitch) viewSwitch.hidden = true;
    }

    function renderList(sessions) {
      showListMode();
      if (headingEl) headingEl.textContent = "History";
      if (!listEl) return;
      listEl.replaceChildren();
      for (const row of sessions || []) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "sb-row";
        const main = document.createElement("span");
        main.className = "sb-row-main";
        const t = document.createElement("span");
        t.className = "sb-row-title";
        t.textContent = row.tab_title || "Untitled Tab";
        const meta = document.createElement("span");
        meta.className = "sb-row-meta";
        meta.textContent = `${fmtDate(row.started_at)} · ${fmtDuration(row.duration_seconds)}`;
        main.append(t, meta);
        item.appendChild(main);
        const badges = document.createElement("span");
        badges.className = "sb-badges";
        if (row.has_summary) {
          const b = document.createElement("span");
          b.className = "sb-badge";
          b.textContent = "Summary";
          badges.appendChild(b);
        }
        // Cap the language tags: with many translations the row would
        // overflow, so only the first two show plus a +N overflow badge
        // carrying the rest in its tooltip.
        const langs = row.translated_langs || [];
        for (const lang of langs.slice(0, 2)) {
          const b = document.createElement("span");
          b.className = "sb-badge";
          b.textContent = String(lang).toUpperCase();
          badges.appendChild(b);
        }
        if (langs.length > 2) {
          const more = document.createElement("span");
          more.className = "sb-badge";
          more.textContent = `+${langs.length - 2}`;
          more.title = langs.slice(2).map((l) => String(l).toUpperCase()).join(", ");
          badges.appendChild(more);
        }
        item.appendChild(badges);
        // Per-row delete so a session can be removed without opening it.
        // The button nests inside the row button: stop the click reaching
        // the row's own navigate handler.
        const del = document.createElement("button");
        del.type = "button";
        del.className = "sb-btn sb-row-delete";
        del.textContent = "×";
        del.title = "Delete session";
        del.setAttribute("aria-label", `Delete ${row.tab_title || "Untitled Tab"}`);
        del.addEventListener("click", async (e) => {
          e.stopPropagation();
          if (del.disabled) return;
          del.disabled = true;
          setStatus("Deleting…");
          try {
            await api(sonarisConfig.historyUrl(row.id), { method: "DELETE" });
            setStatus("");
            await loadList();
          } catch (err) {
            setStatus(err?.message || "Delete failed.");
            del.disabled = false;
          }
        });
        item.appendChild(del);
        item.addEventListener("click", () => {
          navigateTo(`sidebar.html?sessionId=${encodeURIComponent(row.id)}`);
        });
        listEl.appendChild(item);
      }
    }

    async function loadList() {
      showListMode();
      setStatus("Loading…");
      try {
        const data = await api(sonarisConfig.historyUrl());
        const sessions = data?.sessions || [];
        setStatus(sessions.length ? "" : "No sessions yet.");
        renderList(sessions);
      } catch (e) {
        setStatus(e?.message || "Could not load history.");
      }
    }

    function render() {
      if (!current) {
        if (actions) actions.hidden = true;
        if (viewSwitch) viewSwitch.hidden = true;
        return;
      }
      if (listbar) listbar.hidden = true;
      if (listEl) listEl.hidden = true;
      if (detailEl) detailEl.hidden = false;
      if (headingEl) headingEl.textContent = "History";
      if (titleEl) titleEl.textContent = current.tab_title || "Untitled Tab";
      const sourceLink = $("sb-source-link");
      if (sourceLink) {
        const url = safeHttpUrl(current.page_url);
        if (url) {
          sourceLink.href = url;
          sourceLink.hidden = false;
        } else {
          sourceLink.hidden = true;
          sourceLink.removeAttribute("href");
        }
      }
      if (metaEl) {
        metaEl.textContent = `${fmtDate(current.started_at)} · ${fmtDuration(current.duration_seconds)}`;
        if (current.page_url) metaEl.title = current.page_url;
      }
      const hasSummary = !!current.summary;
      const isSummarizing = busy === "summary";
      if (summaryEl) summaryEl.hidden = !(hasSummary || isSummarizing);
      if (summaryBody) {
        if (isSummarizing && !hasSummary) {
          summaryBody.classList.add("is-loading");
          summaryBody.replaceChildren(makeLoader("Summarizing…"));
        } else {
          summaryBody.classList.remove("is-loading");
          if (hasSummary) summaryBody.textContent = current.summary;
          else summaryBody.replaceChildren();
        }
      }
      if (summarizeBtn) {
        summarizeBtn.disabled = busy === "summary" || hasSummary;
        summarizeBtn.textContent = busy === "summary" ? "Summarizing…" : (hasSummary ? "Summarized" : "Summarize");
      }

      // Every option lives in the sticky top bar: translate + download +
      // delete beside the summarize button, and the Original/Translated
      // switch directly beneath them.
      if (actions) actions.hidden = false;
      const langs = Object.keys(current.translations || {});
      if (viewSwitch) {
        viewSwitch.replaceChildren();
        if (langs.length) {
          viewSwitch.hidden = false;
          const orig = document.createElement("button");
          orig.type = "button";
          orig.className = "sb-seg-btn" + (!showTranslated ? " is-active" : "");
          orig.textContent = "Original";
          orig.addEventListener("click", () => { showTranslated = false; render(); });
          viewSwitch.appendChild(orig);
          for (const lang of langs) {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "sb-seg-btn" + (showTranslated && translatedLang === lang ? " is-active" : "");
            b.textContent = String(lang).toUpperCase();
            b.addEventListener("click", () => { showTranslated = true; translatedLang = lang; render(); });
            viewSwitch.appendChild(b);
          }
        } else {
          viewSwitch.hidden = true;
        }
      }
      if (translatedLang) translateDd?.setValue(translatedLang);
      if (transcriptEl) {
        const isTranslating = busy === "translate";
        transcriptEl.classList.toggle("is-loading", isTranslating);
        if (isTranslating) transcriptEl.setAttribute("aria-busy", "true");
        else transcriptEl.removeAttribute("aria-busy");
        transcriptEl.textContent = showTranslated && translatedLang
          ? (current.translations?.[translatedLang] || current.full_transcript || "")
          : (current.full_transcript || "");
      }
      if (deleteBtn) deleteBtn.disabled = busy === "delete";
      if (downloadBtn) downloadBtn.disabled = !current;
    }

    function sleep(ms) {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }

    // A duplicate click after Back → reopen gets HTTP 409 while the
    // first request is still working server-side. Poll the saved
    // session until that first result lands instead of stacking
    // another paid AI call.
    async function waitForSessionResult(id, isReady, workingLabel) {
      for (let i = 0; i < 15; i++) {
        await sleep(2000);
        let fresh = null;
        try {
          fresh = await api(sonarisConfig.historyUrl(id));
        } catch (e) {
          return false;
        }
        if (!fresh) return false;
        current = fresh;
        render();
        if (isReady(fresh)) return true;
      }
      setStatus(`${workingLabel} is still working — reopen this session in a bit.`);
      return false;
    }

    async function load(id) {
      if (!id) {
        setStatus("Choose a session from History.");
        return;
      }
      setStatus("Loading…");
      try {
        current = await api(sonarisConfig.historyUrl(id));
        showTranslated = false;
        translatedLang = Object.keys(current.translations || {})[0] || translateDd?.getValue() || "es";
        setStatus("");
        render();
      } catch (e) {
        current = null;
        render();
        setStatus(e?.message || "Could not load session.");
      }
    }

    if (summarizeBtn) {
      summarizeBtn.addEventListener("click", async () => {
        if (!current || busy) return;
        busy = "summary";
        render();
        setStatus("Summarizing…");
        try {
          const data = await api(`${sonarisConfig.historyUrl(current.id)}/summarize`, { method: "POST", body: {} });
          current.summary = data.summary;
          setStatus("");
        } catch (e) {
          if (e && e.status === 409) {
            // An earlier click (e.g. from before navigating away) is
            // still generating on the server: wait for its saved result.
            setStatus("Summarizing… (already in progress)");
            if (await waitForSessionResult(current.id, (s) => !!s.summary, "Summary")) {
              setStatus("");
            }
          } else {
            setStatus(e?.message || "Summary failed.");
          }
        }
        busy = null;
        render();
      });
    }

    async function translateTo(code) {
      if (!current || busy) return;
      translatedLang = code;
      if (current.translations?.[code]) { showTranslated = true; render(); return; }
      busy = "translate";
      render();
      setStatus("Translating…");
      try {
        const data = await api(
          `${sonarisConfig.historyUrl(current.id)}/translate`,
          { method: "POST", body: { target_lang: code } },
        );
        current.translations = { ...(current.translations || {}), [code]: data.translated_text };
        showTranslated = true;
        setStatus("");
      } catch (e) {
        if (e && e.status === 409) {
          // An earlier request for this language is still translating
          // on the server: wait for its saved result.
          setStatus("Translating… (already in progress)");
          const pendingLang = code;
          if (await waitForSessionResult(current.id, (s) => !!s.translations?.[pendingLang], "Translation")) {
            showTranslated = true;
            translatedLang = pendingLang;
            setStatus("");
          }
        } else {
          setStatus(e?.message || "Translation failed.");
        }
      }
      busy = null;
      render();
    }

    // Clicking outside the open language menu closes it (the overlay
    // relies on its own window/shadow closers for this).
    document.addEventListener("pointerdown", (e) => {
      if (!translateDd) return;
      if (translateDd.el.contains(e.target)) return;
      translateDd.close();
    });

    if (downloadBtn) {
      downloadBtn.addEventListener("click", () => {
        if (!current) return;
        const lang = showTranslated ? translatedLang : null;
        const lines = [
          current.tab_title || "Untitled Tab",
          fmtDate(current.started_at),
          current.page_url || "",
          "",
        ];
        if (current.summary) lines.push("AI Summary", "----------", current.summary, "");
        lines.push("Transcript", "----------", current.full_transcript || "", "");
        if (lang) lines.push(`Translated (${lang})`, "----------", current.translations?.[lang] || "", "");
        const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${sanitizeFilename(current.tab_title)}.txt`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
    }

    if (deleteBtn) {
      deleteBtn.addEventListener("click", async () => {
        if (!current || busy) return;
        busy = "delete";
        render();
        try {
          await api(sonarisConfig.historyUrl(current.id), { method: "DELETE" });
          navigateTo("sidebar.html");
        } catch (e) { setStatus(e?.message || "Delete failed."); }
        busy = null;
        if (current) render();
      });
    }

    if (backBtn) {
      backBtn.addEventListener("click", () => navigateTo("sidebar.html"));
    }

    if (refreshBtn) {
      refreshBtn.addEventListener("click", () => loadList());
    }

    // The panel API has no close(), and disabling a tab's panel only
    // takes effect from the service worker: it stores the tab id when it
    // opens the panel and disables that tab's panel on this message,
    // which dismisses it. The sidebar itself never calls panel APIs.
    if (closeBtn) {
      closeBtn.addEventListener("click", async () => {
        try {
          if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
            const res = await chrome.runtime.sendMessage({ type: "sonaris-close-history" });
            if (res && (res.ok || res.handled)) {
              setStatus("");
              return;
            }
          }
        } catch (e) { /* fall through to the hint below */ }
        setStatus("Could not close the panel. Use the × in the panel header.");
      });
    }

    // The session can arrive after boot (sign-in from the overlay or
    // the sign-in page writes storage this panel already read): reload
    // the current view instead of sitting on a stale signed-out error.
    try {
      if (typeof chrome !== "undefined" && chrome?.storage?.onChanged?.addListener) {
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area !== "local" || !changes?.sonarisSupabaseSession) return;
          authLoaded = false;
          const id = sessionIdFromQuery(location);
          if (id) load(id);
          else loadList();
        });
      }
    } catch (e) { /* storage events unavailable */ }

    const initialId = sessionIdFromQuery(location);
    if (initialId) load(initialId);
    else loadList();

    return { load, loadList, render, renderList, get current() { return current; } };
  }

  NS.sidebarSessionIdFromQuery = sessionIdFromQuery;
  NS.createSidebarPage = createSidebarPage;

  try {
    if (typeof document !== "undefined" && document.getElementById?.("sb-transcript")) {
      const boot = async () => {
        // Resolve the backend base before the first historyUrl() is
        // built: api() also loads it per call, but its URL argument is
        // evaluated before api() runs, so the first list/detail fetch
        // would otherwise use the baked-in localhost default.
        try { await NS.sonarisConfig?.loadRemoteConfig?.(); } catch (e) { /* defaults stand */ }
        createSidebarPage({
          document, location, supabaseAuth: NS.supabaseAuth, sonarisConfig: NS.sonarisConfig,
        });
      };
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", () => { void boot(); });
      } else {
        void boot();
      }
    }
  } catch (e) {
    /* test harness without DOM */
  }
})();
