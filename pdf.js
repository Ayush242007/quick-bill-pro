/**
 * Offline-first vector PDF generation & real PDF file sharing.
 * Uses jsPDF + jspdf-autotable (zero CDN, instant <15ms generation).
 * Uses "Rs." prefix with built-in Helvetica so ₹ glyphs never render broken
 * and PDFs stay tiny (~6-15 KB) across WhatsApp, iOS QuickLook, and Android.
 */

import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

import {
  formatDateTime,
  formatQty,
  sanitizeFilename,
} from './utils.js';

/** Format currency safely for built-in PDF fonts ("Rs. 1,250.50"). */
function pdfMoney(value) {
  const n = Math.round((Number(value) || 0) * 100) / 100;
  return `Rs. ${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function pdfNum(value) {
  const n = Math.round((Number(value) || 0) * 100) / 100;
  return n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Convert a Blob to base64 string (without data URL prefix). */
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to encode PDF'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Generate a crisp vector invoice PDF for thermal-58, thermal-80, or a4.
 * Thermal formats compute dynamic page height so there is zero blank waste or clipping.
 */
export function createInvoicePdfBlob(invoice, shop = {}, format = 'a4') {
  const safeFormat = ['thermal-58', 'thermal-80', 'a4'].includes(format) ? format : 'a4';
  const shopName = (shop.shopName || 'QuickBill Shop').trim();
  const dt = formatDateTime(invoice.createdAt);
  const items = Array.isArray(invoice.items) ? invoice.items : [];
  const invoiceNo = invoice.invoiceNo || invoice.id || 'INV';
  const customer = invoice.customer || 'Walk-in';
  const filename = `${sanitizeFilename(`${invoiceNo}_${customer}_${safeFormat}`)}.pdf`;

  const metaParts = [
    shop.shopAddress ? shop.shopAddress.trim() : '',
    shop.shopPhone ? `Ph: ${shop.shopPhone.trim()}` : '',
    shop.shopGstin ? `GSTIN: ${shop.shopGstin.trim()}` : '',
  ].filter(Boolean);

  if (safeFormat === 'a4') {
    const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
    const pageW = doc.internal.pageSize.getWidth();
    const margin = 14;

    // Header
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(20);
    doc.setTextColor(15, 23, 42);
    doc.text(shopName, margin, 20);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(71, 85, 105);
    let leftY = 26;
    metaParts.forEach((line) => {
      doc.text(line, margin, leftY, { maxWidth: 115 });
      leftY += 4.5;
    });

    // Right invoice badge
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.setTextColor(5, 150, 105);
    doc.text('INVOICE', pageW - margin, 20, { align: 'right' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(30, 41, 59);
    doc.text(invoiceNo, pageW - margin, 26, { align: 'right' });
    doc.text(`${dt.date}  ${dt.time}`, pageW - margin, 31, { align: 'right' });

    const dividerY = Math.max(leftY + 2, 36);
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.6);
    doc.line(margin, dividerY, pageW - margin, dividerY);

    // Bill To
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(100, 116, 139);
    doc.text('BILL TO', margin, dividerY + 8);
    doc.setFontSize(12);
    doc.setTextColor(15, 23, 42);
    doc.text(customer, margin, dividerY + 14);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(71, 85, 105);
    doc.text(`Items: ${items.length}`, pageW - margin, dividerY + 14, { align: 'right' });

    // Items Table
    const rows = items.map((it, idx) => [
      String(idx + 1),
      String(it.name || '='),
      pdfNum(it.price),
      formatQty(it.qty),
      pdfNum(it.total),
    ]);

    autoTable(doc, {
      startY: dividerY + 19,
      margin: { left: margin, right: margin },
      head: [['#', 'Item Details', 'Rate (Rs.)', 'Qty', 'Amount (Rs.)']],
      body: rows,
      theme: 'grid',
      styles: {
        font: 'helvetica',
        fontSize: 9.5,
        cellPadding: 3,
        textColor: [15, 23, 42],
        lineColor: [203, 213, 225],
        lineWidth: 0.2,
      },
      headStyles: {
        fillColor: [15, 23, 42],
        textColor: [255, 255, 255],
        fontStyle: 'bold',
      },
      columnStyles: {
        0: { halign: 'center', cellWidth: 12 },
        1: { halign: 'left' },
        2: { halign: 'right', cellWidth: 30 },
        3: { halign: 'right', cellWidth: 20 },
        4: { halign: 'right', cellWidth: 34, fontStyle: 'bold' },
      },
    });

    let y = (doc.lastAutoTable ? doc.lastAutoTable.finalY : dividerY + 40) + 8;
    const pageH = doc.internal.pageSize.getHeight();
    if (y > pageH - 58) {
      doc.addPage();
      y = 20;
    }

    // Totals block
    const boxX = pageW - margin - 78;
    const valX = pageW - margin;
    const addTotalRow = (label, val, bold = false, color = [30, 41, 59]) => {
      doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.setFontSize(bold ? 11.5 : 10);
      doc.setTextColor(...color);
      doc.text(label, boxX, y);
      doc.text(val, valX, y, { align: 'right' });
      y += bold ? 7 : 5.5;
    };

    addTotalRow('Subtotal', pdfMoney(invoice.subtotal));
    if (invoice.discountAmount > 0) {
      const dLabel = invoice.discountType === 'percent' ? `Discount (${invoice.discountValue}%)` : 'Discount';
      addTotalRow(dLabel, `-${pdfMoney(invoice.discountAmount)}`);
    }
    if (invoice.gstAmount > 0) {
      addTotalRow(`GST (${invoice.gstPercent}%)`, pdfMoney(invoice.gstAmount));
    }
    if (invoice.carriageCharge > 0) {
      addTotalRow('Carriage / Bhada', pdfMoney(invoice.carriageCharge));
    }

    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.5);
    doc.line(boxX, y - 2, valX, y - 2);
    y += 3;
    addTotalRow('Grand Total', pdfMoney(invoice.total), true, [5, 150, 105]);

    if (invoice.balanceDue > 0) {
      addTotalRow('Amount Paid', pdfMoney(invoice.amountPaid));
      addTotalRow('Balance Due', pdfMoney(invoice.balanceDue), true, [180, 83, 9]);
    } else {
      addTotalRow('Status', 'PAID', true, [5, 150, 105]);
    }

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text('Thank you for your business!', pageW / 2, Math.min(pageH - 12, y + 16), { align: 'center' });

    return { blob: doc.output('blob'), filename, doc };
  }

  // Thermal 58mm or 80mm with exact dynamic height
  const widthMm = safeFormat === 'thermal-80' ? 80 : 58;
  const pad = safeFormat === 'thermal-80' ? 4 : 3;
  const usableW = widthMm - pad * 2;
  const extraRows =
    (invoice.discountAmount > 0 ? 1 : 0) +
    (invoice.gstAmount > 0 ? 1 : 0) +
    (invoice.carriageCharge > 0 ? 1 : 0) +
    (invoice.balanceDue > 0 ? 2 : 1);

  const estimatedItemHeight = items.reduce((sum, it) => {
    const nm = String(it.name || '=');
    const lines = Math.max(1, Math.ceil(nm.length / (safeFormat === 'thermal-80' ? 22 : 14)));
    return sum + lines * 4.5 + 1.5;
  }, 0);

  const heightMm = Math.max(
    80,
    38 + metaParts.length * 4 + estimatedItemHeight + extraRows * 5 + 26
  );

  const doc = new jsPDF({ unit: 'mm', format: [widthMm, heightMm], orientation: 'portrait' });
  let y = 7;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(safeFormat === 'thermal-80' ? 13 : 11);
  doc.setTextColor(0, 0, 0);
  const shopLines = doc.splitTextToSize(shopName, usableW);
  doc.text(shopLines, widthMm / 2, y, { align: 'center' });
  y += shopLines.length * (safeFormat === 'thermal-80' ? 4.8 : 4.2);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(safeFormat === 'thermal-80' ? 7.5 : 6.8);
  metaParts.forEach((line) => {
    const wrapped = doc.splitTextToSize(line, usableW);
    doc.text(wrapped, widthMm / 2, y, { align: 'center' });
    y += wrapped.length * 3.4;
  });

  doc.setLineDashPattern([1, 1], 0);
  doc.setDrawColor(0, 0, 0);
  doc.line(pad, y, widthMm - pad, y);
  y += 4;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(safeFormat === 'thermal-80' ? 8 : 7);
  doc.text(invoiceNo, pad, y);
  doc.setFont('helvetica', 'normal');
  doc.text(`${dt.date} ${dt.time}`, widthMm - pad, y, { align: 'right' });
  y += 4;

  doc.setFont('helvetica', 'bold');
  const custLines = doc.splitTextToSize(`Customer: ${customer}`, usableW);
  doc.text(custLines, pad, y);
  y += custLines.length * 3.8 + 0.5;

  doc.setLineDashPattern([], 0);
  autoTable(doc, {
    startY: y,
    margin: { left: pad, right: pad },
    head: [['Item', 'Rate', 'Qty', 'Amt']],
    body: items.map((it) => [
      String(it.name || '='),
      pdfNum(it.price),
      formatQty(it.qty),
      pdfNum(it.total),
    ]),
    theme: 'plain',
    styles: {
      font: 'helvetica',
      fontSize: safeFormat === 'thermal-80' ? 7.5 : 6.5,
      cellPadding: 1.1,
      textColor: [0, 0, 0],
    },
    headStyles: {
      fontStyle: 'bold',
      lineColor: [0, 0, 0],
      lineWidth: { bottom: 0.3 },
    },
    columnStyles: {
      0: { halign: 'left' },
      1: { halign: 'right', cellWidth: safeFormat === 'thermal-80' ? 16 : 12 },
      2: { halign: 'right', cellWidth: safeFormat === 'thermal-80' ? 10 : 8 },
      3: { halign: 'right', cellWidth: safeFormat === 'thermal-80' ? 18 : 13, fontStyle: 'bold' },
    },
  });

  y = (doc.lastAutoTable ? doc.lastAutoTable.finalY : y + 12) + 3;
  doc.line(pad, y, widthMm - pad, y);
  y += 4;

  const tRow = (label, val, bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(bold ? (safeFormat === 'thermal-80' ? 9.5 : 8.5) : (safeFormat === 'thermal-80' ? 8 : 7));
    doc.text(label, pad, y);
    doc.text(val, widthMm - pad, y, { align: 'right' });
    y += bold ? 5 : 4;
  };

  tRow('Subtotal', pdfMoney(invoice.subtotal));
  if (invoice.discountAmount > 0) {
    tRow(invoice.discountType === 'percent' ? `Disc (${invoice.discountValue}%)` : 'Discount', `-${pdfMoney(invoice.discountAmount)}`);
  }
  if (invoice.gstAmount > 0) {
    tRow(`GST (${invoice.gstPercent}%)`, pdfMoney(invoice.gstAmount));
  }
  if (invoice.carriageCharge > 0) {
    tRow('Bhada', pdfMoney(invoice.carriageCharge));
  }
  tRow('TOTAL', pdfMoney(invoice.total), true);
  if (invoice.balanceDue > 0) {
    tRow('Paid', pdfMoney(invoice.amountPaid));
    tRow('Balance Due', pdfMoney(invoice.balanceDue), true);
  } else {
    tRow('Status', 'PAID', true);
  }

  y += 3;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(safeFormat === 'thermal-80' ? 7.5 : 6.5);
  doc.text('Thank you! Visit again.', widthMm / 2, y, { align: 'center' });

  return { blob: doc.output('blob'), filename, doc };
}

/** Generate a crisp A4 Customer Ledger Statement PDF (with Udhaar balance & payment log). */
export function createLedgerStatementPdfBlob(customerLabel, invoices, payments, shop = {}) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 14;
  const shopName = (shop.shopName || 'QuickBill Shop').trim();
  const totalBilled = invoices.reduce((s, x) => s + (Number(x.total) || 0), 0);
  const totalDue = invoices.reduce((s, x) => s + (Number(x.balanceDue) || 0), 0);
  const todayStr = formatDateTime(new Date().toISOString()).date;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text(shopName, margin, 20);
  doc.setFontSize(12);
  doc.setTextColor(5, 150, 105);
  doc.text('ACCOUNT STATEMENT', pageW - margin, 20, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Customer: ${customerLabel}`, margin, 27);
  doc.text(`Date: ${todayStr}`, pageW - margin, 27, { align: 'right' });

  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.5);
  doc.line(margin, 32, pageW - margin, 32);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text(`Total Billed: ${pdfMoney(totalBilled)}`, margin, 40);
  doc.setTextColor(5, 150, 105);
  doc.text(`Collected: ${pdfMoney(totalBilled - totalDue)}`, margin + 65, 40);
  doc.setTextColor(180, 83, 9);
  doc.text(`Balance Due: ${pdfMoney(totalDue)}`, pageW - margin, 40, { align: 'right' });

  autoTable(doc, {
    startY: 46,
    margin: { left: margin, right: margin },
    head: [['Invoice #', 'Date', 'Total (Rs.)', 'Paid (Rs.)', 'Due (Rs.)', 'Status']],
    body: invoices.map((inv) => [
      inv.invoiceNo || '',
      formatDateTime(inv.createdAt).date,
      pdfNum(inv.total),
      pdfNum(inv.amountPaid ?? inv.total),
      pdfNum(inv.balanceDue || 0),
      String(inv.paymentStatus || 'paid').toUpperCase(),
    ]),
    theme: 'grid',
    styles: { fontSize: 9, cellPadding: 2.8, textColor: [15, 23, 42] },
    headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255] },
    columnStyles: { 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'center' } },
  });

  if (payments && payments.length > 0) {
    const py = (doc.lastAutoTable ? doc.lastAutoTable.finalY : 70) + 10;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text('Payment History', margin, py);

    autoTable(doc, {
      startY: py + 4,
      margin: { left: margin, right: margin },
      head: [['Date', 'Invoice #', 'Method', 'Note', 'Amount (Rs.)']],
      body: payments.map((p) => [
        formatDateTime(p.createdAt).date,
        p.invoiceNo || '',
        String(p.method || 'cash').toUpperCase(),
        p.note || '',
        pdfNum(p.amount),
      ]),
      theme: 'grid',
      styles: { fontSize: 8.5, cellPadding: 2.5 },
      headStyles: { fillColor: [5, 150, 105], textColor: [255, 255, 255] },
      columnStyles: { 4: { halign: 'right', fontStyle: 'bold' } },
    });
  }

  const filename = `${sanitizeFilename(`${customerLabel}_statement_${todayStr}`)}.pdf`;
  return { blob: doc.output('blob'), filename, doc };
}

