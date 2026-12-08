/**
 * AURIVEX TRADING BOT — demo backend.
 *
 * DEMO ONLY. This server backs a simulated Telegram Mini App:
 *   - Telegram WebApp identity (initData validation when a bot token is set)
 *   - per-user demo accounts and balances
 *   - submitted package proposals and a saved watchlist
 *   - simulated investment records with company review status
 *   - simulated deposit / withdrawal requests managed by a demo admin
 *
 * There are NO real payment rails, bank integrations, wallet addresses,
 * card fields, deposits, payouts, or withdrawals. Every balance change is
 * fictional and stored only in the local SQLite demo database.
 *
 * Do not deploy this as a real investment product.
 */

import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number.parseInt(process.env.PORT ?? "3000", 10);
const HOST = process.env.HOST ?? "127.0.0.1";
const DATA_DIR = path.resolve(process.env.DATA_DIR ?? path.join(__dirname, "data"));
const DB_PATH = path.join(DATA_DIR, "aurivex.db");
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN ?? "";
const PUBLIC_URL = (process.env.PUBLIC_URL ?? "").replace(/\/+$/, "");
const BOT_LAUNCHER_ENABLED = Boolean(BOT_TOKEN && PUBLIC_URL);
let botOffset = 0;
let botRunning = false;
const TELEGRAM_MAX_AGE_SECONDS = Number.parseInt(
  process.env.TELEGRAM_MAX_AGE_SECONDS ?? "86400",
  10,
);
const COOKIE_SECURE = process.env.COOKIE_SECURE === "1";
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || crypto.randomBytes(24).toString("hex");
const ADMIN_TOKEN_FROM_ENV = Boolean(process.env.ADMIN_TOKEN);

const SESSION_COOKIE = "aurivex_sid";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
const MAX_BODY_BYTES = 16 * 1024;
const DEMO_STARTING_BALANCE_CENTS = 1000000; // €10,000.00, simulated
const MAX_DEMO_AMOUNT_CENTS = 100000000; // €1,000,000.00 per request

const DEMO_DEPOSIT_METHODS = {
  "simulated-bank": "Simulated bank transfer",
  "simulated-card": "Simulated card",
  "simulated-crypto": "Simulated crypto",
};

const SEED_PLANS = [
  { slug: "starter", name: "Starter", amount: 200, payout: 400, roi: 100 },
  { slug: "silver", name: "Silver", amount: 500, payout: 2500, roi: 400 },
  { slug: "gold", name: "Gold", amount: 1000, payout: 10000, roi: 900 },
  { slug: "platinum", name: "Platinum", amount: 2000, payout: 40000, roi: 1900 },
  { slug: "diamond", name: "Diamond", amount: 3000, payout: 90000, roi: 2900 },
  { slug: "elite", name: "Elite", amount: 5000, payout: 250000, roi: 4900 },
  { slug: "premium", name: "Premium", amount: 7500, payout: 562500, roi: 7400 },
  { slug: "ultimate", name: "Ultimate", amount: 10000, payout: 1000000, roi: 9900 },
];

const STATIC_ROUTES = new Map([
  ["/", { file: "index.html", type: "text/html; charset=utf-8" }],
  ["/index.html", { file: "index.html", type: "text/html; charset=utf-8" }],
  ["/app.js", { file: "app.js", type: "text/javascript; charset=utf-8" }],
  ["/styles.css", { file: "styles.css", type: "text/css; charset=utf-8" }],
  ["/admin", { file: "admin.html", type: "text/html; charset=utf-8" }],
  ["/admin.html", { file: "admin.html", type: "text/html; charset=utf-8" }],
  ["/admin.js", { file: "admin.js", type: "text/javascript; charset=utf-8" }],
  ["/admin.css", { file: "admin.css", type: "text/css; charset=utf-8" }],
]);

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://telegram.org",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; "),
};

