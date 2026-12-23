# AGENTX Restaurant OS — Spice Route demo

A polished, single-file restaurant operations demo built from the uploaded **AgentX Restaurant OS** prototype, with ideas inspired by [Raktim94/orderrestro](https://github.com/Raktim94/orderrestro) and the AgentX pricing scope (POS, QR ordering, booking, stock, staff, reviews and payments).

**Live demo:** https://subhranshu28-tech.github.io/spice-route-os/

> This is a front-end prototype. Data is stored in the browser's `localStorage`; there is no real backend, authentication, payment gateway or printer integration. Use it to explore the workflows and demo the product.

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
- **Settings** for restaurant profile, GST, printer, UPI ID and Google review link.
- **Switching outlets** between three seeded demo restaurants.

## Demo credentials

| Role | Name | PIN | Access |
|---|---|---|---|
| Owner | Vikram (Owner) | `2468` | All modules, settings, subscription, reviews |
| Manager | Rohan (Manager) | `1357` | Operations, inventory, reviews, reports (no settings/subscription) |
| Staff | Ananya (Staff) | `1111` | Dashboard, POS, orders, KDS, tables, bookings, QR, menu, attendance, CRM |

The app opens in **Guest preview** so you can explore without signing in. Click **Staff sign in** (header or sidebar) to test role restrictions. Guest preview is intended for demos only; all write permissions can be tested by signing in.

## Run locally

This is a static site. No build step is required to preview, but the project includes a tiny copy-based build:

```bash
pnpm build
pnpm preview   # http://127.0.0.1:4173
```

Or just open `index.html` in a browser. An internet connection is needed for the CDN assets (Tailwind CSS, Font Awesome, Chart.js, QRCode.js, Google Fonts and food images).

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

- Replace the demo PINs and move authentication/authorization checks to a real backend before production.
- `spiceroutebistro@upi` is a placeholder UPI ID; update it in **Settings → UPI ID**. Real payments need a payment gateway or verified UPI flow with server-side confirmation.
- QR order payments and UPI links are marked **Pending** until the restaurant verifies them; no money is collected by this demo.
- Reviews, bookings, orders and settings live only in the current browser's `localStorage`. Use **Reset demo** to restore the seed data.
- Bill printing uses the browser print dialog; hardware, domain, taxes and support scope are separate from the prototype.
