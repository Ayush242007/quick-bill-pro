/**
 * Pure utility functions for QuickBill Pro.
 * Uses integer-scaled arithmetic to prevent floating-point drift on currency math.
 */

export const MAX_PRICE_DECIMALS = 2;
export const MAX_QTY_DECIMALS = 3;
export const MAX_INPUT_LENGTH = 10;
export const MAX_CARRIAGE_CHARGE = 1000000;

const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const qtyFormatter = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 3,
});

/** Round a number safely to N decimal places. */
export function roundTo(value, decimals = 2) {
  const factor = Math.pow(10, decimals);
  return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
}

/** Format money consistently in Indian Rupee style (e.g., ₹1,250.50). */
export function formatINR(value) {
  const safe = Number.isFinite(Number(value)) ? Number(value) : 0;
  return inrFormatter.format(roundTo(safe, 2));
}

/** Format a quantity cleanly without unnecessary trailing zeroes. */
export function formatQty(value) {
  const safe = Number.isFinite(Number(value)) ? Number(value) : 0;
  return qtyFormatter.format(roundTo(safe, 3));
}

/** Format a unit price (always 2 decimals, no symbol for compact table columns). */
export function formatRate(value) {
  const safe = Number.isFinite(Number(value)) ? Number(value) : 0;
  return roundTo(safe, 2).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/**
 * Calculate line total accurately without floating-point errors.
 * Scales price to paise (100) and qty to milli-units (1000).
 */
export function calculateLineTotal(price, qty) {
  const p = Number(price);
  const q = Number(qty);
  if (!Number.isFinite(p) || !Number.isFinite(q) || p <= 0 || q <= 0) {
    return 0;
  }
  const paise = Math.round(p * 100);
  const milliQty = Math.round(q * 1000);
  return Math.round((paise * milliQty) / 1000) / 100;
}

/**
 * Compute full bill totals with strict validation against negative values
 * and over-discounting.
 */
export function calculateBillTotals(items, options = {}) {
  const list = Array.isArray(items) ? items : [];
  const subtotalPaise = list.reduce((sum, item) => {
    const line = Number.isFinite(Number(item.total))
      ? Number(item.total)
      : calculateLineTotal(item.price, item.qty);
    return sum + Math.round(Math.max(0, line) * 100);
  }, 0);

  const subtotal = subtotalPaise / 100;

  // Discount: flat ₹ or % of subtotal, clamped to [0, subtotal]
  const discountType = options.discountType === 'percent' ? 'percent' : 'flat';
  const rawDiscountVal = Number(options.discountValue);
  const safeDiscountVal = Number.isFinite(rawDiscountVal) && rawDiscountVal > 0 ? rawDiscountVal : 0;

  let discountPaise = 0;
  if (discountType === 'percent') {
    const pct = Math.min(100, safeDiscountVal);
    discountPaise = Math.round((subtotalPaise * pct) / 100);
  } else {
    discountPaise = Math.min(subtotalPaise, Math.round(safeDiscountVal * 100));
  }

  const taxablePaise = Math.max(0, subtotalPaise - discountPaise);

  // GST: optional, clamped to [0, 100]
  const rawGst = Number(options.gstPercent);
  const gstPercent = Number.isFinite(rawGst) && rawGst > 0 ? Math.min(100, roundTo(rawGst, 2)) : 0;
  const gstPaise = Math.round((taxablePaise * gstPercent) / 100);

  // Carriage / Bhada: clamped to [0, MAX_CARRIAGE_CHARGE]
  const rawCarriage = Number(options.carriageCharge);
  const carriagePaise =
    Number.isFinite(rawCarriage) && rawCarriage > 0
      ? Math.round(Math.min(MAX_CARRIAGE_CHARGE, rawCarriage) * 100)
      : 0;

  const totalPaise = taxablePaise + gstPaise + carriagePaise;

  // Payment tracking
  const paymentStatus = ['paid', 'partial', 'unpaid'].includes(options.paymentStatus)
    ? options.paymentStatus
    : 'paid';

  let amountPaidPaise = totalPaise;
  if (paymentStatus === 'unpaid') {
    amountPaidPaise = 0;
  } else if (paymentStatus === 'partial') {
    const rawPaid = Number(options.amountPaid);
    const safePaid = Number.isFinite(rawPaid) && rawPaid > 0 ? rawPaid : 0;
    amountPaidPaise = Math.min(totalPaise, Math.round(safePaid * 100));
  }

  const balanceDuePaise = Math.max(0, totalPaise - amountPaidPaise);

  return {
    subtotal: subtotalPaise / 100,
    discountType,
    discountValue: safeDiscountVal,
    discountAmount: discountPaise / 100,
    taxableAmount: taxablePaise / 100,
    gstPercent,
    gstAmount: gstPaise / 100,
    carriageCharge: carriagePaise / 100,
    total: totalPaise / 100,
    paymentStatus: balanceDuePaise === 0 ? 'paid' : amountPaidPaise === 0 ? 'unpaid' : 'partial',
    amountPaid: amountPaidPaise / 100,
    balanceDue: balanceDuePaise / 100,
  };
}

/**
 * Append a digit or decimal point to a numeric input string with validation.
 */
export function appendNumericChar(current, char, maxDecimals = 2, maxLength = MAX_INPUT_LENGTH) {
  const str = String(current ?? '');
  if (char === '.') {
    if (str.includes('.')) return str;
    if (str === '') return '0.';
    return str.length + 1 <= maxLength ? str + '.' : str;
  }
  if (!/^[0-9]$/.test(char)) return str;

  // Enforce max decimal places
  const dotIdx = str.indexOf('.');
  if (dotIdx !== -1) {
    const decimalPart = str.slice(dotIdx + 1);
    if (decimalPart.length >= maxDecimals) return str;
  }

  if (str.length >= maxLength) return str;
  // Avoid redundant leading zeroes like "00" or "05"
  if (str === '0') return char;
  return str + char;
}

/** Escape HTML special characters to prevent XSS. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Sanitize a string for safe file downloads across OSes. */
export function sanitizeFilename(name) {
  const cleaned = String(name ?? '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '');
  return (cleaned || 'invoice').slice(0, 60);
}

/** Generate a collision-free short unique ID. */
export function generateId(prefix = 'id') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** Format an ISO timestamp for Indian display. */
export function formatDateTime(isoString) {
  const date = isoString ? new Date(isoString) : new Date();
  if (Number.isNaN(date.getTime())) {
    return { date: '', time: '' };
  }
  return {
    date: date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }),
    time: date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }),
  };
}

