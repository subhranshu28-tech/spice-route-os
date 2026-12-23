'use strict';

const net = require('node:net');
const { buildEscPos } = require('./escpos');

function getPrintSettings(rest = {}) {
  const ps = rest.printSettings || {};
  return {
    connection: process.env.PRINTER_HOST ? 'network' : (ps.connection || 'browser'),
    host: process.env.PRINTER_HOST || ps.host || '',
    port: Number(process.env.PRINTER_PORT || ps.port || 9100),
    printerName: ps.printerName || process.env.PRINTER_NAME || 'POS Printer',
    paperWidth: ps.paperWidth || rest.printerWidth || '80mm',
    autoPrintBill: ps.autoPrintBill !== undefined ? !!ps.autoPrintBill : true,
    autoPrintKot: ps.autoPrintKot !== undefined ? !!ps.autoPrintKot : true,
    copies: Math.max(1, Math.min(3, Number(ps.copies || 1)))
  };
}

function isNetworkConfigured(settings) {
  return settings.connection === 'network' && !!settings.host;
}

function sendTcp(buffer, host, port, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const socket = net.createConnection({ host, port: Number(port) || 9100 });
    const done = (err) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err); else resolve();
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => {
      socket.write(buffer, (err) => {
        if (err) return done(err);
        socket.end(() => done());
      });
    });
    socket.once('timeout', () => done(new Error(`Printer connection timed out (${host}:${port})`)));
    socket.once('error', (err) => done(err));
  });
}

/**
 * Dispatch a print job. If a network ESC/POS printer is configured, sends raw
 * bytes over TCP (port 9100 by default). Otherwise returns dispatch 'browser'
 * so the client can render the 80mm/58mm HTML receipt via the print dialog.
 */
async function dispatchJob({ type, payload, rest }) {
  const settings = getPrintSettings(rest);
  const paperWidth = payload?.paperWidth || payload?.rest?.printerWidth || settings.paperWidth || '80mm';
  const enriched = { ...payload, paperWidth, rest: { ...(payload?.rest || rest || {}), ...(rest || {}) } };

  if (!isNetworkConfigured(settings)) {
    return {
      status: 'queued',
      dispatch: 'browser',
      printerName: settings.printerName || 'Browser / System Printer',
      error: null,
      attempts: 0
    };
  }

  const buffer = buildEscPos(type, enriched);
  const copies = settings.copies || 1;
  try {
    for (let i = 0; i < copies; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await sendTcp(buffer, settings.host, settings.port);
    }
    return {
      status: 'printed',
      dispatch: 'network',
      printerName: settings.printerName || `${settings.host}:${settings.port}`,
      error: null,
      attempts: copies,
      printedAt: new Date().toISOString()
    };
  } catch (err) {
    return {
      status: 'failed',
      dispatch: 'network',
      printerName: settings.printerName || `${settings.host}:${settings.port}`,
      error: err.message,
      attempts: copies
    };
  }
}

module.exports = { getPrintSettings, isNetworkConfigured, sendTcp, dispatchJob };
