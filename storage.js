/**
 * Safe persistence layer for QuickBill Pro.
 * Handles draft auto-save, versioned schema, monotonic counters,
 * QuotaExceededError reporting, and JSON/CSV export & import.
 */

const STORAGE_KEYS = {
  STATE: 'quickbill_pro_v2_state',
  DRAFT: 'quickbill_pro_v2_draft',
  SETTINGS: 'quickbill_pro_v2_settings',
};

export const DEFAULT_SETTINGS = {
  shopName: 'QuickBill Shop',
  shopPhone: '',
  shopAddress: '',
  shopGstin: '',
  defaultPrintFormat: 'thermal-58', // 'thermal-58' | 'thermal-80' | 'a4'
  defaultGst: 0,
  theme: 'dark', // 'dark' | 'light'
  motion: 'smooth', // 'smooth' | 'instant'
  sound: true,
  vibrate: true,
};

export function createEmptyState() {
  return {
    version: 2,
    invoiceSeq: 0,
    walkInSeq: 0,
    invoices: [],
    customers: [],
  };
}

export function createEmptyDraft() {
  return {
    items: [],
    editingInvoiceId: null,
    editingInvoiceNo: null,
    editingInvoiceCreatedAt: null,
    editingCustomer: '',
    editingIsWalkIn: false,
    discountType: 'flat',
    discountValue: 0,
    gstPercent: 0,
    carriageCharge: 0,
    paymentStatus: 'paid',
    amountPaid: 0,
  };
}

function safeReadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch (err) {
    console.warn(`Failed reading ${key}:`, err);
    return fallback;
  }
}

function safeWriteJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return { ok: true };
  } catch (err) {
    const isQuota =
      err &&
      (err.name === 'QuotaExceededError' ||
        err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
        err.code === 22 ||
        err.code === 1014);
    return {
      ok: false,
      isQuota: Boolean(isQuota),
      error: isQuota
        ? 'Storage is full. Please export a backup and delete old invoices.'
        : 'Could not save data in browser storage.',
    };
  }
}

/** Load main app state (invoices, customers, counters). */
export function loadState() {
  const raw = safeReadJSON(STORAGE_KEYS.STATE, null);
  if (!raw) return createEmptyState();

  const invoices = Array.isArray(raw.invoices) ? raw.invoices : [];
  const customers = Array.isArray(raw.customers)
    ? Array.from(new Set(raw.customers.filter((c) => typeof c === 'string' && c.trim())))
    : [];

  return {
    version: 2,
    invoiceSeq: Math.max(Number(raw.invoiceSeq) || 0, invoices.length),
    walkInSeq: Number(raw.walkInSeq) || 0,
    invoices,
    customers,
  };
}

/** Save main app state and return { ok, error? } instead of swallowing errors. */
export function saveState(state) {
  return safeWriteJSON(STORAGE_KEYS.STATE, {
    version: 2,
    invoiceSeq: state.invoiceSeq,
    walkInSeq: state.walkInSeq,
    invoices: state.invoices,
    customers: state.customers,
  });
}

/** Load current unsaved bill draft so refreshes never lose work. */
export function loadDraft() {
  const raw = safeReadJSON(STORAGE_KEYS.DRAFT, null);
  if (!raw) return createEmptyDraft();
  return Object.assign(createEmptyDraft(), raw, {
    items: Array.isArray(raw.items) ? raw.items : [],
  });
}

/** Save current bill draft. */
export function saveDraft(draft) {
  return safeWriteJSON(STORAGE_KEYS.DRAFT, draft);
}

/** Clear current bill draft. */
export function clearDraft() {
  try {
    localStorage.removeItem(STORAGE_KEYS.DRAFT);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: 'Could not clear draft.' };
  }
}

/** Load user & shop settings. */
export function loadSettings() {
  const raw = safeReadJSON(STORAGE_KEYS.SETTINGS, null);
  return Object.assign({}, DEFAULT_SETTINGS, raw || {});
}

/** Save user & shop settings. */
export function saveSettings(settings) {
  return safeWriteJSON(STORAGE_KEYS.SETTINGS, settings);
}

/** Create a complete backup payload for JSON export. */
export function buildBackupPayload(state, settings) {
  return {
    app: 'QuickBill Pro',
    exportedAt: new Date().toISOString(),
    version: 2,
    state: {
      invoiceSeq: state.invoiceSeq,
      walkInSeq: state.walkInSeq,
      invoices: state.invoices,
      customers: state.customers,
    },
    settings,
  };
}

/** Validate and normalize an imported backup payload. */
export function parseBackupPayload(jsonText) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'Invalid JSON file.' };
  }

  const candidate = parsed && parsed.state ? parsed.state : parsed;
  if (!candidate || !Array.isArray(candidate.invoices)) {
    return { ok: false, error: 'Backup file does not contain valid invoices.' };
  }

  const cleanInvoices = candidate.invoices.filter(
    (inv) => inv && typeof inv === 'object' && Array.isArray(inv.items)
  );
  const cleanCustomers = Array.isArray(candidate.customers)
    ? Array.from(new Set(candidate.customers.filter((c) => typeof c === 'string' && c.trim())))
    : [];

  return {
    ok: true,
    state: {
      version: 2,
      invoiceSeq: Math.max(Number(candidate.invoiceSeq) || 0, cleanInvoices.length),
      walkInSeq: Number(candidate.walkInSeq) || 0,
      invoices: cleanInvoices,
      customers: cleanCustomers,
    },
    settings:
      parsed && parsed.settings && typeof parsed.settings === 'object'
        ? Object.assign({}, DEFAULT_SETTINGS, parsed.settings)
        : null,
  };
}

/** Escape a CSV cell properly (handles commas, quotes, newlines). */
function csvCell(val) {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** Export invoice history as a spreadsheet-ready CSV string. */
export function buildInvoicesCSV(invoices) {
  const headers = [
    'Invoice No',
    'Date',
    'Customer',
    'Type',
    'Items Count',
    'Subtotal',
    'Discount',
    'GST %',
    'GST Amount',
    'Carriage / Bhada',
    'Grand Total',
    'Payment Status',
    'Amount Paid',
    'Balance Due',
  ];
  const rows = [headers.map(csvCell).join(',')];

  (invoices || []).forEach((inv) => {
    const row = [
      inv.invoiceNo || inv.id,
      inv.createdAt || '',
      inv.customer || 'Walk-in',
      inv.isWalkIn ? 'Walk-in' : 'Named',
      Array.isArray(inv.items) ? inv.items.length : 0,
      Number(inv.subtotal || 0).toFixed(2),
      Number(inv.discountAmount || 0).toFixed(2),
      Number(inv.gstPercent || 0),
      Number(inv.gstAmount || 0).toFixed(2),
      Number(inv.carriageCharge || 0).toFixed(2),
      Number(inv.total || 0).toFixed(2),
      inv.paymentStatus || 'paid',
      Number(inv.amountPaid ?? inv.total ?? 0).toFixed(2),
      Number(inv.balanceDue || 0).toFixed(2),
    ];
    rows.push(row.map(csvCell).join(','));
  });

  return rows.join('\n');
}
