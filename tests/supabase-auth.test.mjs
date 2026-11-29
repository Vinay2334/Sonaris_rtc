// Coverage for the fetch-based Supabase Auth client: email sign-in,
// session persistence across restarts, pre-expiry refresh, and logout.
// Classic scripts in a vm; no network (fetch stubbed).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const USER = { id: "u-9", email: "grace@sonaris.local", user_metadata: { full_name: "Grace Hopper" } };

function loadAuth({ stored = {}, identity = null, refreshStatus = 200, refreshThrows = false, siteUrl } = {}) {
  const calls = [];
  const window = {};
  const chromeStub = {
    storage: {
      local: {
        get: async (keys) => ({ [keys]: stored[keys] }),
        set: async (obj) => Object.assign(stored, obj),
        remove: async (key) => delete stored[key],
      },
    },
  };
  if (identity) chromeStub.identity = identity;
  const context = vm.createContext({
    window, structuredClone, console, chrome: chromeStub,
    fetch: async (url, opts = {}) => {
      calls.push(String(url));
      const u = String(url);
      const ok = (data) => ({ ok: true, status: 200, json: async () => data });
      if (u.includes("/signup")) {
        return ok({ access_token: "new-atk", refresh_token: "new-rtk", expires_in: 3600, user: USER });
      }
      if (u.includes("grant_type=password")) {
        return ok({ access_token: "atk", refresh_token: "rtk", expires_in: 3600, user: USER });
      }
      if (u.includes("grant_type=refresh_token")) {
        if (refreshThrows) throw new TypeError("fetch failed");
        if (refreshStatus !== 200) {
          return { ok: false, status: refreshStatus, json: async () => ({}) };
        }
        return ok({ access_token: "atk2", refresh_token: "rtk2", expires_in: 3600, user: USER });
      }
      if (u.includes("/auth/v1/user")) return ok(USER);
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });
  for (const file of ["lib/supabase-config.js", "lib/supabase-auth.js"]) {
    vm.runInContext(readFileSync(new URL(`../src/caption-overlay/${file}`, import.meta.url), "utf8"), context);
  }
  if (siteUrl !== undefined) window.SonarisOverlay.sonarisConfig.SITE_URL = siteUrl;
  return { auth: window.SonarisOverlay.supabaseAuth, stored, calls };
}

test("signup passes the verify-page redirect URL", async () => {
  const { auth, calls } = loadAuth();
  await auth.load();
  await auth.signUp("ada@sonaris.local", "pw", "Ada", "Lovelace");
  const signupCall = calls.find((u) => u.includes("/auth/v1/signup"));
  assert.ok(signupCall);
  assert.ok(
    signupCall.includes(`redirect_to=${encodeURIComponent("http://localhost:8080/verify.html")}`),
    `signup URL missed the verify redirect: ${signupCall}`,
  );
});

test("signup redirect strips trailing slashes, omits when unconfigured", async () => {
  const custom = loadAuth({ siteUrl: "https://example.com/" });
  await custom.auth.load();
  await custom.auth.signUp("a@example.com", "pw", "A", "B");
  const customCall = custom.calls.find((u) => u.includes("/auth/v1/signup"));
  assert.ok(
    customCall.includes(`redirect_to=${encodeURIComponent("https://example.com/verify.html")}`),
    `trailing slash leaked into the redirect: ${customCall}`,
  );

  const bare = loadAuth({ siteUrl: "" });
  await bare.auth.load();
  await bare.auth.signUp("a@example.com", "pw", "A", "B");
  const bareCall = bare.calls.find((u) => u.includes("/auth/v1/signup"));
  assert.ok(bareCall && !bareCall.includes("redirect_to"), `unconfigured site sent a redirect: ${bareCall}`);
});

test("email sign-in persists the session", async () => {
  const { auth, stored } = loadAuth();
  await auth.load();
  await auth.signInWithPassword("grace@sonaris.local", "pw");
  assert.equal((await auth.getAccessToken()), "atk");
  assert.equal(stored.sonarisSupabaseSession.access_token, "atk");
});

test("session restores across restarts and refreshes before expiry", async () => {
  const first = loadAuth();
  await first.auth.load();
  await first.auth.signInWithPassword("grace@sonaris.local", "pw");
  // Simulate a restart with a nearly-expired session.
  const second = loadAuth({
    stored: {
      sonarisSupabaseSession: {
        ...first.stored.sonarisSupabaseSession,
        expires_at: Date.now() + 1000,
      },
    },
  });
  await second.auth.load();
  assert.equal(await second.auth.getAccessToken(), "atk2");
  assert.ok(second.calls.some((u) => u.includes("grant_type=refresh_token")));
});

test("load keeps the session when the refresh fails transiently", async () => {
  const expired = {
    access_token: "old-atk", refresh_token: "rtk",
    expires_at: Date.now() - 1000, user: USER,
  };
  const { auth, stored } = loadAuth({
    stored: { sonarisSupabaseSession: expired }, refreshStatus: 500,
  });
  await auth.load();
  // A hiccup at startup must not discard the grant: memory and storage
  // keep it, and the next access retries the refresh.
  assert.equal(auth.getSession()?.access_token, "old-atk");
  assert.equal(stored.sonarisSupabaseSession.access_token, "old-atk");
});

test("load keeps the session when the refresh throws (offline)", async () => {
  const expired = {
    access_token: "old-atk", refresh_token: "rtk",
    expires_at: Date.now() - 1000, user: USER,
  };
  const { auth, stored } = loadAuth({
    stored: { sonarisSupabaseSession: expired }, refreshThrows: true,
  });
  await auth.load();
  assert.equal(auth.getSession()?.access_token, "old-atk");
  assert.equal(stored.sonarisSupabaseSession.access_token, "old-atk");
});

test("refreshSession forces a refresh outside the skew window", async () => {
  const fresh = {
    access_token: "atk", refresh_token: "rtk",
    expires_at: Date.now() + 3600 * 1000, user: USER,
  };
  const { auth, stored, calls } = loadAuth({
    stored: { sonarisSupabaseSession: fresh },
  });
  await auth.load();
  assert.equal(calls.filter((u) => u.includes("grant_type=refresh_token")).length, 0);
  const s = await auth.refreshSession();
  assert.equal(s.access_token, "atk2");
  assert.equal(stored.sonarisSupabaseSession.access_token, "atk2");
  assert.equal(stored.sonarisSupabaseSession.refresh_token, "rtk2");
});

test("refreshSession reports a rejected grant by clearing the session", async () => {
  const fresh = {
    access_token: "atk", refresh_token: "rtk",
    expires_at: Date.now() + 3600 * 1000, user: USER,
  };
  const { auth, stored } = loadAuth({
    stored: { sonarisSupabaseSession: fresh }, refreshStatus: 401,
  });
  await auth.load();
  assert.equal(await auth.refreshSession(), null);
  assert.equal(auth.getSession(), null);
  assert.equal(stored.sonarisSupabaseSession, undefined);
});

test("refreshSession keeps the session on transient failure", async () => {
  const fresh = {
    access_token: "atk", refresh_token: "rtk",
    expires_at: Date.now() + 3600 * 1000, user: USER,
  };
  const { auth, stored } = loadAuth({
    stored: { sonarisSupabaseSession: fresh }, refreshStatus: 500,
  });
  await auth.load();
  assert.equal(await auth.refreshSession(), null);
  assert.equal(auth.getSession()?.access_token, "atk");
  assert.equal(stored.sonarisSupabaseSession.access_token, "atk");
});

test("logout clears the persisted session", async () => {
  const { auth, stored } = loadAuth();
  await auth.load();
  await auth.signInWithPassword("grace@sonaris.local", "pw");
  await auth.signOut();
  assert.equal(auth.getSession(), null);
  assert.equal(stored.sonarisSupabaseSession, undefined);
  assert.equal(await auth.getAccessToken(), null);
});

test("google without an identity runtime fails clearly", async () => {
  const { auth } = loadAuth();
  await auth.load();
  await assert.rejects(auth.signInWithGoogle(), /Chromium extension runtime/);
});
