// Transcript history: popup menu listing past sessions (mirrors
// components/user-menu.js). Clicking a row opens that session in
// chrome.sidePanel (sidebar.html) — the overlay itself never renders
// history detail. Fetches go through the service worker
// (sonaris-overlay-data) like quota/plans, with a direct fetch fallback.
// No source_lang: backend auto-detects from transcript.
(function () {
  const NS = (window.SonarisOverlay = window.SonarisOverlay || {});
  const S = NS.state;
  if (NS.createHistoryMenu) return;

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

  async function workerFetch(url, { method = "GET", headers = {}, body } = {}) {
    try {
      if (chrome?.runtime?.sendMessage) {
        const res = await chrome.runtime.sendMessage({
          type: "sonaris-overlay-data", url, headers, method,
          body: body == null ? null : (typeof body === "string" ? body : JSON.stringify(body)),
        });
        if (res && typeof res === "object" && res.status !== undefined) return res;
      }
    } catch (e) { /* fall through to direct */ }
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

  async function api(path, opts = {}) {
    try { await NS.sonarisConfig?.loadRemoteConfig?.(); } catch (e) {}
    let token = await NS.supabaseAuth?.getAccessToken?.();
    if (!token) {
      // The overlay's in-memory session can lag storage: signed in from
      // another tab/popup after this overlay booted (the menu gate reads
      // synced user state, but the token lives in supabase-auth memory),
      // or restore() still in flight. The user menu warms it on open via
      // fetchQuota's own re-read — which is why history only worked after
      // opening that menu first. Re-read storage here instead.
      try { await NS.supabaseAuth?.load?.(); } catch (e) { /* keep going */ }
      token = await NS.supabaseAuth?.getAccessToken?.();
    }
    if (!token) throw new Error("Sign in to view history.");
    const headers = { Authorization: `Bearer ${token}` };
    if (opts.body != null) headers["Content-Type"] = "application/json";
    const res = await workerFetch(path, { ...opts, headers });
    if (res.status === 401) throw new Error("Session expired. Sign in again.");
    if (!res.ok) throw new Error(res.body?.detail || `Request failed (${res.status})`);
    return res.body;
  }

  // Popup menu listing past sessions (mirrors components/user-menu.js).
  // A row click closes the menu and asks the service worker to open that
  // session in the sidebar; the overlay never renders it. When the worker
  // can't open the sidebar, the menu reopens with an error instead.
  NS.createHistoryMenu = function ({ onOpenChange } = {}) {
    const { ui, icons } = NS;
    let isOpen = false;
    let destroyed = false;

    const menu = ui.el("div", "sonaris-history-menu");
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-label", "Transcript history");

    const head = ui.el("div", "hm-head");
    const title = ui.el("span", "hm-title", "History");
    const refreshBtn = ui.el("button", "hm-refresh");
    refreshBtn.type = "button";
    refreshBtn.title = "Refresh history";
    refreshBtn.setAttribute("aria-label", "Refresh history");
    refreshBtn.innerHTML = `
      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M13.5 8a5.5 5.5 0 1 1-1.61-3.89M13.5 1.5v3h-3"/>
      </svg>`;
    refreshBtn.addEventListener("click", (e) => { e.stopPropagation(); loadList(); });
    head.append(title, refreshBtn);
    menu.appendChild(head);

    const status = ui.el("div", "history-status");
    menu.appendChild(status);

    const list = ui.el("div", "hm-list");
    menu.appendChild(list);

    async function loadList() {
      if (destroyed) return;
      status.textContent = "Loading…";
      list.replaceChildren();
      try {
        const data = await api(NS.sonarisConfig.historyUrl());
        if (destroyed) return;
        const sessions = data?.sessions || [];
        status.textContent = sessions.length ? "" : "No sessions yet.";
        for (const row of sessions) {
          const item = document.createElement("button");
          item.type = "button";
          item.className = "hm-row";
          const main = ui.el("span", "hm-row-main");
          const t = ui.el("span", "hm-row-title", row.tab_title || "Untitled Tab");
          const meta = ui.el("span", "hm-row-meta", `${fmtDate(row.started_at)} · ${fmtDuration(row.duration_seconds)}`);
          main.append(t, meta);
          item.appendChild(main);
          const badges = ui.el("span", "hm-badges");
          if (row.has_summary) badges.appendChild(ui.badge("Summary"));
          // Cap the language tags like the sidebar list: with many
          // translations the row would overflow, so only the first two
          // show plus a +N overflow badge carrying the rest in its tooltip.
          const langs = row.translated_langs || [];
          for (const lang of langs.slice(0, 2)) badges.appendChild(ui.badge(String(lang).toUpperCase()));
          if (langs.length > 2) {
            const more = ui.badge(`+${langs.length - 2}`);
            more.title = langs.slice(2).map((l) => String(l).toUpperCase()).join(", ");
            badges.appendChild(more);
          }
          item.appendChild(badges);
          item.addEventListener("click", () => {
            setOpen(false);
            NS.openHistoryDetail?.(row.id);
          });
          list.appendChild(item);
        }
      } catch (e) {
        if (!destroyed) status.textContent = e?.message || "Could not load history.";
      }
    }

    function setOpen(next) {
      if (destroyed || next === isOpen) return;
      // Signed out: the menu must not open (history fetches need a token).
      if (next && !NS.isSignedIn?.()) return;
      isOpen = next;
      menu.classList.toggle("is-open", isOpen);
      if (S.historyBtn) {
        S.historyBtn.classList.toggle("is-active", isOpen);
        S.historyBtn.setAttribute("aria-expanded", String(isOpen));
      }
      onOpenChange?.(isOpen);
      if (isOpen) loadList();
    }

    menu.addEventListener("pointerdown", (e) => e.stopPropagation());
    menu.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { setOpen(false); S.historyBtn?.focus?.(); }
    });

    return {
      menu,
      open: () => setOpen(true),
      close: () => setOpen(false),
      toggle: () => setOpen(!isOpen),
      isOpen: () => isOpen,
      loadList,
      showError(msg) { if (!destroyed) status.textContent = msg || "Could not open history."; },
      destroy() { destroyed = true; setOpen(false); },
    };
  };

  NS.toggleHistoryMenu = function () {
    S.historyMenu?.toggle?.();
  };

  // Opens one session in chrome.sidePanel via the service worker. Never
  // renders in the overlay: on failure the menu reopens with an error.
  NS.openHistoryDetail = async function (id) {
    if (!id || !NS.isSignedIn?.()) return;
    S.historyMenu?.close?.();
    try {
      if (chrome?.runtime?.sendMessage) {
        const res = await chrome.runtime.sendMessage({ type: "sonaris-open-history", sessionId: id });
        if (res && (res.ok || res.handled)) return;
      }
    } catch (e) { /* fall through to the error below */ }
    // open() is gesture-gated and the row click's activation does not
    // always survive the worker round-trip: point at the guaranteed
    // opener (page right-click → "Sonaris history") instead of retrying
    // a call that will fail the same way.
    S.historyMenu?.open?.();
    S.historyMenu?.showError?.("Could not open the sidebar. Right-click the page → Sonaris history.");
  };
})();
