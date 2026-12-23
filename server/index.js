'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const store = require('./db');
const { dispatchJob, getPrintSettings } = require('./printer');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '0.0.0.0';

// ---------------------------------------------------------------------------
// Tiny zero-dependency HTTP helpers (no external packages required)
// ---------------------------------------------------------------------------
function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function istDate() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

function istTime() {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true
  }).format(new Date());
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload)
  });
  res.end(payload);
}

function readJson(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        const err = new Error('Payload too large');
        err.status = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        const e = new Error('Invalid JSON body');
        e.status = 400;
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

function serveStatic(req, res, pathname) {
  if (/^\/(server|data|scripts|node_modules|\.git)(\/|$)/.test(pathname)) {
    return sendJson(res, 404, { error: 'Not found' });
  }
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.normalize(path.join(ROOT, rel));
  if (!filePath.startsWith(ROOT)) return sendJson(res, 403, { error: 'Forbidden' });

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      // SPA fallback for non-API GET routes
      if (req.method === 'GET' && !path.extname(rel)) {
        const indexPath = path.join(ROOT, 'index.html');
        return fs.readFile(indexPath, (e2, buf) => {
          if (e2) return sendJson(res, 404, { error: 'Not found' });
          res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
          res.end(buf);
        });
      }
      return sendJson(res, 404, { error: 'Not found' });
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300'
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

// ---------------------------------------------------------------------------
// Domain helpers
// ---------------------------------------------------------------------------
function getStateOrThrow() {
  const row = store.getState();
  if (!row || !row.data) {
    const err = new Error('State not initialised. Save initial state first.');
    err.status = 404;
    throw err;
  }
  return row.data;
}

function findRestaurant(state, restaurantId) {
  return (state.restaurants || []).find((r) => r.id === restaurantId) || (state.restaurants || [])[0];
}

function snapshotRest(rest) {
  return {
    id: rest.id,
    name: rest.name,
    address: rest.address,
    phone: rest.phone,
    gstin: rest.gstin,
    fssai: rest.fssai,
    cgstRate: Number(rest.cgstRate ?? 2.5),
    sgstRate: Number(rest.sgstRate ?? 2.5),
    receiptFooter: rest.receiptFooter || '',
    upiId: rest.upiId || '',
    printerWidth: rest.printSettings?.paperWidth || rest.printerWidth || '80mm',
    printSettings: getPrintSettings(rest)
  };
}

function snapshotOrder(order) {
  return {
    id: order.id,
    invoiceNo: order.invoiceNo,
    kotNo: order.kotNo,
    restaurantId: order.restaurantId,
    type: order.type,
    source: order.source,
    tableId: order.tableId,
    tableName: order.tableName,
    customerName: order.customerName,
    customerPhone: order.customerPhone,
    date: order.date,
    time: order.time,
    items: order.items,
    subtotal: order.subtotal,
    discount: order.discount,
    taxable: order.taxable,
    cgst: order.cgst,
    sgst: order.sgst,
    total: order.total,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    cashReceived: order.cashReceived,
    changeDue: order.changeDue,
    splitPayment: order.splitPayment
  };
}

function nextOrderNumber(state) {
  let max = 5024;
  (state.orders || []).forEach((o) => {
    const m = /^ORD-(\d+)$/.exec(o.id || '');
    if (m) max = Math.max(max, Number(m[1]));
  });
  return max + 1;
}

function nextInvoiceNumber(state) {
  let max = 1040;
  (state.orders || []).forEach((o) => {
    const m = /^INV-\d{4}-(\d+)$/.exec(o.invoiceNo || '');
    if (m) max = Math.max(max, Number(m[1]));
  });
  return max + 1;
}

function normalizeDraft(state, body) {
  const rest = findRestaurant(state, body.restaurantId);
  if (!rest) {
    const err = new Error('Restaurant not found');
    err.status = 400;
    throw err;
  }
  const draft = body.draft || {};
  const items = Array.isArray(draft.items) ? draft.items : [];
  if (!items.length) {
    const err = new Error('Cannot create an order without items');
    err.status = 400;
    throw err;
  }
  const normalizedItems = items.map((i) => ({
    menuId: i.menuId || null,
    name: String(i.name || 'Item'),
    qty: Math.max(1, Number(i.qty || 1)),
    price: Math.max(0, Number(i.price || 0)),
    isVeg: !!i.isVeg,
    variant: i.variant || 'Standard',
    addons: Array.isArray(i.addons) ? i.addons.map((a) => ({ name: String(a.name || ''), price: Number(a.price || 0) })) : [],
    note: i.note || ''
  }));

  const subtotal = round2(normalizedItems.reduce((sum, i) => {
    const addonSum = i.addons.reduce((a, b) => a + Number(b.price || 0), 0);
    return sum + (i.price + addonSum) * i.qty;
  }, 0));
  let discount = 0;
  const discountValue = Math.max(0, Number(draft.discountValue || 0));
  if (discountValue > 0) {
    discount = draft.discountType === 'PERCENT' ? (subtotal * discountValue) / 100 : discountValue;
  }
  discount = round2(Math.min(subtotal, discount));
  const taxable = round2(Math.max(0, subtotal - discount));
  const cgst = round2((taxable * Number(rest.cgstRate ?? 2.5)) / 100);
  const sgst = round2((taxable * Number(rest.sgstRate ?? 2.5)) / 100);
  const total = round2(taxable + cgst + sgst);

  const tableId = draft.orderType === 'DINE_IN' ? draft.tableId : null;
  const table = tableId ? (state.tables || []).find((t) => t.id === tableId) : null;
  const customer = draft.customerId ? (state.customers || []).find((c) => c.id === draft.customerId) : null;
  const tableName = table ? table.name : (draft.orderType === 'TAKEAWAY' ? 'Takeaway' : draft.orderType === 'DELIVERY' ? 'Delivery' : 'Counter');

  return {
    rest,
    order: {
      type: draft.orderType || 'DINE_IN',
      source: draft.source || 'POS',
      tableId: table ? table.id : null,
      tableName,
      customerId: customer ? customer.id : null,
      customerName: draft.customerName || (customer ? customer.name : 'Walk-in Guest'),
      customerPhone: draft.customerPhone || (customer ? customer.phone : '+91 90000 00000'),
      status: draft.status || 'NEW',
      paymentStatus: draft.paymentStatus || 'Pending',
      paymentMethod: draft.paymentMethod || 'Unpaid',
      cashReceived: draft.cashReceived !== undefined && draft.cashReceived !== '' ? Number(draft.cashReceived) : undefined,
      changeDue: draft.changeDue !== undefined && draft.changeDue !== '' ? Number(draft.changeDue) : undefined,
      splitPayment: draft.splitPayment || '',
      items: normalizedItems,
      subtotal,
      discount,
      taxable,
      cgst,
      sgst,
      total
    },
    table,
    customer,
    print: body.print || {}
  };
}

async function createJobsForOrder({ rest, order, print }) {
  const types = [];
  if (print.bill) types.push('BILL');
  if (print.kot) types.push('KOT');
  const jobs = [];
  for (const type of types) {
    const paperWidth = rest.printSettings?.paperWidth || rest.printerWidth || '80mm';
    const payload = {
      type,
      paperWidth,
      storeName: rest.name,
      restaurantId: rest.id,
      rest: snapshotRest(rest),
      order: snapshotOrder(order),
      printedAt: new Date().toISOString()
    };
    const job = store.createPrintJob({
      restaurantId: rest.id,
      orderId: order.id,
      type,
      paperWidth,
      payload,
      status: 'queued',
      dispatch: 'browser'
    });
    const result = await dispatchJob({ type, payload, rest });
    const updated = store.updatePrintJob(job.id, {
      status: result.status,
      dispatch: result.dispatch,
      printerName: result.printerName,
      error: result.error,
      attempts: result.attempts,
      printedAt: result.printedAt || null
    });
    jobs.push(updated);
  }
  return jobs;
}

function sampleTestOrder(rest) {
  const num = Math.floor(1000 + Math.random() * 8999);
  const subtotal = 385;
  const taxable = 385;
  const cgst = round2(taxable * Number(rest.cgstRate ?? 2.5) / 100);
  const sgst = round2(taxable * Number(rest.sgstRate ?? 2.5) / 100);
  const total = round2(taxable + cgst + sgst);
  return {
    id: 'TEST-' + num,
    invoiceNo: 'TEST-' + num,
    kotNo: 'TEST-KOT',
    type: 'DINE_IN',
    source: 'PRINTER_TEST',
    tableName: 'Counter',
    customerName: 'Printer Test',
    customerPhone: '',
    date: istDate(),
    time: istTime(),
    items: [
      { name: 'Butter Garlic Naan', qty: 2, price: 75, variant: 'Standard', addons: [], note: 'Test print' },
      { name: 'Paneer Tikka Lababdar', qty: 1, price: 235, variant: 'Half Portion', addons: [], note: '' }
    ],
    subtotal,
    discount: 0,
    taxable,
    cgst,
    sgst,
    total,
    paymentStatus: 'Paid',
    paymentMethod: 'Cash',
    cashReceived: 500,
    changeDue: round2(500 - total),
    createdAt: new Date().toISOString()
  };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
const routes = [];

function route(method, pattern, handler) {
  const keys = [];
  const regex = new RegExp('^' + pattern.replace(/:([a-zA-Z]+)/g, (_, k) => {
    keys.push(k);
    return '([^/]+)';
  }) + '$');
  routes.push({ method, regex, keys, handler });
}

route('GET', '/api/health', async (req, res) => {
  const row = store.getState();
  const state = row?.data || null;
  const rest = state ? findRestaurant(state, state.ui?.activeRestaurantId) : null;
  sendJson(res, 200, {
    ok: true,
    service: 'spice-route-os-backend',
    time: new Date().toISOString(),
    hasState: !!row,
    sqlite: true,
    printer: rest ? getPrintSettings(rest) : null
  });
});

route('GET', '/api/state', async (req, res) => {
  const row = store.getState();
  sendJson(res, 200, { data: row?.data || null, updatedAt: row?.updatedAt || null });
});

route('PUT', '/api/state', async (req, res) => {
  const body = await readJson(req);
  const data = body?.data ?? body;
  if (!data || !Array.isArray(data.restaurants) || !data.ui) {
    return sendJson(res, 400, { error: 'Invalid state payload' });
  }
  // Print jobs live in their own SQLite table; never accept them from client snapshots.
  delete data.printJobs;
  const updatedAt = store.setState(data);
  sendJson(res, 200, { ok: true, updatedAt });
});

route('DELETE', '/api/state', async (req, res) => {
  store.resetState();
  sendJson(res, 200, { ok: true });
});

route('POST', '/api/auth/login', async (req, res) => {
  const body = await readJson(req);
  const { accountId, pin } = body || {};
  const state = getStateOrThrow();
  const account = (state.staffAccounts || []).find((a) => a.id === accountId);
  if (!account || String(pin || '').trim() !== String(account.pin)) {
    return sendJson(res, 401, { error: 'Incorrect PIN' });
  }
  const token = crypto.randomUUID();
  store.createSession(token, account.id, account.role);
  sendJson(res, 200, {
    token,
    user: { id: account.id, name: account.name, role: account.role, signedInAt: Date.now() }
  });
});

route('POST', '/api/auth/logout', async (req, res) => {
  const body = await readJson(req);
  const token = body?.token || req.headers['x-session-token'];
  if (token) store.deleteSession(token);
  sendJson(res, 200, { ok: true });
});

route('POST', '/api/orders', async (req, res) => {
  const body = await readJson(req);
  const state = getStateOrThrow();
  const { rest, order: draftOrder, table, customer, print } = normalizeDraft(state, body);
  const orderNum = nextOrderNumber(state);
  const invoiceNum = nextInvoiceNumber(state);

  const order = {
    ...draftOrder,
    id: `ORD-${orderNum}`,
    invoiceNo: `INV-${new Date().getFullYear()}-${invoiceNum}`,
    kotNo: `KOT-${orderNum}`,
    restaurantId: rest.id,
    createdAt: Date.now(),
    date: istDate(),
    time: istTime(),
    stockDeducted: false
  };

  state.orders = state.orders || [];
  state.orders.unshift(order);

  if (table) {
    table.status = 'Occupied';
    table.orderId = order.id;
  }

  if (customer && order.paymentStatus === 'Paid') {
    customer.visits = Number(customer.visits || 0) + 1;
    customer.totalSpend = round2(Number(customer.totalSpend || 0) + order.total);
    customer.points = Number(customer.points || 0) + Math.floor(order.total / 20);
    customer.lastVisit = istDate();
  }

  state.notifications = state.notifications || [];
  state.notifications.unshift({
    id: store.makeId('NOT'),
    title: `New POS Order ${order.id}`,
    message: `${order.tableName} • ${order.items.length} items (₹${order.total}) sent to KDS`,
    time: 'Just now',
    type: 'order',
    read: false
  });

  store.setState(state);
  const jobs = await createJobsForOrder({ rest, order, print });
  sendJson(res, 201, { order, jobs, state });
});

route('POST', '/api/public/bookings', async (req, res) => {
  const body = await readJson(req);
  const state = getStateOrThrow();
  const rest = findRestaurant(state, body.restaurantId);
  const booking = {
    id: `BK-${Math.floor(8000 + Math.random() * 1900)}`,
    restaurantId: rest.id,
    customerName: String(body.customerName || '').trim(),
    phone: String(body.phone || '').trim(),
    email: String(body.email || '').trim(),
    date: body.date || istDate(),
    timeSlot: body.timeSlot || '08:00 PM',
    guests: Math.max(1, Number(body.guests || 2)),
    preference: body.preference || 'Any',
    tableId: '',
    status: 'Pending',
    notes: body.notes || '',
    createdAt: Date.now()
  };
  if (!booking.customerName || !booking.phone) {
    return sendJson(res, 400, { error: 'Name and phone are required' });
  }
  state.bookings = state.bookings || [];
  state.bookings.unshift(booking);
  state.notifications = state.notifications || [];
  state.notifications.unshift({
    id: store.makeId('NOT'),
    title: 'New Website Table Reservation',
    message: `${booking.customerName} requested a table for ${booking.guests} guests at ${booking.timeSlot}.`,
    time: 'Just now',
    type: 'booking',
    read: false
  });
  store.setState(state);
  sendJson(res, 201, { booking, state });
});

route('POST', '/api/public/reviews', async (req, res) => {
  const body = await readJson(req);
  const state = getStateOrThrow();
  const rest = findRestaurant(state, body.restaurantId);
  const review = {
    id: `RV-${Math.floor(100 + Math.random() * 900)}`,
    restaurantId: rest.id,
    name: String(body.name || 'Guest').trim(),
    rating: Math.max(1, Math.min(5, Number(body.rating || 5))),
    message: String(body.message || '').trim(),
    date: istDate(),
    source: body.source || 'Website',
    status: 'New',
    reply: ''
  };
  if (!review.message) return sendJson(res, 400, { error: 'Review message is required' });
  state.reviews = state.reviews || [];
  state.reviews.unshift(review);
  store.setState(state);
  sendJson(res, 201, { review, state });
});

route('GET', '/api/print-jobs', async (req, res, { query }) => {
  const restaurantId = query.get('restaurantId') || undefined;
  const limit = Number(query.get('limit') || 60);
  const state = store.getState()?.data || null;
  const rest = state ? findRestaurant(state, restaurantId || state.ui?.activeRestaurantId) : null;
  sendJson(res, 200, {
    jobs: store.listPrintJobs(restaurantId, limit),
    printer: rest ? getPrintSettings(rest) : null
  });
});

route('POST', '/api/print-jobs', async (req, res) => {
  const body = await readJson(req);
  const state = getStateOrThrow();
  const rest = findRestaurant(state, body.restaurantId);
  if (!rest) return sendJson(res, 400, { error: 'Restaurant not found' });

  const type = String(body.type || 'BILL').toUpperCase();
  let payload = body.payload;
  let orderId = body.orderId || null;

  if (type === 'TEST' || !payload) {
    const order = type === 'TEST'
      ? sampleTestOrder(rest)
      : (state.orders || []).find((o) => o.id === body.orderId || o.invoiceNo === body.orderId);
    if (!order) return sendJson(res, 404, { error: 'Order not found for print job' });
    orderId = order.id;
    payload = {
      type: type === 'TEST' ? 'BILL' : type,
      paperWidth: body.paperWidth || rest.printSettings?.paperWidth || rest.printerWidth || '80mm',
      restaurantId: rest.id,
      rest: snapshotRest(rest),
      order: snapshotOrder(order),
      printedAt: new Date().toISOString()
    };
  } else {
    payload = { ...payload };
    payload.rest = { ...(payload.rest || snapshotRest(rest)), printSettings: getPrintSettings(rest) };
    payload.paperWidth = body.paperWidth || payload.paperWidth || rest.printSettings?.paperWidth || rest.printerWidth || '80mm';
  }

  const job = store.createPrintJob({
    restaurantId: rest.id,
    orderId,
    type,
    paperWidth: payload.paperWidth,
    payload,
    status: 'queued',
    dispatch: 'browser'
  });

  const result = await dispatchJob({ type: payload.type || type, payload, rest });
  const updated = store.updatePrintJob(job.id, {
    status: result.status,
    dispatch: result.dispatch,
    printerName: result.printerName,
    error: result.error,
    attempts: result.attempts,
    printedAt: result.printedAt || null
  });

  sendJson(res, 201, { job: updated, printer: getPrintSettings(rest) });
});

route('POST', '/api/print-jobs/:id/retry', async (req, res, { params }) => {
  const state = getStateOrThrow();
  const job = store.getPrintJob(params.id);
  if (!job) return sendJson(res, 404, { error: 'Print job not found' });
  const rest = findRestaurant(state, job.restaurantId);
  const attempts = Number(job.attempts || 0) + 1;
  const result = await dispatchJob({ type: job.type, payload: job.payload, rest });
  const updated = store.updatePrintJob(job.id, {
    status: result.status,
    dispatch: result.dispatch,
    printerName: result.printerName,
    error: result.error,
    attempts: result.dispatch === 'network' ? attempts : job.attempts,
    printedAt: result.printedAt || null
  });
  sendJson(res, 200, { job: updated });
});

route('PATCH', '/api/print-jobs/:id', async (req, res, { params }) => {
  const body = await readJson(req);
  const job = store.getPrintJob(params.id);
  if (!job) return sendJson(res, 404, { error: 'Print job not found' });
  const patch = {};
  if (body.status) patch.status = body.status;
  if (body.dispatch) patch.dispatch = body.dispatch;
  if (body.printerName) patch.printerName = body.printerName;
  if (body.error !== undefined) patch.error = body.error;
  if (body.status === 'printed') patch.printedAt = new Date().toISOString();
  const updated = store.updatePrintJob(job.id, patch);
  sendJson(res, 200, { job: updated });
});

route('DELETE', '/api/print-jobs', async (req, res, { query }) => {
  store.clearPrintJobs(query.get('restaurantId') || undefined);
  sendJson(res, 200, { ok: true });
});

route('POST', '/api/printers/test', async (req, res) => {
  const body = await readJson(req);
  const state = getStateOrThrow();
  const rest = findRestaurant(state, body.restaurantId);
  if (!rest) return sendJson(res, 400, { error: 'Restaurant not found' });
  if (body.printSettings) {
    rest.printSettings = { ...(rest.printSettings || {}), ...body.printSettings };
    store.setState(state);
  }
  const order = sampleTestOrder(rest);
  const payload = {
    type: 'BILL',
    paperWidth: rest.printSettings?.paperWidth || rest.printerWidth || '80mm',
    restaurantId: rest.id,
    rest: snapshotRest(rest),
    order,
    printedAt: new Date().toISOString()
  };
  const job = store.createPrintJob({
    restaurantId: rest.id,
    orderId: order.id,
    type: 'TEST',
    paperWidth: payload.paperWidth,
    payload,
    status: 'queued',
    dispatch: 'browser'
  });
  const result = await dispatchJob({ type: 'BILL', payload, rest });
  const updated = store.updatePrintJob(job.id, {
    status: result.status,
    dispatch: result.dispatch,
    printerName: result.printerName,
    error: result.error,
    attempts: result.attempts,
    printedAt: result.printedAt || null
  });
  sendJson(res, 201, { job: updated, printer: getPrintSettings(rest), state });
});

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;

  if (!pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed' });
    return serveStatic(req, res, pathname);
  }

  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = r.regex.exec(pathname);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
    try {
      await r.handler(req, res, { params, query: url.searchParams });
    } catch (err) {
      console.error('[server]', err);
      if (!res.headersSent) sendJson(res, err.status || 500, { error: err.message || 'Internal server error' });
    }
    return;
  }
  sendJson(res, 404, { error: 'API route not found' });
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`Spice Route OS running at http://localhost:${PORT}`);
    console.log(`SQLite database: ${store.DB_PATH}`);
  });
}

module.exports = { server };