class HttpError extends Error {
  constructor(status, code, message = code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const fail = (status, code, message) => new HttpError(status, code, message);

fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
`);

// The first version of the demo stored proposals by a cookie key. This demo
// build has proper users, so drop that old watchlist table if it exists.
const oldProposals = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'proposals'")
  .get();
if (oldProposals) {
  const columns = db.prepare("PRAGMA table_info(proposals)").all();
  if (!columns.some((column) => column.name === "user_id")) {
    db.exec("DROP TABLE proposals");
  }
}

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    identity_key TEXT NOT NULL UNIQUE,
    identity_type TEXT NOT NULL,
    telegram_id TEXT,
    display_name TEXT NOT NULL,
    username TEXT,
    balance_cents INTEGER NOT NULL DEFAULT 1000000,
    locked_cents INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    payout_cents INTEGER NOT NULL,
    roi_percent REAL NOT NULL,
    currency TEXT NOT NULL DEFAULT 'EUR',
    status TEXT NOT NULL DEFAULT 'pending_verification',
    sort_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS proposals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    UNIQUE (user_id, plan_id)
  );

  CREATE TABLE IF NOT EXISTS investments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id INTEGER NOT NULL REFERENCES plans(id),
    amount_cents INTEGER NOT NULL,
    expected_payout_cents INTEGER NOT NULL,
    roi_percent REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending_review',
    review_note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    reviewed_at TEXT,
    reviewed_by TEXT,
    started_at TEXT,
    completed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS investment_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    investment_id INTEGER NOT NULL REFERENCES investments(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS deposits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL,
    method TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    note TEXT,
    created_at TEXT NOT NULL,
    reviewed_at TEXT,
    reviewed_by TEXT
  );

  CREATE TABLE IF NOT EXISTS withdrawals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    note TEXT,
    created_at TEXT NOT NULL,
    reviewed_at TEXT,
    reviewed_by TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_proposals_user
    ON proposals (user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_investments_user
    ON investments (user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_events_investment
    ON investment_events (investment_id, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_deposits_user
    ON deposits (user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_withdrawals_user
    ON withdrawals (user_id, created_at DESC);
`);

const seedPlan = db.prepare(`
  INSERT INTO plans (slug, name, amount_cents, payout_cents, roi_percent, currency, status, sort_order)
  VALUES (?, ?, ?, ?, ?, 'EUR', 'pending_verification', ?)
  ON CONFLICT (slug) DO NOTHING
`);

db.exec("BEGIN");
try {
  SEED_PLANS.forEach((plan, index) => {
    seedPlan.run(
      plan.slug,
      plan.name,
      Math.round(plan.amount * 100),
      Math.round(plan.payout * 100),
      plan.roi,
      index,
    );
  });
  db.exec("COMMIT");
} catch (error) {
  db.exec("ROLLBACK");
  throw error;
}

const statements = {};

statements.insertUser = db.prepare(`
  INSERT INTO users (
    identity_key, identity_type, telegram_id, display_name, username,
    balance_cents, locked_cents, created_at, updated_at
  )
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (identity_key) DO NOTHING
`);
statements.userByIdentity = db.prepare("SELECT * FROM users WHERE identity_key = ?");
statements.userById = db.prepare("SELECT * FROM users WHERE id = ?");
statements.listUsers = db.prepare("SELECT * FROM users ORDER BY created_at DESC, id DESC");
statements.updateUserName = db.prepare(
  "UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?",
);
statements.addBalance = db.prepare(
  "UPDATE users SET balance_cents = balance_cents + ?, updated_at = ? WHERE id = ?",
);
statements.deductBalance = db.prepare(`
  UPDATE users
  SET balance_cents = balance_cents - ?, updated_at = ?
  WHERE id = ? AND balance_cents >= ?
`);
statements.reserveWithdrawal = db.prepare(`
  UPDATE users
  SET balance_cents = balance_cents - ?,
      locked_cents = locked_cents + ?,
      updated_at = ?
  WHERE id = ? AND balance_cents >= ?
`);
statements.settleWithdrawal = db.prepare(`
  UPDATE users
  SET locked_cents = locked_cents - ?, updated_at = ?
  WHERE id = ? AND locked_cents >= ?
`);
statements.releaseWithdrawal = db.prepare(`
  UPDATE users
  SET locked_cents = locked_cents - ?,
      balance_cents = balance_cents + ?,
      updated_at = ?
  WHERE id = ? AND locked_cents >= ?
`);

statements.listPlans = db.prepare("SELECT * FROM plans ORDER BY sort_order ASC, id ASC");
statements.planById = db.prepare("SELECT * FROM plans WHERE id = ?");
statements.planBySlug = db.prepare("SELECT * FROM plans WHERE slug = ?");

statements.listProposals = db.prepare(`
  SELECT
    pr.id AS proposal_id,
    pr.created_at,
    pl.id AS plan_id,
    pl.slug,
    pl.name,
    pl.amount_cents,
    pl.payout_cents,
    pl.roi_percent,
    pl.currency,
    pl.status
  FROM proposals pr
  JOIN plans pl ON pl.id = pr.plan_id
  WHERE pr.user_id = ?
  ORDER BY pr.created_at DESC, pr.id DESC
`);
statements.insertProposal = db.prepare(`
  INSERT INTO proposals (user_id, plan_id, created_at)
  VALUES (?, ?, ?)
  ON CONFLICT (user_id, plan_id) DO NOTHING
`);
statements.clearProposals = db.prepare("DELETE FROM proposals WHERE user_id = ?");
statements.deleteProposal = db.prepare(
  "DELETE FROM proposals WHERE user_id = ? AND id = ?",
);

statements.listInvestments = db.prepare(`
  SELECT i.*, p.slug AS plan_slug, p.name AS plan_name, p.currency
  FROM investments i
  JOIN plans p ON p.id = i.plan_id
  WHERE i.user_id = ?
  ORDER BY i.created_at DESC, i.id DESC
`);
statements.investmentById = db.prepare(`
  SELECT i.*, p.slug AS plan_slug, p.name AS plan_name, p.currency
  FROM investments i
  JOIN plans p ON p.id = i.plan_id
  WHERE i.id = ?
`);
statements.listAllInvestments = db.prepare(`
  SELECT
    i.*,
    p.slug AS plan_slug,
    p.name AS plan_name,
    p.currency,
    u.display_name AS user_name,
    u.username AS user_username
  FROM investments i
  JOIN plans p ON p.id = i.plan_id
  JOIN users u ON u.id = i.user_id
  ORDER BY i.created_at DESC, i.id DESC
`);
statements.insertInvestment = db.prepare(`
  INSERT INTO investments (
    user_id, plan_id, amount_cents, expected_payout_cents, roi_percent,
    status, review_note, created_at, updated_at
  )
  VALUES (?, ?, ?, ?, ?, 'pending_review', NULL, ?, ?)
`);
statements.updateInvestment = db.prepare(`
  UPDATE investments
  SET status = ?,
      review_note = ?,
      updated_at = ?,
      reviewed_at = ?,
      reviewed_by = ?,
      started_at = ?,
      completed_at = ?
  WHERE id = ? AND status = ?
`);

statements.listEventsForUser = db.prepare(`
  SELECT e.*
  FROM investment_events e
  JOIN investments i ON i.id = e.investment_id
  WHERE i.user_id = ?
  ORDER BY e.created_at ASC, e.id ASC
`);
statements.insertInvestmentEvent = db.prepare(`
  INSERT INTO investment_events (investment_id, status, note, created_at)
  VALUES (?, ?, ?, ?)
`);

statements.listDeposits = db.prepare(
  "SELECT * FROM deposits WHERE user_id = ? ORDER BY created_at DESC, id DESC",
);
statements.listAllDeposits = db.prepare(`
  SELECT d.*, u.display_name AS user_name, u.username AS user_username
  FROM deposits d
  JOIN users u ON u.id = d.user_id
  ORDER BY d.created_at DESC, d.id DESC
`);
statements.depositById = db.prepare("SELECT * FROM deposits WHERE id = ?");
statements.insertDeposit = db.prepare(`
  INSERT INTO deposits (user_id, amount_cents, method, status, note, created_at)
  VALUES (?, ?, ?, 'pending', NULL, ?)
`);
statements.updateDeposit = db.prepare(`
  UPDATE deposits
  SET status = ?, note = ?, reviewed_at = ?, reviewed_by = ?
  WHERE id = ? AND status = 'pending'
`);

statements.listWithdrawals = db.prepare(
  "SELECT * FROM withdrawals WHERE user_id = ? ORDER BY created_at DESC, id DESC",
);
statements.listAllWithdrawals = db.prepare(`
  SELECT w.*, u.display_name AS user_name, u.username AS user_username
  FROM withdrawals w
  JOIN users u ON u.id = w.user_id
  ORDER BY w.created_at DESC, w.id DESC
`);
statements.withdrawalById = db.prepare("SELECT * FROM withdrawals WHERE id = ?");
statements.insertWithdrawal = db.prepare(`
  INSERT INTO withdrawals (user_id, amount_cents, status, note, created_at)
  VALUES (?, ?, 'pending', NULL, ?)
`);
statements.updateWithdrawal = db.prepare(`
  UPDATE withdrawals
  SET status = ?, note = ?, reviewed_at = ?, reviewed_by = ?
  WHERE id = ? AND status = 'pending'
`);

function euros(cents) {
  return Math.round(Number(cents)) / 100;
}

function parseAmount(value) {
  const number = typeof value === "string" ? Number(value.trim()) : Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    throw fail(400, "invalid_amount", "Amount must be greater than zero");
  }
  const cents = Math.round(number * 100);
  if (cents < 1) {
    throw fail(400, "invalid_amount", "Amount is too small");
  }
  if (cents > MAX_DEMO_AMOUNT_CENTS) {
    throw fail(400, "invalid_amount", "Amount is too large for this demo");
  }
  return cents;
}