/** Direct client-side PDF download (works offline across browsers). */
export function downloadPdf(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Share an ACTUAL PDF file (never plain text fallback).
 * - Native Android APK: writes PDF to Cache dir & opens native Share sheet with file URI.
 * - iOS Safari / supporting browsers: Web Share API with File object.
 * - Desktop / non-file-share browsers: downloads the .pdf file directly.
 */
export async function sharePdfFile(blob, filename, title = 'Invoice PDF') {
  // 1. Native Android Capacitor app
  if (Capacitor.isNativePlatform()) {
    try {
      const base64Data = await blobToBase64(blob);
      const written = await Filesystem.writeFile({
        path: filename,
        data: base64Data,
        directory: Directory.Cache,
        recursive: true,
      });
      await Share.share({
        title,
        files: [written.uri],
        dialogTitle: 'Share PDF Invoice',
      });
      return { ok: true, method: 'native-share' };
    } catch (err) {
      const msg = String((err && err.message) || '').toLowerCase();
      if (msg.includes('cancel') || msg.includes('dismiss')) {
        return { ok: false, cancelled: true };
      }
      return { ok: false, error: 'Could not open PDF share sheet on device.' };
    }
  }

  // 2. Web Share API with actual PDF File (works on iOS Safari 15+ & mobile Chrome!)
  if (typeof File !== 'undefined' && navigator.share) {
    try {
      const pdfFile = new File([blob], filename, { type: 'application/pdf' });
      const canShareFiles =
        typeof navigator.canShare === 'function' ? navigator.canShare({ files: [pdfFile] }) : false;

      if (canShareFiles) {
        await navigator.share({
          files: [pdfFile],
        });
        return { ok: true, method: 'web-share' };
      }
    } catch (err) {
      const name = (err && err.name) || '';
      if (name === 'AbortError') return { ok: false, cancelled: true };
      if (name === 'NotAllowedError') {
        return { ok: false, needsGesture: true };
      }
      // Fall through to direct download on unsupported browsers
    }
  }

  // 3. Direct PDF download fallback (always produces a real .pdf file, never text)
  downloadPdf(blob, filename);
  return { ok: true, method: 'download' };
}
