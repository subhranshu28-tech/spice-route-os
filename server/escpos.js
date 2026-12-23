'use strict';

/**
 * Minimal dependency-free ESC/POS builder for 58mm and 80mm thermal printers.
 * Produces plain text + ESC/POS control bytes. Rupee glyph is replaced by "Rs."
 * because standard thermal codepages do not carry U+20B9.
 */

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

const CMD = {
  init: Buffer.from([ESC, 0x40]),
  alignLeft: Buffer.from([ESC, 0x61, 0x00]),
  alignCenter: Buffer.from([ESC, 0x61, 0x01]),
  alignRight: Buffer.from([ESC, 0x61, 0x02]),
  boldOn: Buffer.from([ESC, 0x45, 0x01]),
  boldOff: Buffer.from([ESC, 0x45, 0x00]),
  sizeDouble: Buffer.from([GS, 0x21, 0x11]),
  sizeNormal: Buffer.from([GS, 0x21, 0x00]),
  cut: Buffer.from([GS, 0x56, 0x42, 0x00]),
  drawerKick: Buffer.from([ESC, 0x70, 0x00, 0x19, 0xfa])
};

function clean(value) {
  return String(value ?? '')
    .replace(/₹/g, 'Rs.')
    .replace(/[–—]/g, '-')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7e\n]/g, '');
}

function money(value) {
  const n = Number(value || 0);
  return n.toFixed(2);
}