function normalizeNote(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text ? text.slice(0, 500) : null;
}

function withTransaction(fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback errors
    }
    throw error;
  }
}

function serializePlan(row) {
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    amount: euros(row.amount_cents),
    payout: euros(row.payout_cents),
    roi: Number(row.roi_percent),
    currency: row.currency,
    status: row.status,
    verified: false,
  };
}

function serializeProposal(row) {
  return {
    id: Number(row.proposal_id),
    planId: Number(row.plan_id),
    slug: row.slug,
    name: row.name,
    amount: euros(row.amount_cents),
    payout: euros(row.payout_cents),
    roi: Number(row.roi_percent),
    currency: row.currency,
    status: row.status,
    createdAt: row.created_at,
  };
}

function serializeEvent(row) {
  return {
    id: Number(row.id),
    status: row.status,
    note: row.note,
    createdAt: row.created_at,
  };
}

function serializeInvestment(row, events = []) {
  return {
    id: Number(row.id),
    planId: Number(row.plan_id),
    slug: row.plan_slug,
    name: row.plan_name,
    amount: euros(row.amount_cents),
    expectedPayout: euros(row.expected_payout_cents),
    roi: Number(row.roi_percent),
    currency: row.currency,
    status: row.status,
    reviewNote: row.review_note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    reviewedAt: row.reviewed_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    events: events.map(serializeEvent),
  };
}

function serializeAdminInvestment(row) {
  return {
    ...serializeInvestment(row),
    user: {
      id: Number(row.user_id),
      displayName: row.user_name,
      username: row.user_username,
    },
  };
}

function serializeDeposit(row) {
  return {
    id: Number(row.id),
    amount: euros(row.amount_cents),
    method: row.method,
    methodLabel: DEMO_DEPOSIT_METHODS[row.method] ?? row.method,
    status: row.status,
    note: row.note,
    createdAt: row.created_at,
    reviewedAt: row.reviewed_at,
  };
}

function serializeAdminDeposit(row) {
  return {
    ...serializeDeposit(row),
    user: {
      id: Number(row.user_id),
      displayName: row.user_name,
      username: row.user_username,
    },
  };
}

function serializeWithdrawal(row) {
  return {
    id: Number(row.id),
    amount: euros(row.amount_cents),
    status: row.status,
    note: row.note,
    createdAt: row.created_at,
    reviewedAt: row.reviewed_at,
  };
}

function serializeAdminWithdrawal(row) {
  return {
    ...serializeWithdrawal(row),
    user: {
      id: Number(row.user_id),
      displayName: row.user_name,
      username: row.user_username,
    },
  };
}

function serializeUser(row) {
  return {
    id: Number(row.id),
    displayName: row.display_name,
    username: row.username,
    identityType: row.identity_type,
    telegramId: row.telegram_id,
    createdAt: row.created_at,
  };
}

function serializeAdminUser(row) {
  return {
    ...serializeUser(row),
    balance: euros(row.balance_cents),
    locked: euros(row.locked_cents),
  };
}

function serializeAccount(row) {
  return {
    balance: euros(row.balance_cents),
    locked: euros(row.locked_cents),
    total: euros(row.balance_cents + row.locked_cents),
    currency: "EUR",
    type: "Demo",
    status: "demo",
    simulated: true,
    paymentsEnabled: false,
  };
}

function getPlans() {
  return statements.listPlans.all().map(serializePlan);
}

function getProposals(userId) {
  return statements.listProposals.all(userId).map(serializeProposal);
}

function getInvestments(userId) {
  const eventsByInvestment = new Map();
  for (const event of statements.listEventsForUser.all(userId)) {
    const key = Number(event.investment_id);
    if (!eventsByInvestment.has(key)) eventsByInvestment.set(key, []);
    eventsByInvestment.get(key).push(event);
  }
  return statements.listInvestments
    .all(userId)
    .map((row) => serializeInvestment(row, eventsByInvestment.get(Number(row.id)) ?? []));
}

