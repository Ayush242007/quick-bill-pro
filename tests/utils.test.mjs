import test from 'node:test';
import assert from 'node:assert/strict';

import {
  appendNumericChar,
  buildWhatsAppText,
  calculateBillTotals,
  calculateLineTotal,
  escapeHtml,
  formatINR,
  formatInvoiceNumber,
  sanitizeFilename,
} from '../utils.js';

import { buildInvoicesCSV, parseBackupPayload } from '../storage.js';

test('calculateLineTotal avoids floating-point errors', () => {
  assert.equal(calculateLineTotal(0.1, 3), 0.3);
  assert.equal(calculateLineTotal(19.99, 3), 59.97);
  assert.equal(calculateLineTotal(125.5, 2.5), 313.75);
  assert.equal(calculateLineTotal(0.001, 1), 0); // caught by handleEnter
  assert.equal(calculateLineTotal(-10, 2), 0);
});

test('calculateBillTotals clamps negative carriage and caps discount', () => {
  const items = [
    { name: 'Rice', price: 60, qty: 2, total: 120 },
    { name: 'Oil', price: 150, qty: 1, total: 150 },
  ];

  // Negative carriage charge MUST clamp to 0 (not subtract from total)
  const negCarriage = calculateBillTotals(items, { carriageCharge: -500 });
  assert.equal(negCarriage.carriageCharge, 0);
  assert.equal(negCarriage.total, 270);

  // Discount larger than subtotal MUST clamp to subtotal
  const overDiscount = calculateBillTotals(items, { discountType: 'flat', discountValue: 999 });
  assert.equal(overDiscount.discountAmount, 270);
  assert.equal(overDiscount.total, 0);

  // Percentage discount + GST + carriage
  const full = calculateBillTotals(items, {
    discountType: 'percent',
    discountValue: 10,
    gstPercent: 5,
    carriageCharge: 50,
    paymentStatus: 'partial',
    amountPaid: 100,
  });
  assert.equal(full.subtotal, 270);
  assert.equal(full.discountAmount, 27);
  assert.equal(full.taxableAmount, 243);
  assert.equal(full.gstAmount, 12.15);
  assert.equal(full.carriageCharge, 50);
  assert.equal(full.total, 305.15);
  assert.equal(full.paymentStatus, 'partial');
  assert.equal(full.amountPaid, 100);
  assert.equal(full.balanceDue, 205.15);

  // Paying full amount auto-resolves status to paid
  const fullPaid = calculateBillTotals(items, {
    paymentStatus: 'partial',
    amountPaid: 500,
  });
  assert.equal(fullPaid.paymentStatus, 'paid');
  assert.equal(fullPaid.amountPaid, 270);
  assert.equal(fullPaid.balanceDue, 0);
});

test('appendNumericChar enforces decimals, leading zero, and max length', () => {
  assert.equal(appendNumericChar('', '.', 2), '0.');
  assert.equal(appendNumericChar('12.3', '.', 2), '12.3');
  assert.equal(appendNumericChar('12.34', '5', 2), '12.34');
  assert.equal(appendNumericChar('0', '5', 2), '5');
  assert.equal(appendNumericChar('1234567890', '1', 2, 10), '1234567890');
  assert.equal(appendNumericChar('1.23', '4', 3), '1.234');
});

test('escapeHtml and sanitizeFilename protect output', () => {
  assert.equal(escapeHtml('<script>"x"</script>'), '&lt;script&gt;&quot;x&quot;&lt;/script&gt;');
  assert.equal(sanitizeFilename('Ramesh / Son*s: 2026?'), 'Ramesh_Son_s_2026');
  assert.equal(sanitizeFilename('///'), 'invoice');
});

test('formatting helpers return consistent output', () => {
  assert.equal(formatInvoiceNumber(7), 'INV-0007');
  assert.match(formatINR(125000.5), /1,25,000\.50/);
});

test('buildWhatsAppText includes shop, GST, carriage, and balance due', () => {
  const txt = buildWhatsAppText(
    {
      invoiceNo: 'INV-0001',
      customer: 'Amit',
      createdAt: '2026-12-26T06:00:00.000Z',
      items: [{ name: 'Sugar', price: 45, qty: 2, total: 90 }],
      subtotal: 90,
      discountAmount: 0,
      gstPercent: 5,
      gstAmount: 4.5,
      carriageCharge: 10,
      total: 104.5,
      amountPaid: 50,
      balanceDue: 54.5,
    },
    { name: 'Gupta Kirana', phone: '+91 98765 00000' }
  );
  assert.match(txt, /Gupta Kirana/);
  assert.match(txt, /INV-0001/);
  assert.match(txt, /GST \(5%\)/);
  assert.match(txt, /Balance Due/);
});

test('CSV and backup parsing handle quoting and validation', () => {
  const csv = buildInvoicesCSV([
    {
      invoiceNo: 'INV-0001',
      createdAt: '2026-12-26T06:00:00.000Z',
      customer: 'Sharma, "Bros"',
      isWalkIn: false,
      items: [{}],
      subtotal: 100,
      discountAmount: 0,
      gstPercent: 0,
      gstAmount: 0,
      carriageCharge: 0,
      total: 100,
      paymentStatus: 'paid',
      amountPaid: 100,
      balanceDue: 0,
    },
  ]);
  assert.match(csv, /"Sharma, ""Bros"""/);

  const bad = parseBackupPayload('{not json');
  assert.equal(bad.ok, false);

  const ok = parseBackupPayload(
    JSON.stringify({ state: { invoices: [{ id: '1', items: [] }], customers: ['Amit', 'Amit'] } })
  );
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.state.customers, ['Amit']);
});