function wrap(text, width) {
  const words = clean(text).split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let line = '';
  for (const word of words) {
    if (!line) {
      if (word.length <= width) {
        line = word;
      } else {
        let rest = word;
        while (rest.length > width) {
          lines.push(rest.slice(0, width));
          rest = rest.slice(width);
        }
        line = rest;
      }
    } else if (line.length + 1 + word.length <= width) {
      line += ' ' + word;
    } else {
      lines.push(line);
      line = word.length > width ? word.slice(0, width) : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function pair(left, right, width) {
  const l = clean(left);
  const r = clean(right);
  const gap = Math.max(1, width - l.length - r.length);
  if (l.length + r.length + 1 > width) {
    return [l, ' '.repeat(Math.max(0, width - r.length)) + r];
  }
  return [l + ' '.repeat(gap) + r];
}

function divider(width, char = '-') {
  return char.repeat(width);
}

function paperWidthMm(payload, fallback = '80mm') {
  const raw = String(payload?.paperWidth || payload?.rest?.printerWidth || fallback || '80mm');
  return raw.includes('58') ? 58 : 80;
}

function cols(mm) {
  return mm === 58 ? 32 : 48;
}

function buildBill(payload) {
  const mm = paperWidthMm(payload);
  const w = cols(mm);
  const rest = payload.rest || {};
  const order = payload.order || {};
  const chunks = [];

  const push = (text = '') => chunks.push(Buffer.from(clean(text) + '\n', 'latin1'));

  chunks.push(CMD.init);

  chunks.push(CMD.alignCenter, CMD.boldOn, CMD.sizeDouble);
  push((rest.name || 'RESTAURANT').toUpperCase());
  chunks.push(CMD.sizeNormal, CMD.boldOff);
  (rest.address ? wrap(rest.address, w) : []).forEach(push);
  if (rest.phone) push('Tel: ' + rest.phone);
  if (rest.gstin) push('GSTIN: ' + rest.gstin);
  if (rest.fssai) push('FSSAI: ' + rest.fssai);
  push(divider(w));

  chunks.push(CMD.alignLeft, CMD.boldOn);
  push('TAX INVOICE');
  chunks.push(CMD.boldOff);
  push(`Invoice : ${order.invoiceNo || '-'}`);
  push(`Order   : ${order.id || '-'}`);
  if (order.kotNo) push(`KOT No  : ${order.kotNo}`);
  push(`Date    : ${order.date || ''} ${order.time || ''}`.trim());
  push(`Type    : ${String(order.type || 'DINE_IN').replace('_', '-')}${order.tableName ? ' / ' + order.tableName : ''}`);
  push(`Guest   : ${order.customerName || 'Walk-in Guest'}`);
  if (order.customerPhone) push(`Phone   : ${order.customerPhone}`);
  push(divider(w));

  push('Item');
  pair('Qty x Rate', 'Amount', w).forEach(push);
  push(divider(w));

  (order.items || []).forEach((item) => {
    const unit = Number(item.price || 0);
    const qty = Number(item.qty || 1);
    const addonSum = (item.addons || []).reduce((a, b) => a + Number(b.price || 0), 0);
    wrap(item.name, w).forEach(push);
    const extras = [];
    if (item.variant) extras.push(item.variant);
    (item.addons || []).forEach((a) => extras.push('+' + (a.name || a) + (Number(a.price) ? ' ' + money(a.price) : '')));
    if (extras.length) push('  ' + extras.join(', '));
    if (item.note) push('  Note: ' + item.note);
    pair(`  ${qty} x ${money(unit + addonSum)}`, money((unit + addonSum) * qty), w).forEach(push);
  });

  push(divider(w));
  pair('Subtotal', money(order.subtotal), w).forEach(push);
  if (Number(order.discount || 0) > 0) pair('Discount', '-' + money(order.discount), w).forEach(push);
  pair('Taxable Value', money(order.taxable ?? (Number(order.subtotal || 0) - Number(order.discount || 0))), w).forEach(push);
  pair(`CGST (${rest.cgstRate ?? 2.5}%)`, money(order.cgst), w).forEach(push);
  pair(`SGST (${rest.sgstRate ?? 2.5}%)`, money(order.sgst), w).forEach(push);
  push(divider(w, '='));

  chunks.push(CMD.boldOn, CMD.sizeDouble);
  const totalLines = pair('TOTAL', 'Rs.' + money(order.total), Math.floor(w / 2));
  totalLines.forEach(push);
  chunks.push(CMD.sizeNormal, CMD.boldOff);
  push(divider(w, '='));

  push(`Payment : ${order.paymentStatus || 'Pending'}${order.paymentMethod ? ' (' + order.paymentMethod + ')' : ''}`);
  if (order.cashReceived !== undefined && order.cashReceived !== null && order.cashReceived !== '') {
    pair('Cash Received', money(order.cashReceived), w).forEach(push);
    pair('Change Due', money(order.changeDue || 0), w).forEach(push);
  }
  if (order.splitPayment) {
    push('Split: ' + String(order.splitPayment));
  }
  if (rest.upiId) {
    push(`UPI: ${rest.upiId}`);
    push(`Amount: Rs.${money(order.total)}`);
  }

  push(divider(w));
  chunks.push(CMD.alignCenter);
  wrap(rest.receiptFooter || 'Thank you for dining with us!', w).forEach(push);
  push('Powered by AGENTX Restaurant OS');
  push('');

  chunks.push(CMD.alignLeft);
  if (String(order.paymentMethod || '').toLowerCase().includes('cash')) {
    chunks.push(CMD.drawerKick);
  }
  chunks.push(CMD.cut);
  return Buffer.concat(chunks);
}

function buildKot(payload) {
  const mm = paperWidthMm(payload);
  const w = cols(mm);
  const rest = payload.rest || {};
  const order = payload.order || {};
  const chunks = [];
  const push = (text = '') => chunks.push(Buffer.from(clean(text) + '\n', 'latin1'));

  chunks.push(CMD.init, CMD.alignCenter, CMD.boldOn, CMD.sizeDouble);
  push('KITCHEN ORDER TICKET');
  chunks.push(CMD.sizeNormal);
  push('KOT');
  chunks.push(CMD.boldOff);
  push(rest.name || '');
  push(divider(w, '='));

  chunks.push(CMD.alignLeft);
  chunks.push(CMD.boldOn);
  pair('Order: ' + (order.id || '-'), (order.tableName || String(order.type || '').replace('_', '-')), w).forEach(push);
  chunks.push(CMD.boldOff);
  push(`Type  : ${String(order.type || 'DINE_IN').replace('_', '-')}`);
  if (order.kotNo) push(`KOT No: ${order.kotNo}`);
  push(`Time  : ${order.time || ''} ${order.date || ''}`.trim());
  push(`Guest : ${order.customerName || 'Walk-in Guest'}`);
  push(divider(w, '='));

  (order.items || []).forEach((item) => {
    chunks.push(CMD.boldOn);
    push(`${item.qty} x ${item.name}`);
    chunks.push(CMD.boldOff);
    if (item.variant) push(`   [${item.variant}]`);
    (item.addons || []).forEach((a) => push(`   + ${a.name || a}`));
    if (item.note) {
      chunks.push(CMD.boldOn);
      wrap('   ** ' + item.note + ' **', w).forEach(push);
      chunks.push(CMD.boldOff);
    }
  });

  push(divider(w, '='));
  push(`Total items: ${(order.items || []).reduce((s, i) => s + Number(i.qty || 0), 0)}`);
  push('');
  chunks.push(CMD.cut);
  return Buffer.concat(chunks);
}

function buildEscPos(type, payload) {
  if (String(type).toUpperCase() === 'KOT') return buildKot(payload);
  return buildBill(payload);
}

module.exports = { buildEscPos, buildBill, buildKot, clean, paperWidthMm };
