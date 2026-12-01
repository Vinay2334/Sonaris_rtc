// Hamburger button + user-menu popup for the subtitle window's top bar.
//
// createUserMenu({ onOpenChange }) -> { button, popup, open, close, toggle,
// destroy }. The popup is a second panel in the subtitle window's visual
// style, holding: account (Sign in / Sign out), quota usage, and user plan.
// All state comes from lib/user-store.js; all controls are the shadcn-style
// primitives from components/ui.js.
(function () {
  const NS = (window.SonarisOverlay = window.SonarisOverlay || {});

  function createUserMenu({ onOpenChange } = {}) {
    const { ui, icons, userStore } = NS;
    let isOpen = false;
    let destroyed = false;

    const button = ui.el("button", "sonaris-hamburger-btn");
    button.type = "button";
    button.title = "Menu";
    button.setAttribute("aria-label", "Open menu");
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-expanded", "false");
    button.innerHTML = icons.menu;

    const popup = ui.el("div", "sonaris-user-menu");
    popup.setAttribute("role", "dialog");
    popup.setAttribute("aria-label", "Sonaris menu");

    function sectionLabel(icon, text) {
      const label = ui.el("div", "um-section-label");
      const span = ui.el("span");
      span.innerHTML = icon;
      label.append(span, ui.el("span", null, text));
      return label;
    }

    function render() {
      if (destroyed) return;
      const s = userStore.getState();
      const { usedMinutes: used, limitMinutes: limit, remainingMinutes } = userStore.quotaMinutes(s);
      popup.replaceChildren();

      // Account
      const head = ui.el("div", "um-head");
      head.appendChild(ui.avatar(s.user?.initials || "G"));
      const headText = ui.el("div", "um-head-text");
      headText.append(
        ui.el("div", "um-name", s.user?.name || "Guest"),
        ui.el("div", "um-email", s.user?.email || "Not signed in"),
      );
      head.append(headText, ui.badge(s.plan.name, s.signedIn ? "default" : "secondary"));
      popup.appendChild(head);
      popup.appendChild(ui.el("div", "um-stack")).append(
        s.signedIn
          ? ui.button({ variant: "secondary", label: "Sign out", icon: icons.logOut, onClick: () => userStore.signOut() })
          : ui.button({ variant: "default", label: "Sign in", icon: icons.logIn, onClick: () => {
              // Auth lives on the separate sign-in page: close the menu
              // and ask the worker to open it for this tab.
              setOpen(false);
              try {
                chrome.runtime?.sendMessage({ type: "open-signin" });
              } catch (e) { /* extension context gone */ }
            } }),
      );

      // Quota presentation adapts to tier + usage (display only: caps and
      // billing stay backend-side). Free keeps the prominent QUOTA section
      // above the plan card; paid tiers tuck a low-key usage row below the
      // plan card, turning amber with an inline upgrade link at >= 80%.
      const planKey = String(s.plan?.name || "Free").trim().toLowerCase();
      const isPaid = planKey === "starter" || planKey === "pro" || planKey === "studio";
      const limitSeconds = Number(s.quota?.limitSeconds) || 0;
      const usedSeconds = Number(s.quota?.usedSeconds) || 0;
      const usageRatio = limitSeconds > 0 ? usedSeconds / limitSeconds : 0;
      const isWarning = isPaid && usageRatio >= 0.8;
      // Upgrade points at the plan one step above the current one in
      // catalog order (hidden on the top plan): Free -> Starter -> Pro -> Studio.
      const target = userStore.getUpgradeTarget?.(s.plan.name) ?? null;

      function renderQuotaProminent() {
        popup.appendChild(ui.separator());
        popup.appendChild(sectionLabel(icons.gauge, "Quota"));
        const quotaRow = ui.el("div", "um-row");
        quotaRow.append(
          ui.el("span", "um-value", "Subtitle minutes"),
          ui.el("span", "um-value", `${used} / ${limit} min`),
        );
        popup.append(
          quotaRow,
          ui.progress(used, limit, "cyan"),
          ui.el("div", "um-muted", `${remainingMinutes} min remaining`),
        );
      }

      function renderPlanCard() {
        popup.appendChild(ui.separator());
        popup.appendChild(sectionLabel(icons.crown, "User plan"));
        const planRow = ui.el("div", "um-plan-row");
        const planText = ui.el("div");
        planText.append(
          ui.el("div", "um-value", `${s.plan.name} plan · ${s.plan.priceLabel}`),
          ui.el("div", "um-muted", s.plan.tagline),
        );
        planRow.append(planText, ui.badge(s.plan.name, "outline"));
        popup.appendChild(planRow);
        if (target) {
          const upgrade = ui.el("div", "um-stack");
          upgrade.appendChild(ui.button({
            variant: "default", label: `Upgrade to ${target.name}`, icon: icons.zap,
            onClick: () => userStore.upgrade(),
          }));
          popup.appendChild(upgrade);
        }
      }

      function renderUsageCompact() {
        const usage = ui.el("div", "um-usage" + (isWarning ? " um-usage--warning" : " um-usage--calm"));
        if (isWarning) {
          const usageRow = ui.el("div", "um-row");
          usageRow.appendChild(
            ui.el("span", "um-remaining--warning", `${remainingMinutes} min left today`),
          );
          // Starter/Pro near the daily cap get a subtle inline upsell;
          // Studio (top plan) has no target and shows none.
          if (target && (planKey === "starter" || planKey === "pro")) {
            const link = ui.el("a", "um-upgrade-link", `Upgrade to ${target.name}`);
            link.setAttribute("href", "#");
            link.addEventListener("click", (e) => {
              e.preventDefault();
              e.stopPropagation();
              userStore.upgrade();
            });
            usageRow.appendChild(link);
          }
          usage.append(usageRow, ui.progress(used, limit, "amber"));
        } else {
          usage.append(
            ui.el("div", "um-usage-row", `Daily usage: ${used} / ${limit} min (resets daily)`),
            ui.progress(used, limit, "slate"),
          );
        }
        popup.appendChild(usage);
      }

      if (!isPaid) {
        renderQuotaProminent();
        renderPlanCard();
      } else {
        renderPlanCard();
        renderUsageCompact();
      }

      // Support: plain-text email row so users can reach us from the overlay.
      popup.appendChild(ui.separator());
      const supportRow = ui.el("div", "um-row");
      const email = (NS.constants && NS.constants.SUPPORT_EMAIL) || "support@sonaris.cc";
      supportRow.append(
        ui.el("span", "um-muted", "Need help?"),
        ui.el("span", "um-support-email", email),
      );
      popup.appendChild(supportRow);
    }

    function setOpen(next) {
      if (destroyed || next === isOpen) return;
      // Signed out: the menu must not open (sign-in lives in the gate).
      if (next && !userStore.getState()?.signedIn) return;
      isOpen = next;
      popup.classList.toggle("is-open", isOpen);
      button.setAttribute("aria-expanded", String(isOpen));
      button.setAttribute("aria-label", isOpen ? "Close menu" : "Open menu");
      onOpenChange?.(isOpen);
      if (isOpen) {
        render();
        // Pull the live plan + quota (a dashboard plan change or a
        // just-finished session shows up the next time the menu opens).
        // The catalog refresh re-renders through the store subscription
        // once the upgrade target resolves.
        try {
          userStore.refreshQuota?.()?.catch?.(() => {});
          userStore.refreshPlans?.()?.catch?.(() => {});
        } catch (e) { /* stale numbers stay until the next open */ }
      }
    }

    button.addEventListener("click", (e) => { e.stopPropagation(); setOpen(!isOpen); });
    button.addEventListener("keydown", (e) => { if (e.key === "Escape") setOpen(false); });
    popup.addEventListener("pointerdown", (e) => e.stopPropagation());
    popup.addEventListener("keydown", (e) => { if (e.key === "Escape") { setOpen(false); button.focus(); } });

    // Sign-out while open must close the menu instead of re-rendering
    // a signed-out view behind the open popup.
    function handleStoreUpdate(nextState) {
      const signedIn = !!(nextState?.signedIn ?? userStore.getState()?.signedIn);
      if (!signedIn) {
        if (isOpen) setOpen(false);
        else render();
        return;
      }
      render();
    }

    const unsubscribe = userStore.subscribe(handleStoreUpdate);
    userStore.load(handleStoreUpdate);
    render();

    return {
      button, popup,
      open: () => setOpen(true),
      close: () => setOpen(false),
      toggle: () => setOpen(!isOpen),
      isOpen: () => isOpen,
      destroy() { destroyed = true; unsubscribe(); setOpen(false); },
    };
  }

  NS.createUserMenu = createUserMenu;
})();
