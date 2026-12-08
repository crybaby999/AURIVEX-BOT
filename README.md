# AURIVEX — Demo Telegram Mini App

**DEMO ONLY.** This repository is a demonstration interface with a local demo
backend. Every balance, deposit, withdrawal, investment, review decision and
payout is simulated in a local SQLite database. No real funds, bank details,
card numbers, wallet addresses, payment rails or Telegram payment APIs are
involved.

The package figures are company-provided examples that are pending independent
verification. They are not guaranteed returns and should not be presented as
real investment terms.

## What is included

- **Telegram Mini App shell** with the AURIVEX navy/gold/white design.
- **Telegram identity** — validates WebApp `initData` when `TELEGRAM_BOT_TOKEN`
  is configured; otherwise falls back to a browser demo session.
- **Per-user demo accounts** — auto-created on first visit, with a simulated
  €10,000 starting balance and editable display name.
- **8 investment packages** with company-provided terms, explicitly marked as
  unverified.
- **Saved proposal watchlist** stored server-side per user.
- **Simulated investments** with company review:
  `pending_review → approved → active → completed`, plus `rejected`/`cancelled`.
  Rejecting or cancelling refunds the simulated amount; completing credits the
  simulated expected payout.
- **Investment status timeline** for every record.
- **Mock wallet** — simulated deposit and withdrawal requests. Withdrawals lock
  the simulated amount until review; approval removes it, rejection returns it.
- **Demo admin console** at `/admin` for reviewing investments, deposits and
  withdrawals, and viewing users.
- **Server-side persistence** in `data/aurivex.db`.

## What is deliberately not included

- No real deposit, payout, refund or withdrawal processing.
- No bank, card, crypto or wallet integrations.
- No payment addresses, IBANs, card fields or KYC data collection.
- No Telegram Payments, bot payment handlers or live-money bot commands.
- No claim that the advertised ROI figures are achievable.

The optional Telegram bot launcher only replies to `/start` and `/app` with a
demo disclaimer and a Web App button.

Do not deploy this as a real investment product.

## Requirements

- Node.js **22.9 or newer** (uses the built-in `node:sqlite` module and
  `--env-file-if-exists`).
- No npm dependencies.

## Run locally

```bash
npm start
```

Open <http://127.0.0.1:3000>.

The admin console is at <http://127.0.0.1:3000/admin>. If you did not set
`ADMIN_TOKEN`, the server prints a generated token in the terminal at startup.
Copy that token into the admin login form.

For development with automatic restarts:

```bash
npm run dev
```

## Configuration

Environment variables (also documented in `.env.example`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | `127.0.0.1` | Bind address. Use `0.0.0.0` inside containers |
| `DATA_DIR` | `./data` | Directory for `aurivex.db` |
| `ADMIN_TOKEN` | generated | Fixed admin console token |
| `TELEGRAM_BOT_TOKEN` | unset | Enables Telegram `initData` HMAC validation |
| `PUBLIC_URL` | unset | Public HTTPS URL; enables the bot `/start` launcher |
| `TELEGRAM_MAX_AGE_SECONDS` | `86400` | Max accepted Telegram `initData` age |
| `COOKIE_SECURE` | `0` | Set to `1` when serving over HTTPS |

`npm start` loads `.env` automatically via Node's `--env-file-if-exists` flag.
You can also export variables directly in your shell.

## Telegram setup

1. Put your bot token in `TELEGRAM_BOT_TOKEN`.
2. Set `PUBLIC_URL` to the public HTTPS URL where this server is reachable.
3. Register the same URL as the bot's Mini App / Web App URL.
4. Open the app from Telegram. The frontend sends `Telegram.WebApp.initData` in
   the `X-Telegram-Init-Data` header.
5. The server verifies the HMAC-SHA256 signature and uses the Telegram user ID
   as the account key.

When `PUBLIC_URL` is set, the server also starts a small long-polling bot
launcher. `/start` and `/app` reply with a demo disclaimer and an “Open AURIVEX
demo” Web App button. It has no payment handlers and does not accept or send
real money.

If `TELEGRAM_BOT_TOKEN` is unset, Telegram data is ignored and the app uses a
server-side demo session cookie instead.

## Demo flow

1. Open the app. A demo user is created with a simulated €10,000 balance.
2. Save a package proposal to the watchlist, or create a simulated investment.
3. Creating an investment deducts the amount from the simulated balance and adds
   a `pending_review` record.
4. In **Wallet**, request a simulated deposit or withdrawal. Withdrawal amounts
   are moved from available to locked balance until reviewed.
5. Open **/admin** and review the requests:
   - Investments: approve/reject, then activate, then complete (simulated payout).
   - Deposits: approve (credits simulated balance) or reject.
   - Withdrawals: approve (removes locked amount) or reject (returns it).
6. Check the user's **Portfolio** page for status badges and the timeline.
   Refresh the user tab (or use **Refresh demo data** on the dashboard) after an
   admin decision to see updated balances and statuses.

## Investment status model

| Status | Meaning |
| --- | --- |
| `pending_review` | Submitted for company review; amount already deducted from simulated balance |
| `approved` | Company approved; awaiting activation |
| `active` | Simulated investment active |
| `completed` | Simulated expected payout credited to the demo balance |
| `rejected` | Rejected; simulated amount refunded |
| `cancelled` | Cancelled before completion; simulated amount refunded |

## API

All JSON responses include `demo: true`, `simulated: true` and
`paymentsEnabled: false`.

### User endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Health check |
| `GET` | `/api/state` | User, account, packages, proposals, investments, wallet, summary, activity |
| `PATCH` | `/api/me` | Update display name |
| `GET` | `/api/plans` | List packages |
| `GET` | `/api/proposals` | List saved proposals |
| `POST` | `/api/proposals` | Save a proposal (`{ "planId": 1 }` or `{ "slug": "starter" }`) |
| `DELETE` | `/api/proposals` | Clear saved proposals |
| `DELETE` | `/api/proposals/:id` | Remove one saved proposal |
| `GET` | `/api/investments` | List simulated investments + summary |
| `POST` | `/api/investments` | Create a simulated investment (`{ "planId": 1 }`) |
| `GET` | `/api/deposits` | List simulated deposit requests |
| `POST` | `/api/deposits` | Create a simulated deposit request (`{ "amount": 250, "method": "simulated-bank" }`) |
| `GET` | `/api/withdrawals` | List simulated withdrawal requests |
| `POST` | `/api/withdrawals` | Create a simulated withdrawal request (`{ "amount": 100 }`) |

### Admin endpoints

Admin requests need `X-Admin-Token: <token>` (or `Authorization: Bearer <token>`).

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/overview` | Users, investments, deposits, withdrawals, stats |
| `POST` | `/api/admin/investments/:id/status` | `{ "action": "approve" \| "reject" \| "activate" \| "complete" \| "cancel", "note": "optional" }` |
| `POST` | `/api/admin/deposits/:id/review` | `{ "decision": "approve" \| "reject", "note": "optional" }` |
| `POST` | `/api/admin/withdrawals/:id/review` | `{ "decision": "approve" \| "reject", "note": "optional" }` |

## Data and reset

Demo data is stored in `data/aurivex.db` (SQLite, WAL mode). To reset the demo,
stop the server and delete the `data/` directory.

## Tests

```bash
npm test
```

The test suite starts the server against a temporary data directory and covers
account creation, proposals, investments, mock deposits/withdrawals, admin
review transitions, validation errors, and Telegram `initData` authentication.