function getDeposits(userId) {
  return statements.listDeposits.all(userId).map(serializeDeposit);
}

function getWithdrawals(userId) {
  return statements.listWithdrawals.all(userId).map(serializeWithdrawal);
}

function buildActivity(proposals, investments, deposits, withdrawals) {
  const items = [];

  for (const proposal of proposals) {
    items.push({
      id: `proposal-${proposal.id}`,
      type: "proposal",
      title: `Saved ${proposal.name} proposal`,
      amount: proposal.amount,
      status: "saved",
      createdAt: proposal.createdAt,
    });
  }

  for (const investment of investments) {
    items.push({
      id: `investment-${investment.id}`,
      type: "investment",
      title: `${investment.name} investment`,
      amount: investment.amount,
      status: investment.status,
      createdAt: investment.createdAt,
    });
  }

  for (const deposit of deposits) {
    items.push({
      id: `deposit-${deposit.id}`,
      type: "deposit",
      title: "Simulated deposit request",
      amount: deposit.amount,
      status: deposit.status,
      createdAt: deposit.createdAt,
    });
  }

  for (const withdrawal of withdrawals) {
    items.push({
      id: `withdrawal-${withdrawal.id}`,
      type: "withdrawal",
      title: "Simulated withdrawal request",
      amount: withdrawal.amount,
      status: withdrawal.status,
      createdAt: withdrawal.createdAt,
    });
  }

  return items
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, 12);
}

function buildSummary(proposals, investments, deposits, withdrawals) {
  return {
    savedCount: proposals.length,
    investmentCount: investments.length,
    pendingReviews: investments.filter((item) => item.status === "pending_review").length,
    activeInvestments: investments.filter((item) => item.status === "active").length,
    completedInvestments: investments.filter((item) => item.status === "completed").length,
    pendingDeposits: deposits.filter((item) => item.status === "pending").length,
    pendingWithdrawals: withdrawals.filter((item) => item.status === "pending").length,
    totalCommitted: investments
      .filter((item) => !["rejected", "cancelled"].includes(item.status))
      .reduce((sum, item) => sum + item.amount, 0),
  };
}

function statePayload(user) {
  const plans = getPlans();
  const proposals = getProposals(user.id);
  const investments = getInvestments(user.id);
  const deposits = getDeposits(user.id);
  const withdrawals = getWithdrawals(user.id);
  const activityLabel =
    user.identity_type === "telegram"
      ? "Telegram-authenticated demo session"
      : "Server-side demo session";

  return {
    demo: true,
    simulated: true,
    paymentsEnabled: false,
    user: serializeUser(user),
    identity: { type: user.identity_type, label: activityLabel },
    account: serializeAccount(user),
    plans,
    proposals,
    investments,
    deposits,
    withdrawals,
    summary: buildSummary(proposals, investments, deposits, withdrawals),
    activity: buildActivity(proposals, investments, deposits, withdrawals),
  };
}

function adminOverviewPayload() {
  const users = statements.listUsers.all();
  const investments = statements.listAllInvestments.all().map(serializeAdminInvestment);
  const deposits = statements.listAllDeposits.all().map(serializeAdminDeposit);
  const withdrawals = statements.listAllWithdrawals.all().map(serializeAdminWithdrawal);

  return {
    demo: true,
    simulated: true,
    paymentsEnabled: false,
    stats: {
      users: users.length,
      investments: investments.length,
      pendingInvestments: investments.filter((item) => item.status === "pending_review").length,
      activeInvestments: investments.filter((item) => item.status === "active").length,
      completedInvestments: investments.filter((item) => item.status === "completed").length,
      pendingDeposits: deposits.filter((item) => item.status === "pending").length,
      pendingWithdrawals: withdrawals.filter((item) => item.status === "pending").length,
      totalSimulatedBalance: euros(
        users.reduce((sum, user) => sum + user.balance_cents + user.locked_cents, 0),
      ),
      totalCommitted: euros(
        investments
          .filter((item) => !["rejected", "cancelled"].includes(item.status))
          .reduce((sum, item) => sum + Math.round(item.amount * 100), 0),
      ),
    },
    users: users.map(serializeAdminUser),
    investments,
    deposits,
    withdrawals,
  };
}

