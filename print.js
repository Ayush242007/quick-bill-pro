/**
 * Offline-first receipt & invoice printing module.
 * Uses native @media print with dynamic @page sizing so receipts
 * work 100% offline with zero CDN dependencies or fixed 150mm clipping.
 */

import { Capacitor } from '@capacitor/core';
import { Share } from '@capacitor/share';
import {
  buildWhatsAppText,
  escapeHtml,
  formatDateTime,
  formatINR,
  formatQty,
  formatRate,
  sanitizeFilename,
} from './utils.js';

let dynamicPageStyle = null;

function setPrintPageRule(format) {
  if (!dynamicPageStyle) {
    dynamicPageStyle = document.createElement('style');
    dynamicPageStyle.id = 'dynamicPrintPageRule';
    document.head.appendChild(dynamicPageStyle);
  }
  if (format === 'thermal-58') {
    dynamicPageStyle.textContent = '@page { size: 58mm auto; margin: 2mm; }';
  } else if (format === 'thermal-80') {
    dynamicPageStyle.textContent = '@page { size: 80mm auto; margin: 3mm; }';
  } else {
    dynamicPageStyle.textContent = '@page { size: A4 portrait; margin: 10mm; }';
  }
}

export function renderReceiptHtml(invoice, shop = {}, format = 'thermal-58') {
  const safeFormat = ['thermal-58', 'thermal-80', 'a4'].includes(format)
    ? format
    : 'thermal-58';
  const shopName = escapeHtml(shop.shopName || 'QuickBill Shop');
  const dt = formatDateTime(invoice.createdAt);
  const items = Array.isArray(invoice.items) ? invoice.items : [];

  const rowsHtml = items
    .map(
      (item, idx) => `
      <tr>
        <td>${idx + 1}</td>
        <td>${escapeHtml(item.name)}</td>
        <td class="rc-num">${formatRate(item.price)}</td>
        <td class="rc-num">${formatQty(item.qty)}</td>
        <td class="rc-num">${formatRate(item.total)}</td>
      </tr>`
    )
    .join('');

  const shopMetaParts = [
    shop.shopAddress ? escapeHtml(shop.shopAddress) : '',
    shop.shopPhone ? `Ph: ${escapeHtml(shop.shopPhone)}` : '',
    shop.shopGstin ? `GSTIN: ${escapeHtml(shop.shopGstin)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const extraTotals = [];
  if (invoice.discountAmount > 0) {
    const label =
      invoice.discountType === 'percent'
        ? `Discount (${invoice.discountValue}%)`
        : 'Discount';
    extraTotals.push(
      `<div class="rc-trow"><span>${escapeHtml(label)}</span><span>-${formatINR(invoice.discountAmount)}</span></div>`
    );
  }
  if (invoice.gstAmount > 0) {
    extraTotals.push(
      `<div class="rc-trow"><span>GST (${invoice.gstPercent}%)</span><span>${formatINR(invoice.gstAmount)}</span></div>`
    );
  }
  if (invoice.carriageCharge > 0) {
    extraTotals.push(
      `<div class="rc-trow"><span>Carriage / Bhada</span><span>${formatINR(invoice.carriageCharge)}</span></div>`
    );
  }

  const paymentNote =
    invoice.balanceDue > 0
      ? `<div class="rc-trow"><span>Paid</span><span>${formatINR(invoice.amountPaid)}</span></div>
         <div class="rc-trow" style="font-weight:700;"><span>Balance Due</span><span>${formatINR(invoice.balanceDue)}</span></div>`
      : `<div class="rc-trow"><span>Payment Status</span><span>PAID</span></div>`;

  if (safeFormat === 'a4') {
    return `
      <div class="receipt-a4">
        <div class="rc-header">
          <div>
            <h1 class="rc-shop">${shopName}</h1>
            ${shopMetaParts ? `<p class="rc-meta">${shopMetaParts}</p>` : ''}
          </div>
          <div style="text-align:right;">
            <div style="font-weight:800; font-size:15px;">INVOICE</div>
            <p class="rc-meta">${escapeHtml(invoice.invoiceNo || invoice.id)}</p>
            <p class="rc-meta">${escapeHtml(dt.date)} · ${escapeHtml(dt.time)}</p>
          </div>
        </div>
        <div class="rc-info">
          <div><strong>Bill To:</strong> ${escapeHtml(invoice.customer || 'Walk-in')}</div>
          <div><strong>Items:</strong> ${items.length}</div>
        </div>
        <table class="rc-table">
          <thead>
            <tr>
              <th style="width:36px;">SR</th>
              <th>Item Details</th>
              <th class="rc-num" style="width:90px;">Rate (₹)</th>
              <th class="rc-num" style="width:65px;">Qty</th>
              <th class="rc-num" style="width:105px;">Amount (₹)</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div class="rc-totals">
          <div class="rc-trow"><span>Subtotal</span><span>${formatINR(invoice.subtotal)}</span></div>
          ${extraTotals.join('')}
          <div class="rc-trow rc-grand"><span>Grand Total</span><span>${formatINR(invoice.total)}</span></div>
          ${paymentNote}
        </div>
        <div class="rc-footer">Thank you for your business!</div>
      </div>`;
  }

  return `
    <div class="receipt-${safeFormat}">
      <div class="rc-header">
        <p class="rc-shop">${shopName}</p>
        ${shopMetaParts ? `<p class="rc-meta">${shopMetaParts}</p>` : ''}
      </div>
      <div class="rc-info">
        <span><strong>${escapeHtml(invoice.invoiceNo || '')}</strong></span>
        <span>${escapeHtml(dt.date)} ${escapeHtml(dt.time)}</span>
      </div>
      <div class="rc-meta" style="margin-bottom:4px;"><strong>Customer:</strong> ${escapeHtml(invoice.customer || 'Walk-in')}</div>
      <table class="rc-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Item</th>
            <th class="rc-num">Rate</th>
            <th class="rc-num">Qty</th>
            <th class="rc-num">Amt</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <div class="rc-totals">
        <div class="rc-trow"><span>Subtotal</span><span>${formatINR(invoice.subtotal)}</span></div>
        ${extraTotals.join('')}
        <div class="rc-trow rc-grand"><span>Total</span><span>${formatINR(invoice.total)}</span></div>
        ${paymentNote}
      </div>
      <div class="rc-footer">Thank you! Visit again.</div>
    </div>`;
}

/** Print invoice cleanly using the browser's offline print dialog. */
export function printInvoice(invoice, shop = {}, format = 'thermal-58') {
  const printArea = document.getElementById('printArea');
  if (!printArea) return false;

  const previousTitle = document.title;
  const safeName = sanitizeFilename(`${invoice.invoiceNo || 'bill'}_${invoice.customer || 'walkin'}`);

  setPrintPageRule(format);
  printArea.innerHTML = renderReceiptHtml(invoice, shop, format);
  document.title = safeName;

  const restore = () => {
    document.title = previousTitle;
    window.removeEventListener('afterprint', restore);
  };
  window.addEventListener('afterprint', restore);

  // Give the browser a frame to apply the dynamic @page rule
  requestAnimationFrame(() => {
    window.print();
    setTimeout(restore, 1500);
  });
  return true;
}

/** Share or copy invoice summary for WhatsApp / SMS. */
export async function shareInvoiceText(invoice, shop = {}) {
  const text = buildWhatsAppText(invoice, {
    name: shop.shopName,
    phone: shop.shopPhone,
    address: shop.shopAddress,
    gstin: shop.shopGstin,
  });

  if (Capacitor.isNativePlatform()) {
    try {
      await Share.share({
        title: `Invoice ${invoice.invoiceNo || ''}`,
        text,
        dialogTitle: 'Share Invoice',
      });
      return { ok: true, method: 'share' };
    } catch {
      // User cancelled or share failed; fall through gracefully
      return { ok: false, cancelled: true };
    }
  }

  if (navigator.share) {
    try {
      await navigator.share({
        title: `Invoice ${invoice.invoiceNo || ''}`,
        text,
      });
      return { ok: true, method: 'share' };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { ok: false, cancelled: true };
      }
    }
  }

  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return { ok: true, method: 'clipboard' };
    } catch {
      // Fall through to legacy textarea copy
    }
  }

  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    return { ok: true, method: 'clipboard' };
  } catch {
    return { ok: false, error: 'Could not share or copy invoice text.' };
  }
}

/** Trigger a client-side file download with sanitized filename. */
export function downloadTextFile(filename, content, mimeType = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Download a self-contained printable HTML invoice file. */
export function downloadInvoiceHtml(invoice, shop = {}, format = 'a4') {
  const body = renderReceiptHtml(invoice, shop, format);
  const safeName = sanitizeFilename(`${invoice.invoiceNo || 'bill'}_${invoice.customer || 'walkin'}`);
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>${escapeHtml(invoice.invoiceNo || 'Invoice')}</title>
<style>
  body { margin: 0; padding: 20px; background: #f3f4f6; font-family: -apple-system, "Segoe UI", Roboto, "Noto Sans", Arial, sans-serif; color: #000; }
  .receipt-thermal-58 { width: 58mm; margin: 0 auto; background: #fff; padding: 4mm; font-size: 10px; line-height: 1.35; }
  .receipt-thermal-80 { width: 80mm; margin: 0 auto; background: #fff; padding: 5mm; font-size: 11.5px; line-height: 1.4; }
  .receipt-a4 { max-width: 190mm; margin: 0 auto; background: #fff; padding: 14mm; font-size: 13px; line-height: 1.45; }
  .rc-header { text-align: center; padding-bottom: 6px; margin-bottom: 8px; border-bottom: 1px dashed #000; }
  .receipt-a4 .rc-header { display: flex; justify-content: space-between; text-align: left; border-bottom: 2px solid #000; padding-bottom: 10px; margin-bottom: 14px; }
  .rc-shop { font-size: 18px; font-weight: 800; margin: 0; }
  .receipt-a4 .rc-shop { font-size: 24px; }
  .rc-meta { margin: 2px 0 0; font-size: 0.9em; color: #333; }
  .rc-info { display: flex; justify-content: space-between; margin-bottom: 8px; }
  .rc-table { width: 100%; border-collapse: collapse; margin: 6px 0; }
  .rc-table th { border-bottom: 1px solid #000; padding: 5px 3px; text-align: left; }
  .rc-table td { padding: 5px 3px; border-bottom: 1px dashed #bbb; }
  .rc-num { text-align: right; }
  .rc-totals { margin-top: 8px; padding-top: 6px; border-top: 1px solid #000; }
  .receipt-a4 .rc-totals { width: 250px; margin-left: auto; border-top: 2px solid #000; }
  .rc-trow { display: flex; justify-content: space-between; padding: 2px 0; }
  .rc-grand { font-weight: 800; font-size: 1.2em; padding-top: 4px; margin-top: 3px; border-top: 1px dashed #000; }
  .rc-footer { margin-top: 12px; text-align: center; font-size: 0.9em; color: #333; }
  @media print { body { background: #fff; padding: 0; } }
</style>
</head>
<body>${body}</body>
</html>`;
  downloadTextFile(`${safeName}.html`, html, 'text/html;charset=utf-8');
}
