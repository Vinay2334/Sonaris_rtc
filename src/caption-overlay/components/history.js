// Transcript history: popup menu (like the hamburger user menu) + a clean
// sidebar detail view for one session (summary / translate / .txt / delete).
// Classic script; shares window.SonarisOverlay. Fetches go through the
// service worker (sonaris-overlay-data) like quota/plans, with a direct
// fetch fallback. No source_lang: backend auto-detects from transcript.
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
  function sanitizeFilename(name) {
    return String(name || "transcript").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80) || "transcript";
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
    const token = await NS.supabaseAuth?.getAccessToken?.();
    if (!token) throw new Error("Sign in to view history.");
    const headers = { Authorization: `Bearer ${token}` };
    if (opts.body != null) headers["Content-Type"] = "application/json";
    const res = await workerFetch(path, { ...opts, headers });
    if (res.status === 401) throw new Error("Session expired. Sign in again.");
    if (!res.ok) throw new Error(res.body?.detail || `Request failed (${res.status})`);
    return res.body;
  }

  function downloadTxt(detail, translatedText, targetLang) {
    const lines = [
      detail.tab_title || "Untitled Tab",
      fmtDate(detail.started_at),
      detail.page_url || "",
      "",
    ];
    if (detail.summary) lines.push("AI Summary", "----------", detail.summary, "");
    lines.push("Transcript", "----------", detail.full_transcript || "", "");
    if (translatedText) lines.push(`Translated (${targetLang || ""})`, "----------", translatedText, "");
    const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${sanitizeFilename(detail.tab_title)}.txt`;
    (S.shadow || document.body).appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  // Exported for tests / reuse.
  NS.buildHistoryTxt = function (detail, translatedText, targetLang) {
    const lines = [detail.tab_title || "Untitled Tab", fmtDate(detail.started_at), detail.page_url || "", ""];
    if (detail.summary) lines.push("AI Summary", "----------", detail.summary, "");
    lines.push("Transcript", "----------", detail.full_transcript || "", "");
    if (translatedText) lines.push(`Translated (${targetLang || ""})`, "----------", translatedText, "");
    return lines.join("\n");
  };
  NS.downloadHistoryTxt = downloadTxt;

  // Popup menu listing past sessions (mirrors components/user-menu.js).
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
          for (const lang of row.translated_langs || []) badges.appendChild(ui.badge(String(lang).toUpperCase()));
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
      destroy() { destroyed = true; setOpen(false); },
    };
  };

  NS.toggleHistoryMenu = function () {
    S.historyMenu?.toggle?.();
  };

  // Sidebar detail view for one session: everything about it in one clean
  // column (summary, transcript with Original/Translated switch, actions).
  NS.createHistoryDetail = function () {
    const root = document.createElement("div");
    root.className = "history-detail";
    root.hidden = true;

    let current = null;
    let showTranslated = false;
    let translatedLang = null;
    let busy = null; // "summary" | "translate" | null

    function statusLine(msg) {
      const el = root.querySelector(".history-status");
      if (el) el.textContent = msg || "";
    }

    function render() {
      root.innerHTML = "";
      if (!current) return;

      const head = document.createElement("div");
      head.className = "history-detail-head";
      const backBtn = document.createElement("button");
      backBtn.type = "button";
      backBtn.className = "history-btn";
      backBtn.innerHTML = `${NS.icons?.back || ""} Back`;
      backBtn.addEventListener("click", () => NS.closeHistoryDetail?.());
      const titles = document.createElement("div");
      titles.className = "history-detail-titles";
      const title = document.createElement("div");
      title.className = "history-detail-title";
      title.textContent = current.tab_title || "Untitled Tab";
      title.title = current.tab_title || "Untitled Tab";
      const meta = document.createElement("div");
      meta.className = "history-detail-meta";
      meta.textContent = `${fmtDate(current.started_at)} · ${fmtDuration(current.duration_seconds)}`;
      titles.append(title, meta);
      head.append(backBtn, titles);
      root.appendChild(head);

      root.appendChild(Object.assign(document.createElement("div"), { className: "history-status" }));

      // Summary section: card once generated, otherwise one clear button.
      if (current.summary) {
        const card = document.createElement("div");
        card.className = "history-summary";
        const h = document.createElement("div");
        h.className = "history-summary-title";
        h.textContent = "AI Summary";
        const body = document.createElement("div");
        body.className = "history-summary-body";
        body.textContent = current.summary;
        card.append(h, body);
        root.appendChild(card);
      } else {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "history-btn history-btn--wide";
        btn.disabled = busy === "summary";
        btn.innerHTML = `${NS.icons?.sparkles || ""} ${busy === "summary" ? "Summarizing…" : "Summarize"}`;
        btn.addEventListener("click", async () => {
          if (busy) return;
          busy = "summary";
          render();
          try {
            const data = await api(`${NS.sonarisConfig.historyUrl(current.id)}/summarize`, { method: "POST", body: {} });
            current.summary = data.summary;
          } catch (e) { statusLine(e?.message || "Summary failed."); }
          busy = null;
          render();
        });
        root.appendChild(btn);
      }

      // Transcript section with Original / Translated switch.
      const langs = Object.keys(current.translations || {});
      const labelRow = document.createElement("div");
      labelRow.className = "history-section-row";
      const label = document.createElement("span");
      label.className = "history-section-label";
      label.textContent = "Transcript";
      labelRow.appendChild(label);
      if (langs.length) {
        const seg = document.createElement("div");
        seg.className = "history-seg";
        const origBtn = document.createElement("button");
        origBtn.type = "button";
        origBtn.className = "history-seg-btn" + (!showTranslated ? " is-active" : "");
        origBtn.textContent = "Original";
        origBtn.addEventListener("click", () => { showTranslated = false; render(); });
        seg.appendChild(origBtn);
        for (const lang of langs) {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "history-seg-btn" + (showTranslated && translatedLang === lang ? " is-active" : "");
          b.textContent = String(lang).toUpperCase();
          b.addEventListener("click", () => { showTranslated = true; translatedLang = lang; render(); });
        }
        labelRow.appendChild(seg);
      }
      root.appendChild(labelRow);

      const transcript = document.createElement("div");
      transcript.className = "history-transcript";
      transcript.textContent = showTranslated && translatedLang
        ? (current.translations?.[translatedLang] || current.full_transcript || "")
        : (current.full_transcript || "");
      root.appendChild(transcript);

      // One compact action row: Translate | .txt | Delete.
      const actions = document.createElement("div");
      actions.className = "history-actions";
      const translateDropdown = NS.makeDropdown(
        NS.constants.LANGUAGES, translatedLang || "es", "Translate", async (code) => {
          if (busy) return;
          translatedLang = code;
          if (current.translations?.[code]) { showTranslated = true; render(); return; }
          busy = "translate";
          render();
          statusLine("Translating…");
          try {
            const data = await api(
              `${NS.sonarisConfig.historyUrl(current.id)}/translate`,
              { method: "POST", body: { target_lang: code } },
            );
            current.translations = { ...(current.translations || {}), [code]: data.translated_text };
            showTranslated = true;
          } catch (e) { statusLine(e?.message || "Translation failed."); }
          busy = null;
          render();
        },
      );
      actions.appendChild(translateDropdown.el);
      const downloadBtn = document.createElement("button");
      downloadBtn.type = "button";
      downloadBtn.className = "history-btn";
      downloadBtn.innerHTML = `${NS.icons?.download || ""} .txt`;
      downloadBtn.addEventListener("click", () => {
        const lang = translatedLang;
        downloadTxt(current, lang ? current.translations?.[lang] : null, lang);
      });
      actions.appendChild(downloadBtn);
      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "history-btn history-btn--danger";
      deleteBtn.innerHTML = `${NS.icons?.trash || ""} Delete`;
      deleteBtn.addEventListener("click", async () => {
        if (busy) return;
        deleteBtn.disabled = true;
        try {
          await api(NS.sonarisConfig.historyUrl(current.id), { method: "DELETE" });
          NS.closeHistoryDetail?.();
        } catch (e) { statusLine(e?.message || "Delete failed."); deleteBtn.disabled = false; }
      });
      actions.appendChild(deleteBtn);
      root.appendChild(actions);
    }

    return {
      el: root,
      render,
      get current() { return current; },
      async open(id) {
        statusLine("Loading…");
        try {
          current = await api(NS.sonarisConfig.historyUrl(id));
          showTranslated = false;
          translatedLang = Object.keys(current.translations || {})[0] || "es";
          render();
        } catch (e) {
          current = null;
          render();
          statusLine(e?.message || "Could not load session.");
        }
      },
    };
  };

  NS.openHistoryDetail = async function (id) {
    if (!S.historyDetail || !NS.isSignedIn?.()) return;
    S.view = "detail";
    S.historyMenu?.close?.();
    S.historyDetail.el.hidden = false;
    // display beats [hidden] for .sonaris-body/.sonaris-statusbar, so hide
    // them via style instead of the hidden attribute.
    if (S.body) S.body.style.display = "none";
    if (S.statusBar) S.statusBar.style.display = "none";
    S.historyBtn?.classList.add("is-active");
    await S.historyDetail.open(id);
  };

  NS.closeHistoryDetail = function () {
    if (!S.historyDetail) return;
    S.view = "live";
    S.historyDetail.el.hidden = true;
    if (S.body) S.body.style.display = "";
    if (S.statusBar) S.statusBar.style.display = "";
    S.historyBtn?.classList.remove("is-active");
    S.historyMenu?.close?.();
  };
})();