function parseCookies(header = "") {
  const cookies = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

function isSecureRequest(req) {
  if (COOKIE_SECURE) return true;
  if (req.socket?.encrypted) return true;
  const proto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim();
  return proto === "https";
}

function getSession(req, res) {
  const cookies = parseCookies(req.headers.cookie);
  const existing = cookies[SESSION_COOKIE];

  if (existing && /^[A-Za-z0-9_-]{43}$/.test(existing)) {
    return { key: `sid:${existing}` };
  }

  const sid = crypto.randomBytes(32).toString("base64url");
  const parts = [
    `${SESSION_COOKIE}=${sid}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
  ];
  if (isSecureRequest(req)) parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));

  return { key: `sid:${sid}` };
}

function validateTelegramInitData(initData, botToken) {
  if (typeof initData !== "string" || !initData || !botToken) return null;

  let params;
  try {
    params = new URLSearchParams(initData);
  } catch {
    return null;
  }

  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secret = crypto
    .createHmac("sha256", "WebAppData")
    .update(botToken)
    .digest();
  const computed = crypto
    .createHmac("sha256", secret)
    .update(dataCheckString)
    .digest("hex");

  const expected = Buffer.from(computed, "hex");
  const provided = Buffer.from(hash, "hex");
  if (
    expected.length !== provided.length ||
    !crypto.timingSafeEqual(expected, provided)
  ) {
    return null;
  }

  const authDate = Number.parseInt(params.get("auth_date") ?? "", 10);
  if (!Number.isFinite(authDate)) return null;
  const age = Math.floor(Date.now() / 1000) - authDate;
  if (age > TELEGRAM_MAX_AGE_SECONDS || age < -300) return null;

  let user;
  try {
    user = JSON.parse(params.get("user") ?? "null");
  } catch {
    return null;
  }
  if (!user || user.id === undefined || user.id === null) return null;

  return { id: String(user.id), user };
}

function resolveIdentity(req, res) {
  const rawInitData = req.headers["x-telegram-init-data"];
  const initData = Array.isArray(rawInitData) ? rawInitData[0] : rawInitData;

  if (initData && BOT_TOKEN) {
    const telegram = validateTelegramInitData(String(initData), BOT_TOKEN);
    if (!telegram) {
      throw fail(401, "invalid_telegram_auth", "Telegram authentication failed");
    }
    return {
      key: `tg:${telegram.id}`,
      type: "telegram",
      telegramId: telegram.id,
      telegramUser: telegram.user,
    };
  }

  const session = getSession(req, res);
  return {
    key: session.key,
    type: "demo",
    telegramId: null,
    telegramUser: null,
  };
}

function getOrCreateUser(identity) {
  let user = statements.userByIdentity.get(identity.key);
  if (user) return user;

  const now = new Date().toISOString();
  const telegramUser = identity.telegramUser ?? {};
  const displayName =
    identity.type === "telegram"
      ? [telegramUser.first_name, telegramUser.last_name].filter(Boolean).join(" ") ||
        telegramUser.username ||
        "Telegram User"
      : "Demo Visitor";
  const username =
    identity.type === "telegram" ? (telegramUser.username ?? null) : null;

  statements.insertUser.run(
    identity.key,
    identity.type,
    identity.telegramId,
    displayName,
    username,
    DEMO_STARTING_BALANCE_CENTS,
    0,
    now,
    now,
  );

  user = statements.userByIdentity.get(identity.key);
  if (!user) throw new Error("Unable to create demo user");
  return user;
}

function sendJson(res, status, payload, headers = {}) {
  if (res.headersSent) return;
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(body);
}

function methodNotAllowed(res, allowed) {
  sendJson(
    res,
    405,
    { error: "method_not_allowed", allowed },
    { Allow: allowed.join(", ") },
  );
}

async function readJson(req) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw fail(413, "payload_too_large", "Request body is too large");
    }
    chunks.push(chunk);
  }

  if (size === 0) return {};

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw fail(400, "invalid_json", "Request body must be valid JSON");
  }
}

function requireAdmin(req) {
  const header = req.headers["x-admin-token"];
  const authorization = req.headers.authorization;
  const fromHeader = Array.isArray(header) ? header[0] : header;
  const fromBearer =
    typeof authorization === "string" && authorization.startsWith("Bearer ")
      ? authorization.slice(7)
      : "";
  const provided = String(fromHeader || fromBearer || "");

  if (!provided) {
    throw fail(401, "admin_auth_required", "Admin token required");
  }

  const actual = Buffer.from(provided);
  const expected = Buffer.from(ADMIN_TOKEN);
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    throw fail(401, "invalid_admin_token", "Invalid admin token");
  }
}

function respondWithState(res, userId, result, status = 200) {
  const user = statements.userById.get(userId);
  if (!user) throw fail(404, "user_not_found", "Demo user not found");
  sendJson(res, status, {
    ...statePayload(user),
    ...(result ? { result } : {}),
  });
}

function findPlanFromBody(body) {
  if (body && body.planId !== undefined && body.planId !== null) {
    const planId = Number(body.planId);
    if (!Number.isInteger(planId) || planId <= 0) {
      throw fail(400, "invalid_plan_id", "planId must be a positive integer");
    }
    const plan = statements.planById.get(planId);
    if (!plan) throw fail(404, "plan_not_found", "Unknown package");
    return plan;
  }

  if (body && typeof body.slug === "string" && body.slug.trim()) {
    const plan = statements.planBySlug.get(body.slug.trim());
    if (!plan) throw fail(404, "plan_not_found", "Unknown package");
    return plan;
  }

  throw fail(400, "plan_required", "Provide planId or slug");
}

async function postProposal(req, res) {
  const user = getOrCreateUser(resolveIdentity(req, res));
  const body = await readJson(req);
  const plan = findPlanFromBody(body);
  const now = new Date().toISOString();
  const result = statements.insertProposal.run(user.id, plan.id, now);
  const created = Number(result.changes) > 0;

  respondWithState(
    res,
    user.id,
    {
      type: "proposal_saved",
      created,
      message: created
        ? "Proposal saved to your demo watchlist."
        : "That proposal is already in your demo watchlist.",
    },
    created ? 201 : 200,
  );
}

async function deleteAllProposals(req, res) {
  const user = getOrCreateUser(resolveIdentity(req, res));
  const result = statements.clearProposals.run(user.id);
  respondWithState(res, user.id, {
    type: "proposals_cleared",
    removed: Number(result.changes),
    message: "Saved proposals cleared.",
  });
}

async function deleteProposal(req, res, proposalId) {
  const user = getOrCreateUser(resolveIdentity(req, res));
  const result = statements.deleteProposal.run(user.id, proposalId);
  if (Number(result.changes) === 0) {
    throw fail(404, "proposal_not_found", "Saved proposal not found");
  }
  respondWithState(res, user.id, {
    type: "proposal_removed",
    removed: 1,
    message: "Proposal removed from your demo watchlist.",
  });
}

async function postInvestment(req, res) {
  const user = getOrCreateUser(resolveIdentity(req, res));
  const body = await readJson(req);
  const plan = findPlanFromBody(body);
  const now = new Date().toISOString();
  let investmentId;

  withTransaction(() => {
    const deducted = statements.deductBalance.run(
      plan.amount_cents,
      now,
      user.id,
      plan.amount_cents,
    );
    if (Number(deducted.changes) === 0) {
      throw fail(
        400,
        "insufficient_balance",
        "Not enough available simulated balance for this package.",
      );
    }

    const inserted = statements.insertInvestment.run(
      user.id,
      plan.id,
      plan.amount_cents,
      plan.payout_cents,
      plan.roi_percent,
      now,
      now,
    );
    investmentId = Number(inserted.lastInsertRowid);
    statements.insertInvestmentEvent.run(
      investmentId,
      "pending_review",
      "Submitted for company review — demo only",
      now,
    );
  });

  respondWithState(
    res,
    user.id,
    {
      type: "investment_created",
      id: investmentId,
      message:
        "Simulated investment created and submitted for company review. No real funds were moved.",
    },
    201,
  );
}

async function postDeposit(req, res) {
  const user = getOrCreateUser(resolveIdentity(req, res));
  const body = await readJson(req);
  const amountCents = parseAmount(body.amount);
  const method = String(body.method ?? "");

  if (!Object.hasOwn(DEMO_DEPOSIT_METHODS, method)) {
    throw fail(400, "invalid_method", "Choose a valid simulated deposit method");
  }

  const now = new Date().toISOString();
  const result = statements.insertDeposit.run(user.id, amountCents, method, now);

  respondWithState(
    res,
    user.id,
    {
      type: "deposit_requested",
      id: Number(result.lastInsertRowid),
      message:
        "Simulated deposit request submitted for admin review. No real payment was collected.",
    },
    201,
  );
}

async function postWithdrawal(req, res) {
  const user = getOrCreateUser(resolveIdentity(req, res));
  const body = await readJson(req);
  const amountCents = parseAmount(body.amount);
  const now = new Date().toISOString();
  let withdrawalId;

  withTransaction(() => {
    const reserved = statements.reserveWithdrawal.run(
      amountCents,
      amountCents,
      now,
      user.id,
      amountCents,
    );
    if (Number(reserved.changes) === 0) {
      throw fail(
        400,
        "insufficient_balance",
        "Not enough available simulated balance for this withdrawal request.",
      );
    }

    const inserted = statements.insertWithdrawal.run(user.id, amountCents, now);
    withdrawalId = Number(inserted.lastInsertRowid);
  });

  respondWithState(
    res,
    user.id,
    {
      type: "withdrawal_requested",
      id: withdrawalId,
      message:
        "Simulated withdrawal request submitted. The amount is locked in the demo balance until review.",
    },
    201,
  );
}

async function patchMe(req, res) {
  const user = getOrCreateUser(resolveIdentity(req, res));
  const body = await readJson(req);
  const displayName =
    typeof body.displayName === "string" ? body.displayName.trim() : "";

  if (!displayName || displayName.length > 40) {
    throw fail(400, "invalid_display_name", "Display name must be 1–40 characters");
  }

  statements.updateUserName.run(displayName, new Date().toISOString(), user.id);
  respondWithState(res, user.id, {
    type: "profile_updated",
    message: "Display name updated.",
  });
}

function listPayload(key, items) {
  return {
    demo: true,
    simulated: true,
    paymentsEnabled: false,
    [key]: items,
  };
}

const INVESTMENT_ACTIONS = {
  approve: {
    from: ["pending_review"],
    to: "approved",
    refund: false,
    payout: false,
    note: "Approved — awaiting activation",
  },
  reject: {
    from: ["pending_review", "approved"],
    to: "rejected",
    refund: true,
    payout: false,
    note: "Rejected — simulated balance refunded",
  },
  activate: {
    from: ["approved"],
    to: "active",
    refund: false,
    payout: false,
    note: "Activated",
  },
  complete: {
    from: ["active"],
    to: "completed",
    refund: false,
    payout: true,
    note: "Completed — simulated payout credited",
  },
  cancel: {
    from: ["pending_review", "approved"],
    to: "cancelled",
    refund: true,
    payout: false,
    note: "Cancelled — simulated balance refunded",
  },
};

async function adminReviewInvestment(req, res, investmentId) {
  requireAdmin(req);
  const body = await readJson(req);
  const action = String(body.action ?? "").trim();
  const rule = INVESTMENT_ACTIONS[action];

  if (!rule) {
    throw fail(400, "invalid_action", "action must be approve, reject, activate, complete, or cancel");
  }

  const investment = statements.investmentById.get(investmentId);
  if (!investment) throw fail(404, "investment_not_found", "Investment not found");
  if (!rule.from.includes(investment.status)) {
    throw fail(
      409,
      "invalid_transition",
      `Cannot ${action} an investment in status ${investment.status}`,
    );
  }

  const note = normalizeNote(body.note);
  const now = new Date().toISOString();
  const reviewed = ["approve", "reject", "cancel"].includes(action);
  let eventId;

  withTransaction(() => {
    const updated = statements.updateInvestment.run(
      rule.to,
      note ?? investment.review_note,
      now,
      reviewed ? now : investment.reviewed_at,
      reviewed ? "demo-admin" : investment.reviewed_by,
      action === "activate" ? now : investment.started_at,
      action === "complete" ? now : investment.completed_at,
      investment.id,
      investment.status,
    );

    if (Number(updated.changes) === 0) {
      throw fail(409, "invalid_transition", "Investment status changed, try again");
    }

    if (rule.refund) {
      statements.addBalance.run(investment.amount_cents, now, investment.user_id);
    }
    if (rule.payout) {
      statements.addBalance.run(
        investment.expected_payout_cents,
        now,
        investment.user_id,
      );
    }

    eventId = Number(
      statements.insertInvestmentEvent.run(
        investment.id,
        rule.to,
        note || rule.note,
        now,
      ).lastInsertRowid,
    );
  });

  console.log(`[admin] investment #${investment.id} -> ${rule.to}`);
  sendJson(res, 200, {
    ...adminOverviewPayload(),
    result: {
      type: "investment_reviewed",
      id: investment.id,
      eventId,
      status: rule.to,
      message: `Investment #${investment.id} marked ${rule.to}.`,
    },
  });
}

async function adminReviewDeposit(req, res, depositId) {
  requireAdmin(req);
  const body = await readJson(req);
  const decision = String(body.decision ?? "").trim();
  if (!["approve", "reject"].includes(decision)) {
    throw fail(400, "invalid_decision", "decision must be approve or reject");
  }

  const deposit = statements.depositById.get(depositId);
  if (!deposit) throw fail(404, "deposit_not_found", "Deposit request not found");
  if (deposit.status !== "pending") {
    throw fail(409, "invalid_transition", "Deposit request is already reviewed");
  }

  const note = normalizeNote(body.note);
  const now = new Date().toISOString();
  const status = decision === "approve" ? "approved" : "rejected";

  withTransaction(() => {
    const updated = statements.updateDeposit.run(
      status,
      note,
      now,
      "demo-admin",
      deposit.id,
    );
    if (Number(updated.changes) === 0) {
      throw fail(409, "invalid_transition", "Deposit request is already reviewed");
    }
    if (decision === "approve") {
      statements.addBalance.run(deposit.amount_cents, now, deposit.user_id);
    }
  });

  console.log(`[admin] deposit #${deposit.id} -> ${status}`);
  sendJson(res, 200, {
    ...adminOverviewPayload(),
    result: {
      type: "deposit_reviewed",
      id: deposit.id,
      status,
      message: `Deposit #${deposit.id} ${status}.`,
    },
  });
}

async function adminReviewWithdrawal(req, res, withdrawalId) {
  requireAdmin(req);
  const body = await readJson(req);
  const decision = String(body.decision ?? "").trim();
  if (!["approve", "reject"].includes(decision)) {
    throw fail(400, "invalid_decision", "decision must be approve or reject");
  }

  const withdrawal = statements.withdrawalById.get(withdrawalId);
  if (!withdrawal) {
    throw fail(404, "withdrawal_not_found", "Withdrawal request not found");
  }
  if (withdrawal.status !== "pending") {
    throw fail(409, "invalid_transition", "Withdrawal request is already reviewed");
  }

  const note = normalizeNote(body.note);
  const now = new Date().toISOString();
  const status = decision === "approve" ? "approved" : "rejected";

  withTransaction(() => {
    if (decision === "approve") {
      const settled = statements.settleWithdrawal.run(
        withdrawal.amount_cents,
        now,
        withdrawal.user_id,
        withdrawal.amount_cents,
      );
      if (Number(settled.changes) === 0) {
        throw fail(409, "locked_balance_mismatch", "Demo locked balance is inconsistent");
      }
    } else {
      const released = statements.releaseWithdrawal.run(
        withdrawal.amount_cents,
        withdrawal.amount_cents,
        now,
        withdrawal.user_id,
        withdrawal.amount_cents,
      );
      if (Number(released.changes) === 0) {
        throw fail(409, "locked_balance_mismatch", "Demo locked balance is inconsistent");
      }
    }

    const updated = statements.updateWithdrawal.run(
      status,
      note,
      now,
      "demo-admin",
      withdrawal.id,
    );
    if (Number(updated.changes) === 0) {
      throw fail(409, "invalid_transition", "Withdrawal request is already reviewed");
    }
  });

  console.log(`[admin] withdrawal #${withdrawal.id} -> ${status}`);
  sendJson(res, 200, {
    ...adminOverviewPayload(),
    result: {
      type: "withdrawal_reviewed",
      id: withdrawal.id,
      status,
      message: `Withdrawal #${withdrawal.id} ${status}.`,
    },
  });
}

async function handleApi(req, res, url) {
  const { pathname } = url;

  if (pathname === "/api/health") {
    if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
    return sendJson(res, 200, {
      ok: true,
      demo: true,
      simulated: true,
      paymentsEnabled: false,
    });
  }

  if (pathname === "/api/state") {
    if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
    const user = getOrCreateUser(resolveIdentity(req, res));
    return sendJson(res, 200, statePayload(user));
  }

  if (pathname === "/api/me") {
    if (req.method !== "PATCH") return methodNotAllowed(res, ["PATCH"]);
    return patchMe(req, res);
  }

  if (pathname === "/api/plans") {
    if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
    return sendJson(res, 200, {
      demo: true,
      simulated: true,
      paymentsEnabled: false,
      plans: getPlans(),
    });
  }

  if (pathname === "/api/proposals") {
    if (req.method === "GET") {
      const user = getOrCreateUser(resolveIdentity(req, res));
      const proposals = getProposals(user.id);
      return sendJson(res, 200, {
        ...listPayload("proposals", proposals),
        savedCount: proposals.length,
      });
    }
    if (req.method === "POST") return postProposal(req, res);
    if (req.method === "DELETE") return deleteAllProposals(req, res);
    return methodNotAllowed(res, ["GET", "POST", "DELETE"]);
  }

  const proposalMatch = pathname.match(/^\/api\/proposals\/(\d+)$/);
  if (proposalMatch) {
    if (req.method !== "DELETE") return methodNotAllowed(res, ["DELETE"]);
    return deleteProposal(req, res, Number(proposalMatch[1]));
  }

  if (pathname === "/api/investments") {
    if (req.method === "GET") {
      const user = getOrCreateUser(resolveIdentity(req, res));
      const investments = getInvestments(user.id);
      return sendJson(res, 200, {
        ...listPayload("investments", investments),
        summary: buildSummary(
          getProposals(user.id),
          investments,
          getDeposits(user.id),
          getWithdrawals(user.id),
        ),
      });
    }
    if (req.method === "POST") return postInvestment(req, res);
    return methodNotAllowed(res, ["GET", "POST"]);
  }

  if (pathname === "/api/deposits") {
    if (req.method === "GET") {
      const user = getOrCreateUser(resolveIdentity(req, res));
      return sendJson(
        res,
        200,
        listPayload("deposits", getDeposits(user.id)),
      );
    }
    if (req.method === "POST") return postDeposit(req, res);
    return methodNotAllowed(res, ["GET", "POST"]);
  }

  if (pathname === "/api/withdrawals") {
    if (req.method === "GET") {
      const user = getOrCreateUser(resolveIdentity(req, res));
      return sendJson(
        res,
        200,
        listPayload("withdrawals", getWithdrawals(user.id)),
      );
    }
    if (req.method === "POST") return postWithdrawal(req, res);
    return methodNotAllowed(res, ["GET", "POST"]);
  }

  if (pathname === "/api/admin/overview") {
    if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
    requireAdmin(req);
    return sendJson(res, 200, adminOverviewPayload());
  }

  const adminInvestmentMatch = pathname.match(
    /^\/api\/admin\/investments\/(\d+)\/status$/,
  );
  if (adminInvestmentMatch) {
    if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
    return adminReviewInvestment(req, res, Number(adminInvestmentMatch[1]));
  }

  const adminDepositMatch = pathname.match(/^\/api\/admin\/deposits\/(\d+)\/review$/);
  if (adminDepositMatch) {
    if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
    return adminReviewDeposit(req, res, Number(adminDepositMatch[1]));
  }

  const adminWithdrawalMatch = pathname.match(
    /^\/api\/admin\/withdrawals\/(\d+)\/review$/,
  );
  if (adminWithdrawalMatch) {
    if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
    return adminReviewWithdrawal(req, res, Number(adminWithdrawalMatch[1]));
  }

  throw fail(404, "not_found", "Unknown API route");
}

async function serveStatic(req, res, url) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return methodNotAllowed(res, ["GET", "HEAD"]);
  }

  if (url.pathname === "/favicon.ico") {
    res.writeHead(204, SECURITY_HEADERS);
    return res.end();
  }

  const entry = STATIC_ROUTES.get(url.pathname);
  if (!entry) {
    res.writeHead(404, {
      "Content-Type": "text/plain; charset=utf-8",
      ...SECURITY_HEADERS,
    });
    return res.end("Not found");
  }

  const body = await fsp.readFile(path.join(__dirname, entry.file));
  res.writeHead(200, {
    "Content-Type": entry.type,
    "Content-Length": body.length,
    "Cache-Control": "no-cache",
    ...SECURITY_HEADERS,
  });
  if (req.method === "HEAD") return res.end();
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  res.on("finish", () => {
    console.log(`${req.method} ${req.url} -> ${res.statusCode} (${Date.now() - started}ms)`);
  });

  let url;
  try {
    url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  } catch {
    return sendJson(res, 400, { error: "bad_request" });
  }

  try {
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
    } else {
      await serveStatic(req, res, url);
    }
  } catch (error) {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (error instanceof HttpError) {
      return sendJson(res, error.status, {
        error: error.code,
        message: error.message,
      });
    }
    console.error(error);
    return sendJson(res, 500, { error: "internal_error", message: "Unexpected error" });
  }
});

