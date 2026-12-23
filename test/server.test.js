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

function sampleState() {
  return {
    ui: { mode: 'ADMIN', activeModule: 'dashboard', activeRestaurantId: 'REST-101' },
    staffAccounts: [{ id: 'U-1', name: 'Vikram (Owner)', role: 'owner', pin: '2468' }],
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
    menu: [],
    inventory: [],
    stockLogs: [],
    printJobs: [{ id: 'CLIENT-JOB' }]
  };
}

async function api(url, options = {}) {
  const res = await fetch(BASE + url, {
    method: options.method || 'GET',
    headers: { 'Content-Type': 'application/json' },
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

test('state can be saved, loaded and reset', async () => {
  const state = sampleState();
  let r = await api('/api/state', { method: 'PUT', body: { data: state } });
  assert.equal(r.status, 200);

  r = await api('/api/state');
  assert.equal(r.json.data.restaurants[0].name, 'Spice Route Bistro');
  // printJobs is never persisted inside app_state
  assert.equal(r.json.data.printJobs, undefined);
});

test('staff login validates PIN and returns a token', async () => {
  const bad = await api('/api/auth/login', { method: 'POST', body: { accountId: 'U-1', pin: '0000' } });
  assert.equal(bad.status, 401);

  const ok = await api('/api/auth/login', { method: 'POST', body: { accountId: 'U-1', pin: '2468' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.user.role, 'owner');
  assert.ok(ok.json.token);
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

test('public booking and review endpoints persist into state', async () => {
  let r = await api('/api/public/bookings', {
    method: 'POST',
    body: { restaurantId: 'REST-101', customerName: 'Asha Rao', phone: '+91 90000 11111', guests: 4, timeSlot: '08:00 PM', date: '2026-12-24' }
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.booking.status, 'Pending');

  r = await api('/api/public/reviews', {
    method: 'POST',
    body: { restaurantId: 'REST-101', name: 'Asha Rao', rating: 5, message: 'Loved the biryani and quick billing.', source: 'QR' }
  });
  assert.equal(r.status, 201);
  assert.equal(r.json.review.status, 'New');

  const s = (await api('/api/state')).json.data;
  assert.ok(s.bookings.some((b) => b.customerName === 'Asha Rao'));
  assert.ok(s.reviews.some((rv) => rv.name === 'Asha Rao'));
});
