# AGENTX Restaurant OS — Spice Route demo

A polished, single-file restaurant operations demo built from the uploaded **AgentX Restaurant OS** prototype, with ideas inspired by [Raktim94/orderrestro](https://github.com/Raktim94/orderrestro) and the AgentX pricing scope (POS, QR ordering, booking, stock, staff, reviews and payments).

**Live demo (static preview):** https://subhranshu28-tech.github.io/spice-route-os/

> **v2.0 — Node.js + SQLite backend, secure staff login & thermal billing.** The app ships with a real zero-dependency Node.js HTTP backend (`server/`) and SQLite database (`node:sqlite`), a dedicated email + PIN staff login page with SQLite-backed sessions, server-authoritative POS billing and public guest APIs, plus a complete 80mm/58mm thermal bill + KOT printing pipeline (browser print fallback and direct ESC/POS over TCP port 9100). When the backend is not running the UI still works in **offline localStorage mode** with local demo PIN checks. Payments are still verified manually (no payment gateway).

## What's inside

- **22 admin modules** for a single restaurant, grouped into Command Centre, Front of House & POS, Reservations & Digital, Catalog & Supply Chain, People & CRM, and Finance & Configuration, including the **Kitchen Dashboard** (`KDS`) and a **Link Preview Page** (`#links`) in the sidebar.
- **Single restaurant only** — seeded for **Spice Route Bistro** with its own profile, GSTIN, UPI ID and settings (no multi-tenant, multi-branch or SaaS subscription modules).
- **Kitchen Dashboard** (`KDS`) — live KOT tickets from POS & QR ordering with Accept / Preparing / Ready / Complete actions, timers and item notes.
- **Public customer experiences (persisted via public APIs)**
  - Table reservation microsite (`#booking`) with live table availability, booking confirmation, booking lookup by ID, reschedule (+1 hr) / cancel and guest reviews.
  - Table QR menu (`#qr/T-04`) with cart, dine-in order placement (server-priced from the menu), payment choice, automatic KOT job and guest feedback. Table QR codes encode the real live URL (`#qr/<tableId>`).
  - **Link Preview Page (`#links`, alias `#preview`)** — a link-in-bio style guest hub showing WhatsApp-style link preview cards for the booking link and table QR menu (with a table selector), a live QR pass, one-tap copy/share actions (`navigator.share` + clipboard fallback), reviews/directions/call quick links, signature menu preview and guest reviews. Open to guests without signing in; staff also reach it from the sidebar and admin quick actions.
  - **Rich social link previews** — Open Graph + Twitter Card metadata and a 1200×630 `og-image.png` in the page head so shared links render a preview card on WhatsApp, X, LinkedIn, Slack and more.
  - Public pages show a **Staff Sign In** action for guests; signed-in staff see a return-to-admin action.
- **Role-based staff access & login page**
  - Dedicated full-screen login page with email/staff ID + PIN, show/hide PIN, inline error messages and one-click demo account autofill.
  - Owner, Manager and Staff accounts stored in SQLite with session tokens (30-day expiry, server-side session lookup) and login throttling (10 failed attempts per 10 minutes per IP + identifier → HTTP 429).
  - Protected API routes require a valid session token; `/api/bootstrap` is public and redacts PINs and print jobs. `GET/PUT/DELETE /api/state`, orders, print jobs and printer tests all enforce auth.
  - Restricted navigation and actions based on role (e.g., Staff cannot open settings, reports, reviews or staff accounts or issue refunds; Manager can manage operations/reviews/refunds; Owner has full access and can add/edit workspace logins in **Staff & Roles** → *Workspace Login Accounts*).
- **Reviews & feedback**
  - Guests can submit a review from the QR menu or booking microsite.
  - Owner/Manager can publish, hide and reply in **Reviews & Feedback**.
  - Published reviews appear on the booking microsite.
- **Payments & settlement**
  - POS checkout supports UPI, Cash, Card and Split modes with live cash-change calculation, quick-tender chips and print bill/KOT toggles.
  - Server validates cash tenders (`cashReceived >= total`), split totals (`cash + upi == total`) and recomputes all totals/discounts/taxes.
  - Double-submits are idempotent via a checkout `clientRequestId` (the same request returns the original order without creating duplicate orders or print jobs).
  - Unpaid orders stay **Pending** until settled; completing an unpaid order opens the **Settle Order** modal (Cash / UPI / Card / Split + optional GST bill print). Refunds are restricted to Owner/Manager.
  - QR table orders can be paid at the counter or generate a UPI deep link for the configured UPI ID.
- **Settings** for restaurant profile, GST, UPI ID, Google review link and **POS Printer** (paper width, connection mode, host/port, auto-print bill/KOT, copies).
- **Print Centre** (under *Front of House & POS*) with live printer status, print queue/history stored in SQLite, test print, one-click reprint and mark-printed actions.
- **Server-authoritative billing** — every POS order is re-priced on the server (GST/CGST/SGST, discounts, sequential `ORD-####`, `INV-YYYY-####`, `KOT-####`) and persisted to SQLite.

## Demo credentials

| Role | Name | Login email | PIN | Access |
|---|---|---|---|---|
| Owner | Vikram (Owner) | `owner@spiceroute.in` | `2468` | All modules, settings, reviews, staff logins, refunds |
| Manager | Rohan (Manager) | `manager@spiceroute.in` | `1357` | Operations, inventory, reviews, reports, refunds (no settings) |
| Staff | Ananya (Staff) | `staff@spiceroute.in` | `1111` | Dashboard, POS, orders, Kitchen Dashboard (KDS), tables, bookings, QR, menu, attendance, CRM |

The app opens on the **staff sign-in page** — you can sign in with the email (or staff ID, e.g. `U-1`) and PIN, or click a demo account card to autofill the credentials. When the backend is running, PINs are verified server-side and redacted from API responses; when running as a static build without the backend, demo PINs are checked in the browser. You can add or edit login accounts from **Staff & Roles → Workspace Login Accounts** as the Owner.

## Run locally

Requirements: **Node.js >= 22.5** (uses the built-in `node:sqlite` module — no npm dependencies are needed).

```bash
npm start            # or: pnpm start   -> http://localhost:4173
npm run dev          # auto-restart on server file changes
npm test             # backend API + print queue tests (node:test)
PORT=4173 node server/index.js
```

Open **http://localhost:4173**. The server serves `index.html` and the `/api/*` endpoints from the same origin, so the UI automatically connects to the SQLite backend (the sidebar footer shows *Node + SQLite connected*). The first run seeds the demo restaurant dataset into `data/spice-route.db`; subsequent runs reuse it. Visiting `/` without a session opens the staff sign-in page.

`npm run build` creates a static `dist/` bundle for hosting on GitHub Pages. Without the backend, `dist/index.html` still runs in offline demo mode using `localStorage` and local demo PIN checks (and still requires sign-in).

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4173` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address |
| `DATA_DIR` | `./data` | Folder for `spice-route.db` (SQLite) |
| `PRINTER_HOST` | — | Default network printer IP if an outlet has none configured |
| `PRINTER_PORT` | `9100` | Default raw ESC/POS TCP port |

### Backend API

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/health` | Service, SQLite and printer status |
| `GET` | `/api/bootstrap` | Public initial state (no PINs / print jobs / sessions) |
| `GET` / `PUT` / `DELETE` | `/api/state` | Load, save or reset the full app state in SQLite (auth required; first-run seeding allowed only while the DB is empty) |
| `POST` | `/api/auth/login` | Staff sign-in by `identifier`/`email` + `pin`/`password`; returns a session token + redacted state; throttled after repeated failures |
| `GET` | `/api/auth/me` | Verify a session token and return the signed-in user |
| `POST` | `/api/auth/logout` | Invalidate the current session token |
| `POST` | `/api/orders` | Create a POS order: server computes GST/discount/totals, assigns `ORD/INV/KOT` numbers, updates tables/customers/notifications and creates print jobs. Supports idempotent `clientRequestId`; validates cash and split tenders |
| `POST` | `/api/orders/:id/settle` | Settle a pending order with Cash / UPI / Card / Split and optional bill print |
| `GET` / `POST` | `/api/print-jobs` | List the print queue or enqueue a `BILL` / `KOT` / `TEST` job |
| `PATCH` | `/api/print-jobs/:id` | Mark a job printed/failed/queued |
| `POST` | `/api/print-jobs/:id/retry` | Retry / reprint a job |
| `DELETE` | `/api/print-jobs` | Clear print history |
| `POST` | `/api/printers/test` | Enqueue a test bill using the outlet's saved printer settings |
| `POST` | `/api/public/bookings` · `PATCH /api/public/bookings/:id` | Guest booking submission, reschedule and cancellation by booking reference |
| `POST` | `/api/public/qr-orders` | Guest QR table order using server menu prices; updates tables/notifications and auto-creates a KOT job |
| `POST` | `/api/public/reviews` | Guest review submission |

### Thermal printing (80mm / 58mm)

Each outlet stores `printSettings` (`connection: 'browser' | 'network'`, `host`, `port`, `printerName`, `paperWidth: '80mm' | '58mm'`, `autoPrintBill`, `autoPrintKot`, `copies`).

- **Browser / System Print** — the backend creates a print job and the UI renders a pixel-accurate thermal receipt (`80mm` = 48 cols / `58mm` = 32 cols) into the print area and opens the system print dialog. Works with any OS printer or PDF printer.
- **Network Thermal Printer (ESC/POS)** — if `connection` is `network` and a host is set, the backend opens a TCP connection to `host:port` (default `9100`), sends raw ESC/POS commands (`server/escpos.js`) with bold headers, alignment, line wrapping, totals, GST breakup, payment details, cash drawer kick on cash payments and auto-cut, then marks the job `printed`. If the printer is unreachable, the job is marked `failed` with an error and the UI falls back to browser printing.
- **POS flow** — on *Settle & Print*, the payment modal lets the cashier choose UPI / Cash / Card / Split, enter cash received (change auto-calculated), and tick *Print GST Bill* and/or *Print KOT*. Bill auto-prints when paid; KOT auto-prints for kitchen tickets. Orders, dashboard and Print Centre all have one-tap Bill / KOT reprint buttons.

### Print environment notes

- For 58mm rolls choose **58mm** in Settings → POS Printer; the ESC/POS builder and browser receipt both switch to 32-character wrapping.
- Most Wi-Fi/Ethernet thermal printers (Epson TM, TVS RP, Everycom, etc.) listen on raw port `9100`. Keep the printer on the same LAN as the server.
- Cash drawer kick is sent automatically on **Cash** payments (pin 2 pulse in ESC/POS).

## Deploy to GitHub Pages

```bash
pnpm deploy
```

This builds `dist/`, pushes it to the `gh-pages` branch and GitHub Pages serves it at `/spice-route-os/`. The repo intentionally uses a `gh-pages` branch instead of a GitHub Actions workflow so it can be published with a token that doesn't have `workflow` scope.

## Files

- `index.html` — entire frontend application (HTML, styles, state, login page, POS, modules and print renderer).
- `server/index.js` — zero-dependency Node.js HTTP server, REST API, auth/session verification and public guest endpoints.
- `server/db.js` — SQLite storage (`app_state`, `print_jobs`, `sessions`) via `node:sqlite`.
- `server/printer.js` · `server/escpos.js` — network ESC/POS printing and 80mm/58mm thermal bill/KOT builders.
- `test/server.test.js` — `node:test` API + print queue tests (`npm test`).
- `favicon.svg` · `og-image.png` — app icon and 1200×630 social link-preview card (source: `scripts/og-card.html`).
- `scripts/publish-pages.sh` · `scripts/og-card.html` — build + force-publish `dist/` to `gh-pages`, and the social preview card source.

## Demo / production notes

- Session tokens are random 32-byte hex values stored server-side in SQLite (`sessions` table), expire after 30 days and are sent via `x-session-token` (or `Authorization: Bearer`). Change the seeded demo PINs and serve over HTTPS before production; for hardened production deployments, store only token hashes server-side.
- `spiceroutebistro@upi` is a placeholder UPI ID; update it in **Settings → UPI ID**. Real payments need a payment gateway or verified UPI flow with server-side confirmation.
- QR order payments and UPI links are marked **Pending** until the restaurant verifies them; no money is collected by this demo. Pending orders are settled through **Settle** in Orders or when closing a table.
- State is persisted in `data/spice-route.db` (gitignored). Use **Reset demo** in the sidebar (Owner only) to restore seed data. Print jobs are stored separately in the `print_jobs` table.
- Changes done while offline (static build) stay in that browser's `localStorage`; they are not synced back to a later server.
- Fonts, Tailwind, Font Awesome, Chart.js and QRCode.js load from CDNs, so an internet connection is needed for full styling and charts.