/** Format invoice number nicely (e.g., INV-0001). */
export function formatInvoiceNumber(seq) {
  return `INV-${String(Math.max(1, Number(seq) || 1)).padStart(4, '0')}`;
}

/** Build a clean, shareable plain-text receipt (great for WhatsApp / SMS). */
export function buildWhatsAppText(invoice, shop = {}) {
  const shopName = (shop.name || 'QuickBill').trim();
  const lines = [];
  lines.push(`*${shopName}*`);
  if (shop.phone) lines.push(`Ph: ${shop.phone}`);
  if (shop.address) lines.push(shop.address);
  if (shop.gstin) lines.push(`GSTIN: ${shop.gstin}`);
  lines.push('------------------------');
  lines.push(`Invoice: ${invoice.invoiceNo || invoice.id}`);
  lines.push(`Customer: ${invoice.customer || 'Walk-in'}`);
  const dt = formatDateTime(invoice.createdAt);
  if (dt.date) lines.push(`Date: ${dt.date}, ${dt.time}`);
  lines.push('------------------------');

  (invoice.items || []).forEach((item, idx) => {
    lines.push(
      `${idx + 1}. ${item.name} (${formatQty(item.qty)} × ${formatRate(item.price)}) = ${formatINR(item.total)}`
    );
  });

  lines.push('------------------------');
  lines.push(`Subtotal: ${formatINR(invoice.subtotal)}`);
  if (invoice.discountAmount > 0) {
    lines.push(`Discount: -${formatINR(invoice.discountAmount)}`);
  }
  if (invoice.gstAmount > 0) {
    lines.push(`GST (${invoice.gstPercent}%): ${formatINR(invoice.gstAmount)}`);
  }
  if (invoice.carriageCharge > 0) {
    lines.push(`Carriage / Bhada: ${formatINR(invoice.carriageCharge)}`);
  }
  lines.push(`*Grand Total: ${formatINR(invoice.total)}*`);

  if (invoice.balanceDue > 0) {
    lines.push(`Paid: ${formatINR(invoice.amountPaid)}`);
    lines.push(`*Balance Due: ${formatINR(invoice.balanceDue)}*`);
  } else {
    lines.push('Status: PAID');
  }
  lines.push('');
  lines.push('Thank you for your business!');
  return lines.join('\n');
}

/** Check if an ISO date falls on today (local timezone). */
export function isSameLocalDay(isoA, refDate = new Date()) {
  const a = new Date(isoA);
  if (Number.isNaN(a.getTime())) return false;
  return (
    a.getFullYear() === refDate.getFullYear() &&
    a.getMonth() === refDate.getMonth() &&
    a.getDate() === refDate.getDate()
  );
}

/** Check if an ISO date falls in the same local month & year. */
export function isSameLocalMonth(isoA, refDate = new Date()) {
  const a = new Date(isoA);
  if (Number.isNaN(a.getTime())) return false;
  return (
    a.getFullYear() === refDate.getFullYear() &&
    a.getMonth() === refDate.getMonth()
  );
}
