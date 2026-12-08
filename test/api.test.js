import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = path.resolve(import.meta.dirname, "..");
const ADMIN_TOKEN = "test-admin-token";

async function startServer(extraEnv = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "aurivex-test-"));
  const child = spawn(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", "server.js"],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: "0",
        HOST: "127.0.0.1",
        DATA_DIR: dataDir,
        ADMIN_TOKEN,
        TELEGRAM_BOT_TOKEN: "",
        ...extraEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let output = "";
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`server startup timed out\n${output}`));
    }, 10000);

    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
      const match = output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    child.stderr.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited with ${code}\n${output}`));
    });
  });

  return { child, dataDir, baseUrl: `http://127.0.0.1:${port}` };
}

async function stopServer(server) {
  if (server.child.exitCode === null) {
    server.child.kill("SIGTERM");
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        server.child.kill("SIGKILL");
        resolve();
      }, 3000);
      server.child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  await rm(server.dataDir, { recursive: true, force: true });
}

function makeClient(baseUrl, initData = "", defaultHeaders = {}) {
  let cookie = "";

  return {
    get cookie() {
      return cookie;
    },
    async request(pathname, options = {}) {
      const headers = { ...defaultHeaders, ...(options.headers || {}) };
      if (cookie) headers.cookie = cookie;
      if (initData) headers["x-telegram-init-data"] = initData;

      const response = await fetch(baseUrl + pathname, { ...options, headers });
      const setCookies =
        typeof response.headers.getSetCookie === "function"
          ? response.headers.getSetCookie()
          : [];

      for (const value of setCookies) {
        const pair = value.split(";")[0];
        if (pair.startsWith("aurivex_sid=")) cookie = pair;
      }

      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      return { response, body };
    },
    async json(pathname, method, body) {
      return this.request(pathname, {
        method,
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
    },
  };
}

function buildTelegramInitData(botToken, user, authDate = Math.floor(Date.now() / 1000)) {
  const params = new URLSearchParams({
    auth_date: String(authDate),
    query_id: "AAHdF6IQAAAAAN0Xoha",
    user: JSON.stringify(user),
  });

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secret = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = crypto
    .createHmac("sha256", secret)
    .update(dataCheckString)
    .digest("hex");

  params.set("hash", hash);
  return params.toString();
}

test("AURIVEX demo API flow", async (t) => {
  const server = await startServer();
  t.after(() => stopServer(server));
  const client = makeClient(server.baseUrl);
  const admin = makeClient(server.baseUrl, "", { "x-admin-token": ADMIN_TOKEN });

  await t.test("serves health, static pages, and demo flags", async () => {
    const health = await client.request("/api/health");
    assert.equal(health.response.status, 200);
    assert.equal(health.body.demo, true);
    assert.equal(health.body.simulated, true);
    assert.equal(health.body.paymentsEnabled, false);

    for (const [pathname, needle] of [
      ["/", /AURIVEX/],
      ["/admin", /Demo admin console/],
    ]) {
      const response = await fetch(server.baseUrl + pathname);
      assert.equal(response.status, 200);
      assert.match(await response.text(), needle);
    }

    for (const asset of ["/app.js", "/styles.css", "/admin.js", "/admin.css"]) {
      const response = await fetch(server.baseUrl + asset);
      assert.equal(response.status, 200, `${asset} should be served`);
    }

    const traversal = await fetch(server.baseUrl + "/server.js");
    assert.equal(traversal.status, 404);
  });

  await t.test("creates a per-user demo account", async () => {
    const { response, body } = await client.request("/api/state");
    assert.equal(response.status, 200);
    assert.equal(body.demo, true);
    assert.equal(body.simulated, true);
    assert.equal(body.paymentsEnabled, false);
    assert.equal(body.user.displayName, "Demo Visitor");
    assert.equal(body.user.identityType, "demo");
    assert.equal(body.account.balance, 10000);
    assert.equal(body.account.locked, 0);
    assert.equal(body.plans.length, 8);
    assert.equal(body.proposals.length, 0);
    assert.equal(body.investments.length, 0);
    assert.ok(client.cookie.startsWith("aurivex_sid="));
  });

  await t.test("updates the display name", async () => {
    const updated = await client.json("/api/me", "PATCH", {
      displayName: "Test Trader",
    });
    assert.equal(updated.response.status, 200);
    assert.equal(updated.body.user.displayName, "Test Trader");
  });

  await t.test("saves proposals idempotently", async () => {
    const saved = await client.json("/api/proposals", "POST", { planId: 1 });
    assert.equal(saved.response.status, 201);
    assert.equal(saved.body.result.created, true);
    assert.equal(saved.body.proposals.length, 1);
    assert.equal(saved.body.proposals[0].name, "Starter");
    assert.equal(saved.body.summary.savedCount, 1);

    const again = await client.json("/api/proposals", "POST", { planId: 1 });
    assert.equal(again.response.status, 200);
    assert.equal(again.body.result.created, false);
    assert.equal(again.body.proposals.length, 1);
  });

  await t.test("creates a simulated investment and deducts the balance", async () => {
    const investment = await client.json("/api/investments", "POST", { planId: 1 });
    assert.equal(investment.response.status, 201);
    assert.equal(investment.body.account.balance, 9800);
    assert.equal(investment.body.investments.length, 1);
    assert.equal(investment.body.investments[0].status, "pending_review");
    assert.equal(investment.body.investments[0].events.length, 1);
    assert.equal(investment.body.investments[0].amount, 200);
    assert.equal(investment.body.investments[0].expectedPayout, 400);
  });

  await t.test("admin can approve a simulated deposit", async () => {
    const deposit = await client.json("/api/deposits", "POST", {
      amount: 500,
      method: "simulated-bank",
    });
    assert.equal(deposit.response.status, 201);
    assert.equal(deposit.body.account.balance, 9800);
    assert.equal(deposit.body.deposits[0].status, "pending");

    const unauthorized = await client.request("/api/admin/overview");
    assert.equal(unauthorized.response.status, 401);

    const overview = await admin.request("/api/admin/overview");
    assert.equal(overview.response.status, 200);
    assert.equal(overview.body.stats.users, 1);
    assert.equal(overview.body.stats.pendingDeposits, 1);

    const reviewed = await admin.json(
      `/api/admin/deposits/${deposit.body.deposits[0].id}/review`,
      "POST",
      { decision: "approve" },
    );
    assert.equal(reviewed.response.status, 200);
    assert.equal(reviewed.body.result.status, "approved");

    const state = await client.request("/api/state");
    assert.equal(state.body.account.balance, 10300);
  });

  await t.test("admin can approve a simulated withdrawal", async () => {
    const withdrawal = await client.json("/api/withdrawals", "POST", { amount: 300 });
    assert.equal(withdrawal.response.status, 201);
    assert.equal(withdrawal.body.account.balance, 10000);
    assert.equal(withdrawal.body.account.locked, 300);
    assert.equal(withdrawal.body.withdrawals[0].status, "pending");

    const reviewed = await admin.json(
      `/api/admin/withdrawals/${withdrawal.body.withdrawals[0].id}/review`,
      "POST",
      { decision: "approve" },
    );
    assert.equal(reviewed.response.status, 200);
    assert.equal(reviewed.body.result.status, "approved");

    const state = await client.request("/api/state");
    assert.equal(state.body.account.balance, 10000);
    assert.equal(state.body.account.locked, 0);
  });

  await t.test("runs the investment review lifecycle and credits a demo payout", async () => {
    let state = await client.request("/api/state");
    const investmentId = state.body.investments[0].id;

    for (const action of ["approve", "activate", "complete"]) {
      const reviewed = await admin.json(
        `/api/admin/investments/${investmentId}/status`,
        "POST",
        { action },
      );
      assert.equal(reviewed.response.status, 200, `${action} should succeed`);

      state = await client.request("/api/state");
      const expected = {
        approve: "approved",
        activate: "active",
        complete: "completed",
      }[action];
      assert.equal(state.body.investments[0].status, expected);
    }

    assert.equal(state.body.account.balance, 10400);
    assert.equal(state.body.investments[0].events.length, 4);
    assert.equal(state.body.summary.completedInvestments, 1);
  });

  await t.test("rejecting an investment refunds the simulated amount", async () => {
    const created = await client.json("/api/investments", "POST", { planId: 2 });
    assert.equal(created.response.status, 201);
    assert.equal(created.body.account.balance, 9900);

    const pending = created.body.investments.find(
      (investment) => investment.status === "pending_review",
    );
    assert.ok(pending);

    const rejected = await admin.json(
      `/api/admin/investments/${pending.id}/status`,
      "POST",
      { action: "reject", note: "Demo rejection" },
    );
    assert.equal(rejected.response.status, 200);

    const state = await client.request("/api/state");
    const record = state.body.investments.find((item) => item.id === pending.id);
    assert.equal(record.status, "rejected");
    assert.equal(record.reviewNote, "Demo rejection");
    assert.equal(state.body.account.balance, 10400);

    const invalidTransition = await admin.json(
      `/api/admin/investments/${pending.id}/status`,
      "POST",
      { action: "activate" },
    );
    assert.equal(invalidTransition.response.status, 409);
  });

  await t.test("rejecting wallet requests returns simulated funds", async () => {
    const withdrawal = await client.json("/api/withdrawals", "POST", { amount: 100 });
    assert.equal(withdrawal.response.status, 201);
    assert.equal(withdrawal.body.account.balance, 10300);
    assert.equal(withdrawal.body.account.locked, 100);

    const rejectedWithdrawal = await admin.json(
      `/api/admin/withdrawals/${withdrawal.body.withdrawals[0].id}/review`,
      "POST",
      { decision: "reject" },
    );
    assert.equal(rejectedWithdrawal.response.status, 200);

    let state = await client.request("/api/state");
    assert.equal(state.body.account.balance, 10400);
    assert.equal(state.body.account.locked, 0);
    assert.equal(state.body.withdrawals[0].status, "rejected");

    const deposit = await client.json("/api/deposits", "POST", {
      amount: 50,
      method: "simulated-card",
    });
    assert.equal(deposit.response.status, 201);

    const rejectedDeposit = await admin.json(
      `/api/admin/deposits/${deposit.body.deposits[0].id}/review`,
      "POST",
      { decision: "reject" },
    );
    assert.equal(rejectedDeposit.response.status, 200);

    state = await client.request("/api/state");
    assert.equal(state.body.account.balance, 10400);
    assert.equal(state.body.deposits[0].status, "rejected");
  });

  await t.test("validates demo inputs", async () => {
    const badAmount = await client.json("/api/deposits", "POST", {
      amount: 0,
      method: "simulated-bank",
    });
    assert.equal(badAmount.response.status, 400);

    const badMethod = await client.json("/api/deposits", "POST", {
      amount: 100,
      method: "real-bank",
    });
    assert.equal(badMethod.response.status, 400);

    const badPlan = await client.json("/api/investments", "POST", { planId: 9999 });
    assert.equal(badPlan.response.status, 404);

    const overdraw = await client.json("/api/withdrawals", "POST", {
      amount: 999999,
    });
    assert.equal(overdraw.response.status, 400);

    const badJson = await client.request("/api/proposals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    assert.equal(badJson.response.status, 400);
  });

  await t.test("removes and clears saved proposals", async () => {
    let state = await client.request("/api/state");
    const proposalId = state.body.proposals[0].id;

    const removed = await client.json(`/api/proposals/${proposalId}`, "DELETE");
    assert.equal(removed.response.status, 200);
    assert.equal(removed.body.proposals.length, 0);

    await client.json("/api/proposals", "POST", { slug: "gold" });
    const cleared = await client.json("/api/proposals", "DELETE");
    assert.equal(cleared.response.status, 200);
    assert.equal(cleared.body.proposals.length, 0);
  });
});

test("Telegram initData authentication", async (t) => {
  const botToken = "123456:TEST-BOT-TOKEN";
  const server = await startServer({ TELEGRAM_BOT_TOKEN: botToken });
  t.after(() => stopServer(server));

  const user = {
    id: 424242,
    first_name: "Ada",
    last_name: "Lovelace",
    username: "ada",
  };
  const initData = buildTelegramInitData(botToken, user);

  await t.test("creates a Telegram-linked account without a session cookie", async () => {
    const client = makeClient(server.baseUrl, initData);
    const { response, body } = await client.request("/api/state");
    assert.equal(response.status, 200);
    assert.equal(body.user.displayName, "Ada Lovelace");
    assert.equal(body.user.username, "ada");
    assert.equal(body.user.identityType, "telegram");
    assert.equal(client.cookie, "");
  });

  await t.test("shares data across clients with the same Telegram identity", async () => {
    const first = makeClient(server.baseUrl, initData);
    const second = makeClient(server.baseUrl, initData);

    const saved = await first.json("/api/proposals", "POST", { planId: 1 });
    assert.equal(saved.response.status, 201);

    const other = await second.request("/api/state");
    assert.equal(other.response.status, 200);
    assert.equal(other.body.proposals.length, 1);
    assert.equal(other.body.user.id, saved.body.user.id);
  });

  await t.test("rejects invalid and stale initData", async () => {
    const invalid = makeClient(server.baseUrl, "auth_date=1&user=%7B%7D&hash=deadbeef");
    const invalidResponse = await invalid.request("/api/state");
    assert.equal(invalidResponse.response.status, 401);

    const stale = buildTelegramInitData(
      botToken,
      user,
      Math.floor(Date.now() / 1000) - 172800,
    );
    const staleResponse = await makeClient(server.baseUrl, stale).request("/api/state");
    assert.equal(staleResponse.response.status, 401);
  });
});
