/**
 * Lightweight, crisp SVG chart helpers for QuickBill Reports.
 * Zero external charting libraries required; uses CSS theme variables.
 */

import { escapeHtml, formatINR } from './utils.js';

/** Build an SVG bar chart for the last 7 days of sales. */
export function renderSalesBarChartSvg(days) {
  const w = 420;
  const h = 180;
  const padL = 8;
  const padR = 8;
  const padT = 22;
  const padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxVal = Math.max(100, ...days.map((d) => d.total));
  const step = plotW / days.length;
  const barW = Math.min(34, step * 0.62);

  const bars = days
    .map((d, idx) => {
      const ratio = d.total > 0 ? Math.max(0.04, d.total / maxVal) : 0;
      const bh = ratio * plotH;
      const x = padL + step * idx + (step - barW) / 2;
      const y = padT + (plotH - bh);
      const fill = d.total > 0 ? 'var(--accent)' : 'var(--border-strong)';
      const valueText = d.total > 0 ? `₹${Math.round(d.total).toLocaleString('en-IN')}` : '';
      return `
        <g>
          <rect x="${x.toFixed(1)}" y="${(d.total > 0 ? y : padT + plotH - 3).toFixed(1)}" width="${barW.toFixed(1)}" height="${(d.total > 0 ? bh : 3).toFixed(1)}" rx="5" fill="${fill}" opacity="${d.isToday ? '1' : '0.82'}">
            <title>${escapeHtml(d.label)}: ${escapeHtml(formatINR(d.total))} (${d.count} bill${d.count === 1 ? '' : 's'})</title>
          </rect>
          ${valueText ? `<text x="${(x + barW / 2).toFixed(1)}" y="${Math.max(12, y - 5).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="600" fill="var(--text-muted)">${escapeHtml(valueText)}</text>` : ''}
          <text x="${(x + barW / 2).toFixed(1)}" y="${h - 8}" text-anchor="middle" font-size="11" font-weight="${d.isToday ? '700' : '500'}" fill="${d.isToday ? 'var(--text)' : 'var(--text-subtle)'}">${escapeHtml(d.shortLabel)}</text>
        </g>`;
    })
    .join('');

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="Last 7 days sales bar chart">
    <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="var(--border-strong)" stroke-width="1" />
    ${bars}
  </svg>`;
}

/** Build an SVG donut chart showing Paid / Partial / Unpaid counts. */
export function renderPaymentDonutSvg(paidCount, partialCount, unpaidCount) {
  const total = paidCount + partialCount + unpaidCount;
  const r = 42;
  const cx = 56;
  const cy = 56;
  const circumference = 2 * Math.PI * r;

  if (total === 0) {
    return `<svg viewBox="0 0 112 112" width="112" height="112" role="img" aria-label="No invoice payment data">
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--border-strong)" stroke-width="14" />
      <text x="${cx}" y="${cy + 4}" text-anchor="middle" font-size="12" font-weight="700" fill="var(--text-muted)">0</text>
    </svg>`;
  }

  const slices = [
    { val: paidCount, color: 'var(--accent)' },
    { val: partialCount, color: 'var(--warning)' },
    { val: unpaidCount, color: 'var(--danger)' },
  ];

  let offset = 0;
  const arcs = slices
    .filter((s) => s.val > 0)
    .map((s) => {
      const len = (s.val / total) * circumference;
      const seg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${s.color}" stroke-width="14" stroke-dasharray="${len.toFixed(2)} ${circumference.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})" />`;
      offset += len;
      return seg;
    })
    .join('');

  return `<svg viewBox="0 0 112 112" width="112" height="112" role="img" aria-label="Invoice payment status chart">
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--border)" stroke-width="14" />
    ${arcs}
    <text x="${cx}" y="${cy + 1}" text-anchor="middle" font-size="15" font-weight="700" fill="var(--text)">${total}</text>
    <text x="${cx}" y="${cy + 14}" text-anchor="middle" font-size="9.5" fill="var(--text-subtle)">bills</text>
  </svg>`;
}
