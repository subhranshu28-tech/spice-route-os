# AGENTX Restaurant OS — Spice Route demo

A polished, single-file restaurant operations demo built from the uploaded **AgentX Restaurant OS** prototype, with ideas inspired by [Raktim94/orderrestro](https://github.com/Raktim94/orderrestro) and the AgentX pricing scope (POS, QR ordering, booking, stock, staff, reviews and payments).

**Live demo (static preview):** https://subhranshu28-tech.github.io/spice-route-os/

> **v2.0 — Node.js + SQLite backend & thermal billing.** The app now ships with a real Node.js HTTP backend (`server/`) and SQLite database (`node:sqlite`), plus a complete 80mm/58mm thermal bill + KOT printing pipeline (browser print fallback and direct ESC/POS over TCP port 9100). When the backend is not running the UI still works in **offline localStorage mode**. Payments are still verified manually (no payment gateway).

## What's inside

- **22 admin modules** grouped into Command & SaaS, Front of House & POS, Reservations & Digital, Catalog & Supply Chain, People & CRM, and Finance & Configuration.
- **Public customer experiences**
  - Table reservation microsite (`#booking`) with live table availability, booking lookup, reschedule/cancel and guest reviews.
  - Table QR menu (`#qr/T-04`) with cart, dine-in order placement, payment choice and guest feedback.
- **Role-based staff access**
  - Owner, Manager and Staff accounts with a PIN sign-in modal.
  - Restricted navigation and save actions based on role (e.g. Staff cannot open settings, reports, reviews or subscription; Manager can manage operations and reviews; Owner has full access).
- **Reviews & feedback**
  - Guests can submit a review from the QR menu or booking microsite.
  - Owner/Manager can publish, hide and reply in **Reviews & Feedback**.
  - Published reviews appear on the booking microsite.
- **Payments**
  - POS checkout supports UPI, Cash, Card and Split modes.
  - QR table orders can be paid at the counter or generate a UPI deep link for the configured UPI ID.
- **Settings** for restaurant profile, GST, UPI ID, Google review link and **POS Printer** (paper width, connection mode, host/port, auto-print bill/KOT, copies).
- **Print Centre** (under *Front of House & POS*) with live printer status, print queue/history stored in SQLite, test print, one-click reprint and mark-printed actions.
- **Server-authoritative billing** — every POS order is re-priced on the server (GST/CGST/SGST, discounts, sequential `ORD-####`, `INV-YYYY-####`, `KOT-####`) and persisted to SQLite.
- **Switching outlets** between three seeded demo restaurants.

## Demo credentials

| Role | Name | PIN | Access |
|---|---|---|---|
| Owner | Vikram (Owner) | `2468` | All modules, settings, subscription, reviews |
| Manager | Rohan (Manager) | `1357` | Operations, inventory, reviews, reports (no settings/subscription) |
| Staff | Ananya (Staff) | `1111` | Dashboard, POS, orders, KDS, tables, bookings, QR, menu, attendance, CRM |

The app opens in **Guest preview** so you can explore without signing in. Click **Staff sign in** (header or sidebar) to test role restrictions. Guest preview is intended for demos only; all write permissions can be tested by signing in.

## Run locally

Requirements: **Node.js >= 22.5** (uses the built-in `node:sqlite` module — no npm dependencies are needed).

```bash
npm start            # or: pnpm start   -> http://localhost:4173
npm run dev          # auto-restart on server file changes
npm test             # backend API + print queue tests (node:test)
PORT=4173 node server/index.js
```

Open **http://localhost:4173**. The server serves `index.html` and the `/api/*` endpoints from the same origin, so the UI automatically connects to the SQLite backend (the sidebar footer shows *Node + SQLite connected*).

`npm run build` creates a static `dist/` bundle for hosting on GitHub Pages. Without the backend, `dist/index.html` still runs in offline demo mode using `localStorage`.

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
| `GET` / `PUT` / `DELETE` | `/api/state` | Load, save or reset the full app state in SQLite |
| `POST` | `/api/auth/login` · `/api/auth/logout` | PIN sign-in for staff (returns a session token) |
| `POST` | `/api/orders` | Create a POS order: server computes GST/discount/totals, assigns `ORD/INV/KOT` numbers, updates tables/customers/notifications and creates print jobs |
| `GET` / `POST` | `/api/print-jobs` | List the print queue or enqueue a `BILL` / `KOT` / `TEST` job |
| `PATCH` | `/api/print-jobs/:id` | Mark a job printed/failed/queued |
| `POST` | `/api/print-jobs/:id/retry` | Retry / reprint a job |
| `DELETE` | `/api/print-jobs` | Clear print history |
| `POST` | `/api/printers/test` | Enqueue a test bill using the outlet's saved printer settings |
| `POST` | `/api/public/bookings` · `/api/public/reviews` | Guest booking and review submission |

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

- `index.html` — entire demo application (HTML, styles, state and logic).
- `favicon.svg` — app icon.
- `scripts/publish-pages.sh` — build + force-publish `dist/` to `gh-pages`.

## Demo / production notes

- Replace the demo PINs and add proper session expiry / HTTPS before production. Staff login currently issues an in-memory session token stored in SQLite (`sessions` table) and role checks remain in the UI.
- `spiceroutebistro@upi` is a placeholder UPI ID; update it in **Settings → UPI ID**. Real payments need a payment gateway or verified UPI flow with server-side confirmation.
- QR order payments and UPI links are marked **Pending** until the restaurant verifies them; no money is collected by this demo.
- State is persisted in `data/spice-route.db` (gitignored). Use **Reset demo** in the sidebar to restore seed data.
- Fonts, Tailwind, Font Awesome, Chart.js and QRCode.js load from CDNs, so an internet connection is needed for full styling and charts.