async function telegramApi(method, payload = {}) {
  const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(35000),
  });
  const data = await response.json().catch(() => ({}));
  if (!data.ok) {
    throw new Error(data.description || `Telegram ${method} request failed`);
  }
  return data.result;
}

async function startTelegramBot() {
  if (!BOT_LAUNCHER_ENABLED) return;
  botRunning = true;
  console.log(`Telegram bot launcher enabled for ${PUBLIC_URL}`);

  while (botRunning) {
    try {
      const updates = await telegramApi("getUpdates", {
        offset: botOffset,
        timeout: 25,
        allowed_updates: ["message"],
      });

      if (!Array.isArray(updates)) continue;

      for (const update of updates) {
        botOffset = Math.max(botOffset, Number(update.update_id) + 1);
        const message = update.message;
        const text = message?.text?.trim();
        if (!text || !/^\/(start|app)(@\w+)?$/.test(text)) continue;

        await telegramApi("sendMessage", {
          chat_id: message.chat.id,
          text:
            "AURIVEX demo — simulated balances only. No real funds are accepted, " +
            "paid out, or withdrawn. Open the dashboard with the button below.",
          reply_markup: {
            inline_keyboard: [
              [{ text: "Open AURIVEX demo", web_app: { url: PUBLIC_URL } }],
            ],
          },
        });
      }
    } catch (error) {
      if (!botRunning) break;
      console.error(`Telegram bot polling error: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
}

function start() {
  server.listen(PORT, HOST, () => {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : PORT;
    const displayHost = HOST === "0.0.0.0" || HOST === "::" ? "localhost" : HOST;

    console.log(`AURIVEX demo backend listening on http://${displayHost}:${port}`);
    console.log(`Data directory: ${DATA_DIR}`);
    console.log(`Admin console: http://${displayHost}:${port}/admin`);
    if (ADMIN_TOKEN_FROM_ENV) {
      console.log("Admin token: configured via ADMIN_TOKEN");
    } else {
      console.log(`Admin token (generated for this run): ${ADMIN_TOKEN}`);
    }
    if (!BOT_TOKEN) {
      console.log(
        "Telegram initData validation is disabled (set TELEGRAM_BOT_TOKEN to enable it).",
      );
    } else if (!PUBLIC_URL) {
      console.log(
        "Telegram bot launcher disabled (set PUBLIC_URL to enable the /start button).",
      );
    }

    if (BOT_LAUNCHER_ENABLED) {
      if (!PUBLIC_URL.startsWith("https://")) {
        console.warn(
          "PUBLIC_URL should use HTTPS; Telegram Web App buttons require a secure URL.",
        );
      }
      void startTelegramBot();
    }

    console.log(
      "Demo only: all balances, deposits, withdrawals, and payouts are simulated.",
    );
  });
}

function shutdown(signal) {
  botRunning = false;
  console.log(`\n${signal} received, shutting down...`);
  server.close(() => {
    try {
      db.close();
    } finally {
      process.exit(0);
    }
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  start();
}

export { server, db, validateTelegramInitData, start };
