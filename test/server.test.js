'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PORT = 4300 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spice-route-test-'));

let child;
let authToken = null;

function sampleState() {
  return {
    ui: { mode: 'ADMIN', activeModule: 'dashboard', activeRestaurantId: 'REST-101' },
    staffAccounts: [{ id: 'U-1', name: 'Vikram (Owner)', role: 'owner', email: 'owner@spiceroute.in', pin: '2468' }],
    staffSession: null,
    restaurants: [{
      id: 'REST-101', name: 'Spice Route Bistro', address: 'Indiranagar', phone: '+91 98204 55120',
      gstin: '29AABCS8492K1Z5', fssai: '11223344000981', cgstRate: 2.5, sgstRate: 2.5,
      receiptFooter: 'Thank you!', upiId: 'spiceroute@upi', printerWidth: '80mm',
      printSettings: { connection: 'browser', host: '', port: 9100, printerName: 'Counter Printer', paperWidth: '80mm', autoPrintBill: true, autoPrintKot: true, copies: 1 }
    }],
    tables: [{ id: 'T-02', name: 'T-02', capacity: 4, status: 'Available', orderId: null }],
    customers: [{ id: 'CUST-1', name: 'Aarav Sharma', phone: '+91 98765 43210', visits: 1, totalSpend: 0, points: 0 }],
    orders: [],
    notifications: [],
    bookings: [],
    reviews: [],
    menu: [{ id: 'M-101', restaurantId: 'REST-101', name: 'Butter Garlic Naan', category: 'Breads', price: 75, available: true, isVeg: true, recipe: [] }],
    inventory: [],
    stockLogs: [],
    printJobs: [{ id: 'CLIENT-JOB' }]
  };
}

async function api(url, options = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const token = options.token !== undefined ? options.token : (options.auth === false ? null : authToken);
  if (token) headers['x-session-token'] = token;
  const res = await fetch(BASE + url, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non JSON */ }
  return { status: res.status, json, text };
}

test.before(async () => {
  child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  for (let i = 0; i < 60; i += 1) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) return;
    } catch { /* not ready */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Server did not start');
});

