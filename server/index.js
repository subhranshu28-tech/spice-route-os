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

function getAuthToken(req, body) {
  const header = req.headers['x-session-token'];
  const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  return (body && body.token) || header || bearer || null;
}

function requireAuth(req, body) {
  const token = getAuthToken(req, body);
  const session = token ? store.getSession(token) : null;
  if (!session) {
    const err = new Error('Please sign in to continue');
    err.status = 401;
    throw err;
  }
  return session;
}

function publicState(state) {
  if (!state) return null;
  const copy = { ...state };
  delete copy.staffSession;
  delete copy.printJobs;
  if (Array.isArray(state.staffAccounts)) {
    copy.staffAccounts = state.staffAccounts.map(({ pin, ...account }) => account);
  }
  return copy;
}

function deductInventoryForOrder(state, order) {
  if (order.stockDeducted) return;
  const restId = order.restaurantId;
  const menu = state.menu || [];
  const inventory = state.inventory || [];
  (order.items || []).forEach((item) => {
    const menuObj = menu.find((m) => m.name === item.name && m.restaurantId === restId) || menu.find((m) => m.name === item.name);
    if (!menuObj || !Array.isArray(menuObj.recipe)) return;
    menuObj.recipe.forEach((rec) => {
      const inv = inventory.find((i) => i.id === rec.ingredientId);
      if (!inv) return;
      const used = Number((Number(rec.qty || 0) * Number(item.qty || 0)).toFixed(2));
      inv.stock = Math.max(0, Number((Number(inv.stock || 0) - used).toFixed(2)));
      state.stockLogs = state.stockLogs || [];
      state.stockLogs.unshift({
        id: store.makeId('SL'),
        date: istDate(),
        time: istTime(),
        ingredientName: inv.name,
        type: 'Order Deduction',
        change: `-${used} ${inv.unit}`,
        note: `Auto-deducted for Order ${order.id}`
      });
      if (inv.stock <= inv.minStock) {
        state.notifications = state.notifications || [];
        state.notifications.unshift({
          id: store.makeId('NOT'),
          title: `Low Stock: ${inv.name}`,
          message: `Remaining ${inv.stock} ${inv.unit} (Min: ${inv.minStock} ${inv.unit})`,
          time: 'Just now',
          type: 'inventory',
          read: false
        });
      }
    });
  });
  order.stockDeducted = true;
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
      splitCash: draft.splitCash !== undefined && draft.splitCash !== '' ? Number(draft.splitCash) : undefined,
      splitUpi: draft.splitUpi !== undefined && draft.splitUpi !== '' ? Number(draft.splitUpi) : undefined,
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

route('GET', '/api/bootstrap', async (req, res) => {
  const row = store.getState();
  sendJson(res, 200, { data: publicState(row?.data || null), updatedAt: row?.updatedAt || null, online: true });
});

route('GET', '/api/state', async (req, res) => {
  requireAuth(req);
  const row = store.getState();
  sendJson(res, 200, { data: publicState(row?.data || null), updatedAt: row?.updatedAt || null });
});

route('PUT', '/api/state', async (req, res) => {
  const body = await readJson(req);
  const data = body?.data ?? body;
  if (!data || !Array.isArray(data.restaurants) || !data.ui) {
    return sendJson(res, 400, { error: 'Invalid state payload' });
  }
  const existing = store.getState()?.data || null;
  // First-run seeding is allowed while the database is empty; after that only signed-in staff can write.
  if (existing) requireAuth(req, body);
  // Print jobs live in their own SQLite table; never accept them from client snapshots.
  delete data.printJobs;
  delete data.staffSession;
  // Never let a redacted client snapshot wipe stored staff PINs.
  if (existing && Array.isArray(existing.staffAccounts) && Array.isArray(data.staffAccounts)) {
    data.staffAccounts = data.staffAccounts.map((acc) => {
      const prev = existing.staffAccounts.find((p) => p.id === acc.id);
      return { ...acc, pin: acc.pin || (prev ? prev.pin : '') };
    });
  }
  const updatedAt = store.setState(data);
  sendJson(res, 200, { ok: true, updatedAt });
});

route('DELETE', '/api/state', async (req, res) => {
  requireAuth(req);
  store.resetState();
  sendJson(res, 200, { ok: true });
});

const loginAttempts = new Map();
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;

function loginThrottleKey(req, identifier) {
  const ip = (req.socket && req.socket.remoteAddress) || 'unknown';
  return `${ip}:${String(identifier || '').trim().toLowerCase()}`;
}

function loginBlocked(key) {
  const rec = loginAttempts.get(key);
  if (!rec) return false;
  if (Date.now() - rec.first > LOGIN_WINDOW_MS) {
    loginAttempts.delete(key);
    return false;
  }
  return rec.count >= LOGIN_MAX_FAILURES;
}

function recordLoginFailure(key) {
  const now = Date.now();
  const rec = loginAttempts.get(key);
  if (!rec || now - rec.first > LOGIN_WINDOW_MS) {
    loginAttempts.set(key, { first: now, count: 1 });
  } else {
    rec.count += 1;
  }
}

function matchStaffAccount(accounts, identifier) {
  const needle = String(identifier || '').trim().toLowerCase();
  if (!needle) return null;
  return accounts.find((a) => {
    const keys = [a.id, a.email, a.name, String(a.name || '').replace(/\s*\(.*\)\s*$/, '')];
    return keys.some((k) => k && String(k).trim().toLowerCase() === needle);
  }) || null;
}

function secureEquals(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

route('POST', '/api/auth/login', async (req, res) => {
  const body = await readJson(req);
  const identifier = body?.identifier ?? body?.email ?? body?.accountId ?? '';
  const credential = body?.pin ?? body?.password ?? '';
  if (!String(identifier).trim() || !String(credential).trim()) {
    return sendJson(res, 400, { error: 'Enter your email / staff ID and PIN to sign in' });
  }
  const throttleKey = loginThrottleKey(req, identifier);
  if (loginBlocked(throttleKey)) {
    return sendJson(res, 429, { error: 'Too many failed sign-in attempts. Please wait a few minutes and try again.' });
  }
  const state = getStateOrThrow();
  const account = matchStaffAccount(state.staffAccounts || [], identifier);
  if (!account || !account.pin || !secureEquals(String(credential).trim(), String(account.pin))) {
    recordLoginFailure(throttleKey);
    return sendJson(res, 401, { error: 'Incorrect email or PIN' });
  }
  loginAttempts.delete(throttleKey);
  const token = crypto.randomBytes(32).toString('hex');
  store.createSession(token, account.id, account.role);
  sendJson(res, 200, {
    token,
    user: {
      id: account.id,
      name: account.name,
      role: account.role,
      email: account.email || '',
      signedInAt: Date.now()
    },
    state: publicState(state)
  });
});

route('GET', '/api/auth/me', async (req, res) => {
  const session = requireAuth(req);
  const state = getStateOrThrow();
  const account = (state.staffAccounts || []).find((a) => a.id === session.staffId);
  if (!account) return sendJson(res, 401, { error: 'Session account not found' });
  sendJson(res, 200, {
    user: {
      id: account.id,
      name: account.name,
      role: account.role,
      email: account.email || '',
      signedInAt: Date.parse(session.createdAt) || Date.now()
    }
  });
});

route('POST', '/api/auth/logout', async (req, res) => {
  const body = await readJson(req);
  const token = getAuthToken(req, body);
  if (token) store.deleteSession(token);
  sendJson(res, 200, { ok: true });
});

route('POST', '/api/orders', async (req, res) => {
  requireAuth(req);
  const body = await readJson(req);
  const state = getStateOrThrow();
  // Idempotent checkout: a retried/double-submitted request returns the original order.
  if (body.clientRequestId) {
    const existing = (state.orders || []).find((o) => o.clientRequestId === body.clientRequestId);
    if (existing) {
      return sendJson(res, 200, { order: existing, jobs: [], state: publicState(state), duplicate: true });
    }
  }
  const { rest, order: draftOrder, table, customer, print } = normalizeDraft(state, body);
  const orderNum = nextOrderNumber(state);
  const invoiceNum = nextInvoiceNumber(state);
  const isPaid = draftOrder.paymentStatus === 'Paid';

  if (isPaid && draftOrder.paymentMethod === 'Cash') {
    const received = Number(draftOrder.cashReceived);
    if (!Number.isFinite(received) || received + 0.005 < draftOrder.total) {
      return sendJson(res, 400, { error: 'Cash received is less than the bill total' });
    }
    draftOrder.cashReceived = round2(received);
    draftOrder.changeDue = round2(received - draftOrder.total);
  }
  if (isPaid && draftOrder.paymentMethod === 'Split (UPI + Cash)') {
    const cashPart = Number(draftOrder.splitCash || 0);
    const upiPart = Number(draftOrder.splitUpi || 0);
    if (!Number.isFinite(cashPart) || !Number.isFinite(upiPart) || cashPart < 0 || upiPart < 0 || Math.abs(round2(cashPart + upiPart) - draftOrder.total) > 0.01) {
      return sendJson(res, 400, { error: 'Split amounts must add up to the bill total' });
    }
    draftOrder.splitPayment = `Cash ₹${cashPart.toFixed(2)} + UPI ₹${upiPart.toFixed(2)}`;
  }

  const order = {
    ...draftOrder,
    id: `ORD-${orderNum}`,
    invoiceNo: `INV-${new Date().getFullYear()}-${invoiceNum}`,
    kotNo: `KOT-${orderNum}`,
    restaurantId: rest.id,
    clientRequestId: body.clientRequestId || undefined,
    createdAt: Date.now(),
    date: istDate(),
    time: istTime(),
    paidAt: isPaid ? new Date().toISOString() : undefined,
    stockDeducted: false
  };

  state.orders = state.orders || [];
  state.orders.unshift(order);

  if (table) {
    table.status = 'Occupied';
    table.orderId = order.id;
  }

  if (customer && isPaid) {
    customer.visits = Number(customer.visits || 0) + 1;
    customer.totalSpend = round2(Number(customer.totalSpend || 0) + order.total);
    customer.points = Number(customer.points || 0) + Math.floor(order.total / 20);
    customer.lastVisit = istDate();
    order.customerCounted = true;
  }

  state.notifications = state.notifications || [];
  state.notifications.unshift({
    id: store.makeId('NOT'),
    title: `New POS Order ${order.id}`,
    message: `${order.tableName} • ${order.items.length} items (₹${order.total}) ${isPaid ? 'paid' : 'sent to KDS'}`,
    time: 'Just now',
    type: 'order',
    read: false
  });

  store.setState(state);
  const jobs = await createJobsForOrder({ rest, order, print });
  sendJson(res, 201, { order, jobs, state: publicState(state) });
});

route('POST', '/api/orders/:id/settle', async (req, res, { params }) => {
  requireAuth(req);
  const body = await readJson(req);
  const state = getStateOrThrow();
  const order = (state.orders || []).find((o) => o.id === params.id);
  if (!order) return sendJson(res, 404, { error: 'Order not found' });
  const rest = findRestaurant(state, order.restaurantId || body.restaurantId);
  if (!rest) return sendJson(res, 400, { error: 'Restaurant not found' });
  if (order.status === 'CANCELLED') return sendJson(res, 409, { error: 'Cancelled orders cannot be settled' });
  if (order.paymentStatus === 'Paid') return sendJson(res, 409, { error: 'Order is already paid' });

  const method = String(body.paymentMethod || 'Cash');
  const total = round2(Number(order.total || 0));
  let cashReceived;
  let changeDue = 0;
  let splitPayment = '';
  if (method === 'Cash') {
    const received = Number(body.cashReceived);
    if (!Number.isFinite(received) || received + 0.005 < total) {
      return sendJson(res, 400, { error: 'Cash received is less than the bill total' });
    }
    cashReceived = round2(received);
    changeDue = round2(received - total);
  } else if (method === 'Split (UPI + Cash)') {
    const cashPart = round2(Number(body.splitCash || 0));
    const upiPart = round2(Number(body.splitUpi || 0));
    if (cashPart < 0 || upiPart < 0 || Math.abs(round2(cashPart + upiPart) - total) > 0.01) {
      return sendJson(res, 400, { error: 'Split amounts must add up to the bill total' });
    }
    splitPayment = `Cash ₹${cashPart.toFixed(2)} + UPI ₹${upiPart.toFixed(2)}`;
  }

  order.paymentStatus = 'Paid';
  order.paymentMethod = method;
  if (cashReceived !== undefined) {
    order.cashReceived = cashReceived;
    order.changeDue = changeDue;
  } else {
    delete order.cashReceived;
    delete order.changeDue;
  }
  order.splitPayment = splitPayment;
  order.paidAt = new Date().toISOString();

  if (body.complete !== false) {
    order.status = 'COMPLETED';
    if (order.tableId) {
      const tbl = (state.tables || []).find((t) => t.id === order.tableId);
      if (tbl && tbl.orderId === order.id) {
        tbl.status = 'Cleaning';
        tbl.orderId = null;
      }
    }
    deductInventoryForOrder(state, order);
  }

  if (order.customerId && !order.customerCounted) {
    const cust = (state.customers || []).find((c) => c.id === order.customerId);
    if (cust) {
      cust.visits = Number(cust.visits || 0) + 1;
      cust.totalSpend = round2(Number(cust.totalSpend || 0) + total);
      cust.points = Number(cust.points || 0) + Math.floor(total / 20);
      cust.lastVisit = istDate();
    }
    order.customerCounted = true;
  }

  state.notifications = state.notifications || [];
  state.notifications.unshift({
    id: store.makeId('NOT'),
    title: `Payment received ${order.id}`,
    message: `${order.tableName} settled via ${method} · ₹${total}`,
    time: 'Just now',
    type: 'order',
    read: false
  });

  store.setState(state);
  const jobs = await createJobsForOrder({ rest, order, print: body.print || {} });
  sendJson(res, 200, { order, jobs, state: publicState(state) });
});

route('POST', '/api/public/bookings', async (req, res) => {
  const body = await readJson(req);
  const state = getStateOrThrow();
  const rest = findRestaurant(state, body.restaurantId);
  if (!rest) return sendJson(res, 400, { error: 'Restaurant not found' });
  const customerName = String(body.customerName || '').trim();
  const phone = String(body.phone || '').trim();
  if (!customerName || !phone) {
    return sendJson(res, 400, { error: 'Name and phone are required' });
  }
  const date = body.date || istDate();
  const timeSlot = body.timeSlot || '08:00 PM';
  const guests = Math.max(1, Number(body.guests || 2));
  const preference = body.preference || 'Any';
  const duplicate = (state.bookings || []).find((b) => b.phone === phone && b.date === date && b.timeSlot === timeSlot && !['Cancelled', 'Rejected'].includes(b.status));
  if (duplicate) {
    return sendJson(res, 409, { error: `You already have booking ${duplicate.id} for ${date} at ${timeSlot}`, existing: duplicate });
  }
  const busyTableIds = new Set((state.bookings || [])
    .filter((b) => b.date === date && b.timeSlot === timeSlot && ['Confirmed', 'Arrived'].includes(b.status) && b.tableId)
    .map((b) => b.tableId));
  const tables = state.tables || [];
  const candidate = tables.find((t) => !busyTableIds.has(t.id) && t.capacity >= guests && t.zone === preference)
    || tables.find((t) => !busyTableIds.has(t.id) && t.capacity >= guests);
  const booking = {
    id: `BK-${Math.floor(8000 + Math.random() * 1900)}`,
    restaurantId: rest.id,
    customerName,
    phone,
    email: String(body.email || '').trim(),
    date,
    timeSlot,
    guests,
    preference,
    tableId: candidate ? candidate.id : '',
    status: 'Pending',
    notes: String(body.notes || '').trim(),
    createdAt: Date.now()
  };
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
  sendJson(res, 201, { booking, state: publicState(state) });
});

route('PATCH', '/api/public/bookings/:id', async (req, res, { params }) => {
  const body = await readJson(req);
  const state = getStateOrThrow();
  const wanted = String(params.id || '').trim().toUpperCase();
  const booking = (state.bookings || []).find((b) => String(b.id || '').toUpperCase() === wanted);
  if (!booking) return sendJson(res, 404, { error: 'Booking not found' });
  if (['Cancelled', 'Rejected', 'Completed'].includes(booking.status)) {
    return sendJson(res, 409, { error: `Booking ${booking.id} is already ${String(booking.status).toLowerCase()} and cannot be changed` });
  }
  if (body.status === 'Cancelled') {
    booking.status = 'Cancelled';
    if (booking.tableId) {
      const tbl = (state.tables || []).find((t) => t.id === booking.tableId);
      if (tbl && tbl.status === 'Reserved') tbl.status = 'Available';
    }
  } else if (body.timeSlot) {
    const nextSlot = String(body.timeSlot).trim().slice(0, 16);
    if (!nextSlot) return sendJson(res, 400, { error: 'Choose a valid time slot' });
    const busyTableIds = new Set((state.bookings || [])
      .filter((b) => b.id !== booking.id && b.date === booking.date && b.timeSlot === nextSlot && ['Confirmed', 'Arrived'].includes(b.status) && b.tableId)
      .map((b) => b.tableId));
    booking.previousTimeSlot = booking.timeSlot;
    booking.timeSlot = nextSlot;
    if (booking.status === 'Confirmed') booking.status = 'Pending';
    if (booking.tableId && busyTableIds.has(booking.tableId)) {
      const tables = state.tables || [];
      const candidate = tables.find((t) => !busyTableIds.has(t.id) && t.capacity >= booking.guests && t.zone === booking.preference)
        || tables.find((t) => !busyTableIds.has(t.id) && t.capacity >= booking.guests);
      booking.tableId = candidate ? candidate.id : '';
    }
    state.notifications = state.notifications || [];
    state.notifications.unshift({
      id: store.makeId('NOT'),
      title: 'Reservation Rescheduled',
      message: `${booking.customerName} moved ${booking.id} to ${nextSlot} on ${booking.date}.`,
      time: 'Just now',
      type: 'booking',
      read: false
    });
  } else {
    return sendJson(res, 400, { error: 'Nothing to update' });
  }
  store.setState(state);
  sendJson(res, 200, { booking, state: publicState(state) });
});

route('POST', '/api/public/qr-orders', async (req, res) => {
  const body = await readJson(req);
  const state = getStateOrThrow();
  const rest = findRestaurant(state, body.restaurantId);
  if (!rest) return sendJson(res, 400, { error: 'Restaurant not found' });
  const table = (state.tables || []).find((t) => t.id === body.tableId) || null;
  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (!rawItems.length) return sendJson(res, 400, { error: 'Add at least one item before placing the order' });
  const items = [];
  for (const raw of rawItems) {
    const menuItem = (state.menu || []).find((m) => m.id === raw.menuId || m.name === raw.name);
    if (!menuItem || menuItem.available === false) {
      return sendJson(res, 400, { error: `Item "${raw.name || raw.menuId || 'Unknown'}" is not available` });
    }
    if (menuItem.restaurantId && menuItem.restaurantId !== rest.id) {
      return sendJson(res, 400, { error: `Item "${menuItem.name}" is not on this outlet's menu` });
    }
    items.push({
      menuId: menuItem.id,
      name: menuItem.name,
      qty: Math.max(1, Math.min(50, Math.floor(Number(raw.qty || 1)))),
      price: Number(menuItem.price || 0),
      isVeg: !!menuItem.isVeg,
      variant: 'Standard',
      addons: [],
      note: 'Self QR Order'
    });
  }
  const draft = {
    orderType: 'DINE_IN',
    source: 'QR_ORDER',
    tableId: table ? table.id : null,
    customerName: `QR Guest (${table ? table.name : 'Table'})`,
    customerPhone: '+91 98000 11223',
    paymentStatus: 'Pending',
    paymentMethod: body.paymentMethod === 'upi' ? 'UPI' : 'Pay at Counter',
    items
  };
  const { order: draftOrder, table: resolvedTable } = normalizeDraft(state, { restaurantId: rest.id, draft });
  const orderNum = nextOrderNumber(state);
  const invoiceNum = nextInvoiceNumber(state);
  const order = {
    ...draftOrder,
    id: `ORD-${orderNum}`,
    invoiceNo: `INV-${new Date().getFullYear()}-${invoiceNum}`,
    kotNo: `KOT-${orderNum}`,
    restaurantId: rest.id,
    status: 'NEW',
    createdAt: Date.now(),
    date: istDate(),
    time: istTime(),
    stockDeducted: false
  };
  state.orders = state.orders || [];
  state.orders.unshift(order);
  if (resolvedTable) {
    resolvedTable.status = 'Occupied';
    resolvedTable.orderId = order.id;
  }
  state.notifications = state.notifications || [];
  state.notifications.unshift({
    id: store.makeId('NOT'),
    title: `New QR Order ${order.id}`,
    message: `Table ${order.tableName} placed order (₹${order.total}) via QR Menu`,
    time: 'Just now',
    type: 'order',
    read: false
  });
  store.setState(state);
  const autoKot = rest.printSettings?.autoPrintKot !== false;
  const jobs = await createJobsForOrder({ rest, order, print: { bill: false, kot: autoKot } });
  sendJson(res, 201, { order, jobs, state: publicState(state) });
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
  sendJson(res, 201, { review, state: publicState(state) });
});

route('GET', '/api/print-jobs', async (req, res, { query }) => {
  requireAuth(req);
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
  requireAuth(req);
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
  requireAuth(req);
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
  requireAuth(req);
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
  requireAuth(req);
  store.clearPrintJobs(query.get('restaurantId') || undefined);
  sendJson(res, 200, { ok: true });
});

route('POST', '/api/printers/test', async (req, res) => {
  requireAuth(req);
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
  sendJson(res, 201, { job: updated, printer: getPrintSettings(rest), state: publicState(state) });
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