test.after(() => {
  if (child) child.kill('SIGTERM');
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('health reports sqlite backend', async () => {
  const r = await api('/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.sqlite, true);
});

test('first-run state seed works, then state reads require sign-in and hide PINs', async () => {
  // Empty database allows the first-run seed from the bootstrap client.
  let r = await api('/api/state', { method: 'PUT', body: { data: sampleState() }, auth: false });
  assert.equal(r.status, 200);

  // Once initialised, state endpoints require a session token.
  r = await api('/api/state', { auth: false });
  assert.equal(r.status, 401);
  r = await api('/api/state', { method: 'PUT', body: { data: sampleState() }, auth: false });
  assert.equal(r.status, 401);

  // Public bootstrap is enough to render the login page and public pages, without PINs.
  r = await api('/api/bootstrap', { auth: false });
  assert.equal(r.status, 200);
  assert.equal(r.json.data.restaurants[0].name, 'Spice Route Bistro');
  assert.equal(r.json.data.staffAccounts[0].pin, undefined);
  assert.equal(r.json.data.printJobs, undefined);
  assert.equal(r.json.data.staffSession, undefined);
});

test('staff login validates PIN, returns token and session lookup works', async () => {
  let r = await api('/api/auth/login', { method: 'POST', body: { accountId: 'U-1', pin: '0000' }, auth: false });
  assert.equal(r.status, 401);

  r = await api('/api/auth/login', { method: 'POST', body: { accountId: 'U-1', pin: '2468' }, auth: false });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.role, 'owner');
  assert.ok(r.json.token);
  assert.ok(r.json.state && r.json.state.restaurants);
  assert.equal(r.json.state.staffAccounts[0].pin, undefined);
  authToken = r.json.token;

  r = await api('/api/auth/me');
  assert.equal(r.status, 200);
  assert.equal(r.json.user.name, 'Vikram (Owner)');
  assert.equal(r.json.user.email, 'owner@spiceroute.in');

  r = await api('/api/state');
  assert.equal(r.status, 200);
  assert.equal(r.json.data.restaurants[0].name, 'Spice Route Bistro');
  // printJobs is never persisted inside app_state
  assert.equal(r.json.data.printJobs, undefined);
  // PIN stays server-side and survives state saves from the client
  r = await api('/api/state', { method: 'PUT', body: { data: r.json.data } });
  assert.equal(r.status, 200);
  r = await api('/api/auth/login', { method: 'POST', body: { accountId: 'U-1', pin: '2468' }, auth: false });
  assert.equal(r.status, 200);
});

test('protected write endpoints reject anonymous callers', async () => {
  const order = await api('/api/orders', {
    method: 'POST',
    auth: false,
    body: { restaurantId: 'REST-101', draft: { items: [{ name: 'Naan', qty: 1, price: 50 }] } }
  });
  assert.equal(order.status, 401);
  const print = await api('/api/printers/test', { method: 'POST', auth: false, body: { restaurantId: 'REST-101' } });
  assert.equal(print.status, 401);
});

test('POST /api/orders computes totals, invoice number and print jobs', async () => {
  const r = await api('/api/orders', {
    method: 'POST',
    body: {
      restaurantId: 'REST-101',
      draft: {
        orderType: 'DINE_IN',
        tableId: 'T-02',
        customerId: 'CUST-1',
        discountType: 'PERCENT',
        discountValue: 10,
        paymentStatus: 'Paid',
        paymentMethod: 'Cash',
        cashReceived: 1000,
        items: [
          { name: 'Paneer Tikka Lababdar', qty: 1, price: 340, addons: [{ name: 'Extra Cheese', price: 45 }], variant: 'Full Portion' },
          { name: 'Butter Garlic Naan', qty: 2, price: 75, addons: [], variant: 'Standard' }
        ]
      },
      print: { bill: true, kot: true }
    }
  });
  assert.equal(r.status, 201);
  const { order, jobs, state } = r.json;
  // subtotal = (340 + 45) + 2*75 = 535; discount 10% = 53.5; taxable 481.5; tax 2.5%+2.5% = 24.08
  assert.equal(order.subtotal, 535);
  assert.equal(order.discount, 53.5);
  assert.equal(order.cgst, 12.04);
  assert.equal(order.sgst, 12.04);
  assert.equal(order.total, 505.58);
  assert.match(order.id, /^ORD-\d+$/);
  assert.match(order.invoiceNo, /^INV-\d{4}-\d+$/);
  assert.equal(state.tables[0].status, 'Occupied');
  assert.equal(state.customers[0].visits, 2);
  assert.equal(jobs.length, 2);
  assert.deepEqual(jobs.map((j) => j.type).sort(), ['BILL', 'KOT']);
  assert.ok(jobs.every((j) => j.status === 'queued' && j.dispatch === 'browser'));
});

test('pending order can be settled with cash, change due and bill print', async () => {
  let r = await api('/api/orders', {
    method: 'POST',
    body: {
      restaurantId: 'REST-101',
      draft: {
        orderType: 'DINE_IN',
        tableId: 'T-02',
        customerId: 'CUST-1',
        paymentStatus: 'Pending',
        paymentMethod: 'Unpaid',
        items: [{ name: 'Butter Garlic Naan', qty: 2, price: 100, addons: [], variant: 'Standard' }]
      },
      print: { bill: false, kot: true }
    }
  });
  assert.equal(r.status, 201);
  const pending = r.json.order;
  assert.equal(pending.paymentStatus, 'Pending');
  assert.equal(pending.total, 210); // 200 + 2.5% + 2.5%
  assert.equal(r.json.jobs.length, 1);
  assert.equal(r.json.jobs[0].type, 'KOT');

  // Short cash is rejected.
  r = await api(`/api/orders/${pending.id}/settle`, {
    method: 'POST',
    body: { paymentMethod: 'Cash', cashReceived: 100, print: { bill: true } }
  });
  assert.equal(r.status, 400);

  r = await api(`/api/orders/${pending.id}/settle`, {
    method: 'POST',
    body: {
      paymentMethod: 'Cash', cashReceived: 500, complete: true,
      print: { bill: true, kot: false }
    }
  });
  assert.equal(r.status, 200);
  const settled = r.json.order;
  assert.equal(settled.paymentStatus, 'Paid');
  assert.equal(settled.paymentMethod, 'Cash');
  assert.equal(settled.status, 'COMPLETED');
  assert.equal(settled.cashReceived, 500);
  assert.equal(settled.changeDue, 290);
  assert.ok(settled.paidAt);
  assert.equal(r.json.state.tables[0].status, 'Cleaning');
  assert.equal(r.json.state.customers[0].visits, 3);
  assert.equal(r.json.jobs.length, 1);
  assert.equal(r.json.jobs[0].type, 'BILL');

  // Already paid orders cannot be settled twice.
  r = await api(`/api/orders/${pending.id}/settle`, { method: 'POST', body: { paymentMethod: 'UPI' } });
  assert.equal(r.status, 409);
});

test('print queue stores jobs and supports reprint/test/mark printed', async () => {
  let r = await api('/api/printers/test', { method: 'POST', body: { restaurantId: 'REST-101' } });
  assert.equal(r.status, 201);
  const testJob = r.json.job;
  assert.equal(testJob.type, 'TEST');

  r = await api('/api/print-jobs?restaurantId=REST-101');
  assert.equal(r.status, 200);
  assert.ok(r.json.jobs.length >= 3);

  r = await api(`/api/print-jobs/${testJob.id}`, { method: 'PATCH', body: { status: 'printed' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.job.status, 'printed');
  assert.ok(r.json.job.printedAt);

  r = await api(`/api/print-jobs/${testJob.id}/retry`, { method: 'POST' });
  assert.equal(r.status, 200);
  assert.equal(r.json.job.status, 'queued');

  r = await api('/api/print-jobs', { method: 'DELETE' });
  assert.equal(r.status, 200);
  r = await api('/api/print-jobs?restaurantId=REST-101');
  assert.equal(r.json.jobs.length, 0);
});

test('network printer job fails gracefully when printer unreachable', async () => {
  const state = (await api('/api/state')).json.data;
  state.restaurants[0].printSettings = {
    connection: 'network', host: '127.0.0.1', port: 9, printerName: 'Test Net Printer',
    paperWidth: '80mm', autoPrintBill: true, autoPrintKot: true, copies: 1
  };
  await api('/api/state', { method: 'PUT', body: { data: state } });

  const r = await api('/api/printers/test', { method: 'POST', body: { restaurantId: 'REST-101' } });
  assert.equal(r.status, 201);
  assert.equal(r.json.job.dispatch, 'network');
  assert.equal(r.json.job.status, 'failed');
  assert.ok(r.json.job.error);
});

test('staff can sign in with email (case-insensitive) and repeated failures are throttled', async () => {
  let r = await api('/api/auth/login', {
    method: 'POST', auth: false,
    body: { email: 'OWNER@SpiceRoute.in', password: '2468' }
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.id, 'U-1');
  assert.equal(r.json.user.email, 'owner@spiceroute.in');
  assert.equal(r.json.state.staffAccounts[0].pin, undefined);
  // token returned by email login works for protected reads
  r = await api('/api/auth/me', { token: r.json.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.role, 'owner');

  // Per-identifier throttle: 10 bad attempts, then 429 even with a correct PIN.
  for (let i = 0; i < 10; i += 1) {
    r = await api('/api/auth/login', { method: 'POST', auth: false, body: { identifier: 'ghost@spiceroute.in', pin: '0000' } });
    assert.equal(r.status, 401);
  }
  r = await api('/api/auth/login', { method: 'POST', auth: false, body: { identifier: 'ghost@spiceroute.in', pin: '0000' } });
  assert.equal(r.status, 429);
  // Other accounts are unaffected.
  r = await api('/api/auth/login', { method: 'POST', auth: false, body: { identifier: 'vikram', pin: '2468' } });
  assert.equal(r.status, 200);
});

test('public booking and review endpoints persist without a staff session', async () => {
  let r = await api('/api/public/bookings', {
    method: 'POST',
    auth: false,
    body: { restaurantId: 'REST-101', customerName: 'Asha Rao', phone: '+91 90000 11111', guests: 4, timeSlot: '08:00 PM', date: '2026-12-24' }
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.booking.status, 'Pending');
  const bookingId = r.json.booking.id;

  // Duplicate request for same phone/date/slot is rejected with a conflict.
  r = await api('/api/public/bookings', {
    method: 'POST',
    auth: false,
    body: { restaurantId: 'REST-101', customerName: 'Asha Rao', phone: '+91 90000 11111', guests: 2, timeSlot: '08:00 PM', date: '2026-12-24' }
  });
  assert.equal(r.status, 409);

  // Guests can reschedule and cancel by booking reference without signing in.
  r = await api(`/api/public/bookings/${bookingId}`, { method: 'PATCH', auth: false, body: { timeSlot: '09:00 PM' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.booking.timeSlot, '09:00 PM');
  r = await api(`/api/public/bookings/${bookingId}`, { method: 'PATCH', auth: false, body: { status: 'Cancelled' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.booking.status, 'Cancelled');
  r = await api(`/api/public/bookings/${bookingId}`, { method: 'PATCH', auth: false, body: { timeSlot: '07:00 PM' } });
  assert.equal(r.status, 409);

  r = await api('/api/public/reviews', {
    method: 'POST',
    auth: false,
    body: { restaurantId: 'REST-101', name: 'Asha Rao', rating: 5, message: 'Loved the biryani and quick billing.', source: 'QR' }
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.review.status, 'New');

  const s = (await api('/api/state')).json.data;
  assert.ok(s.bookings.some((b) => b.customerName === 'Asha Rao'));
  assert.ok(s.reviews.some((rv) => rv.name === 'Asha Rao'));
});

test('public QR orders use server menu prices and create a KOT job', async () => {
  let r = await api('/api/public/qr-orders', {
    method: 'POST', auth: false,
    body: {
      restaurantId: 'REST-101', tableId: 'T-02', paymentMethod: 'upi',
      // Client tries to spoof price/name; server must price from the menu.
      items: [{ menuId: 'M-101', name: 'Butter Garlic Naan', qty: 2, price: 1 }]
    }
  });
  assert.equal(r.status, 201);
  const { order, jobs, state } = r.json;
  assert.equal(order.items[0].price, 75);
  assert.equal(order.subtotal, 150);
  assert.equal(order.total, 157.5); // 150 + 2.5% + 2.5%
  assert.equal(order.paymentStatus, 'Pending');
  assert.equal(order.source, 'QR_ORDER');
  assert.equal(state.tables.find((t) => t.id === 'T-02').status, 'Occupied');
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].type, 'KOT');

  // Unknown/unavailable items are rejected.
  r = await api('/api/public/qr-orders', {
    method: 'POST', auth: false,
    body: { restaurantId: 'REST-101', tableId: 'T-02', items: [{ name: 'Not On Menu', qty: 1 }] }
  });
  assert.equal(r.status, 400);
});

test('POST /api/orders rejects underpaid cash and is idempotent by clientRequestId', async () => {
  const draft = {
    orderType: 'TAKEAWAY', paymentStatus: 'Paid', paymentMethod: 'Cash', cashReceived: 100,
    items: [{ name: 'Butter Garlic Naan', qty: 2, price: 100 }]
  };
  let r = await api('/api/orders', {
    method: 'POST',
    body: { restaurantId: 'REST-101', clientRequestId: 'CHK-SHORT-1', draft, print: { bill: false, kot: false } }
  });
  assert.equal(r.status, 400);

  const paidDraft = { ...draft, cashReceived: 500 };
  r = await api('/api/orders', {
    method: 'POST',
    body: { restaurantId: 'REST-101', clientRequestId: 'CHK-RETRY-1', draft: paidDraft, print: { bill: false, kot: false } }
  });
  assert.equal(r.status, 201);
  const first = r.json.order;
  assert.equal(first.total, 210);
  assert.equal(first.changeDue, 290);
  const orderCount = r.json.state.orders.length;

  // Same clientRequestId returns the original order and never creates duplicate jobs.
  r = await api('/api/orders', {
    method: 'POST',
    body: { restaurantId: 'REST-101', clientRequestId: 'CHK-RETRY-1', draft: paidDraft, print: { bill: true, kot: true } }
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.duplicate, true);
  assert.equal(r.json.order.id, first.id);
  assert.equal(r.json.jobs.length, 0);
  assert.equal(r.json.state.orders.length, orderCount);

  // Split payment must add up to the payable total.
  r = await api('/api/orders', {
    method: 'POST',
    body: {
      restaurantId: 'REST-101',
      draft: { orderType: 'TAKEAWAY', paymentStatus: 'Paid', paymentMethod: 'Split (UPI + Cash)', splitCash: 50, splitUpi: 50, items: [{ name: 'Butter Garlic Naan', qty: 2, price: 100 }] },
      print: { bill: false, kot: false }
    }
  });
  assert.equal(r.status, 400);
});

test('logout invalidates the session token', async () => {
  const login = await api('/api/auth/login', { method: 'POST', body: { accountId: 'U-1', pin: '2468' }, auth: false });
  assert.equal(login.status, 200);
  const tempToken = login.json.token;
  let r = await api('/api/auth/me', { token: tempToken });
  assert.equal(r.status, 200);
  r = await api('/api/auth/logout', { method: 'POST', token: tempToken });
  assert.equal(r.status, 200);
  r = await api('/api/auth/me', { token: tempToken });
  assert.equal(r.status, 401);
});
