/**
 * QuickBill Pro v3 — Full Installable Mobile & Desktop Shop App
 * Author: Ayush Tarani (@ayushtarani · github.com/Ayush242007)
 * Views: New Bill · Product Catalog · Invoices · Customer Ledger · Reports · Settings
 * Features: PWA install prompt + iOS guide, Invoice Preview/PDF Share/Print,
 * atomic Udhaar payment collection, real-time account sync, zero localStorage guest fallback.
 */

import {
  MAX_PRICE_DECIMALS,
  MAX_QTY_DECIMALS,
  appendNumericChar,
  calculateBillTotals,
  calculateLineTotal,
  escapeHtml,
  formatDateTime,
  formatINR,
  formatInvoiceNumber,
  formatQty,
  formatRate,
  generateId,
  isSameLocalDay,
  isSameLocalMonth,
  sanitizeFilename,
} from './utils.js';

import {
  DEFAULT_SETTINGS,
  buildBackupPayload,
  buildInvoicesCSV,
  createEmptyDraft,
  createEmptyState,
  parseBackupPayload,
} from './storage.js';

import {
  fetchShopSettings,
  getStandaloneBrowserUrl,
  isEmbeddedIframe,
  normalizeLocalhostForAuth,
  persistInvoice,
  persistInvoiceAndSettings,
  persistProduct,
  persistShopSettings,
  recordInvoicePayment,
  removeInvoice,
  removeProduct,
  restoreBackupToCloud,
  signInWithGoogle,
  signOutUser,
  subscribeAuth,
  subscribeInvoices,
  subscribePayments,
  subscribeProducts,
  subscribeShopSettings,
} from './firebase.js';

import {
  downloadTextFile,
  printInvoice,
  renderReceiptHtml,
} from './print.js';

import {
  createInvoicePdfBlob,
  createLedgerStatementPdfBlob,
  downloadPdf,
  sharePdfFile,
} from './pdf.js';

import { Capacitor } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';
import { renderPaymentDonutSvg, renderSalesBarChartSvg } from './charts.js';

normalizeLocalhostForAuth();

const ISO_UTC_RE = /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,9})?Z$/;
const INV_NO_RE = /^INV-[0-9]{4,7}$/;
const MAX_SEQ = 10000000;

// ---------- Runtime State ----------
let currentUser = null;
let unsubInvoices = null;
let unsubProducts = null;
let unsubPayments = null;
let unsubSettings = null;

let state = createEmptyState();
let products = [];
let payments = [];
let draft = createEmptyDraft();
let settings = { ...DEFAULT_SETTINGS };

let currentView = 'bill';
let activeField = 'price';
let priceInput = '';
let qtyInput = '';
let editingItemId = null;
let editingProductId = null;
let paymentTargetInvoice = null;
let previewTargetInvoice = null;
let previewFormat = 'thermal-58';
let isSaving = false;

let discountType = 'flat';
let paymentStatus = 'paid';

let productCategoryFilter = 'all';
let invoiceStatusFilter = 'all';
let ledgerFilter = 'all';
let selectedLedgerKey = null;

let deferredInstallPrompt = null;
let confirmAction = null;
let toastTimer = null;
let toastUndoAction = null;
let audioCtx = null;

const $ = (id) => document.getElementById(id);

// ---------- Feedback Helpers ----------
function vibrate(pattern = 8) {
  if (!settings.vibrate) return;
  try { if (navigator.vibrate) navigator.vibrate(pattern); } catch {}
}

function playClick() {
  if (!settings.sound) return;
  try {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    }
    if (!audioCtx) return;
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.type = 'sine';
    osc.frequency.setValueAtTime(760, now);
    osc.frequency.exponentialRampToValueAtTime(140, now + 0.032);
    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
    osc.start(now);
    osc.stop(now + 0.035);
  } catch {}
}

function showToast(message, options = {}) {
  clearTimeout(toastTimer);
  $('toastMessage').textContent = message;
  toastUndoAction = typeof options.onAction === 'function' ? options.onAction : null;
  if (toastUndoAction) {
    $('toastActionBtn').textContent = options.actionLabel || 'Undo';
    $('toastActionBtn').hidden = false;
  } else {
    $('toastActionBtn').hidden = true;
  }
  $('toast').hidden = false;
  toastTimer = setTimeout(() => {
    $('toast').hidden = true;
    toastUndoAction = null;
  }, options.duration || 3400);
}

function openConfirm({ title = 'Confirm', message, confirmLabel = 'Confirm', onConfirm }) {
  $('confirmTitle').textContent = title;
  $('confirmMessage').textContent = message;
  $('confirmYesBtn').textContent = confirmLabel;
  confirmAction = onConfirm;
  $('confirmModal').hidden = false;
  $('confirmYesBtn').focus();
}

function closeConfirm() {
  $('confirmModal').hidden = true;
  confirmAction = null;
}

// ---------- PWA Install & Online Indicator ----------
function isIosSafari() {
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) && /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua);
}

function isStandaloneMode() {
  return Capacitor.isNativePlatform()
    || window.matchMedia('(display-mode: standalone)').matches
    || window.navigator.standalone === true;
}

function syncInstallButtons() {
  const installed = isStandaloneMode();
  const canInstall = !installed && (Boolean(deferredInstallPrompt) || isIosSafari());
  $('installBtnSide').hidden = !canInstall;
  $('installBtnTop').hidden = !canInstall;
  $('settingsInstallBtn').hidden = installed;
  if (!canInstall) $('installBanner').hidden = true;
}

async function triggerInstall() {
  if (isStandaloneMode()) {
    showToast('QuickBill is already installed.');
    return;
  }
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice;
    if (choice && choice.outcome === 'accepted') {
      showToast('QuickBill installed!');
    }
    deferredInstallPrompt = null;
    $('installBanner').hidden = true;
    syncInstallButtons();
    return;
  }
  if (isIosSafari()) {
    $('iosInstallModal').hidden = false;
    return;
  }
  showToast('Use your browser menu → "Install app" or "Add to Home Screen".', { duration: 4500 });
}

function updateOnlineStatus() {
  const online = navigator.onLine;
  $('connDotSidebar').classList.toggle('offline', !online);
  $('connLabelSidebar').textContent = online ? 'Online' : 'Offline';
}

// ---------- Auth & Settings Helpers ----------
function showAuthFallback(msg) {
  $('openInBrowserLink').href = getStandaloneBrowserUrl();
  $('authFallbackText').textContent = msg || 'Open in a browser tab to sign in with Google.';
  $('authFallbackBanner').hidden = false;
}

async function ensureSignedIn() {
  if (currentUser) return currentUser;
  const res = await signInWithGoogle();
  if (res.ok && res.user) {
    currentUser = res.user;
    $('authFallbackBanner').hidden = true;
    updateAuthUI();
    return res.user;
  }
  if (res.needsBrowserOpen) {
    showAuthFallback(res.message);
    showToast('Open in a browser tab to sign in with Google.', { duration: 4500 });
  } else if (!res.redirecting) {
    showToast(res.message || 'Sign-in cancelled.');
  }
  return null;
}

function mergeRemoteSettingsProfile(remote, keepLocalOverrides = false) {
  if (!remote) return;
  state.invoiceSeq = Math.min(MAX_SEQ, Math.max(Math.floor(Number(remote.invoiceSeq) || 0), state.invoiceSeq));
  state.walkInSeq = Math.min(MAX_SEQ, Math.max(Math.floor(Number(remote.walkInSeq) || 0), state.walkInSeq));
  if (Array.isArray(remote.customers)) {
    state.customers = Array.from(
      new Set([...remote.customers, ...state.customers].filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim().slice(0, 60)))
    ).slice(0, 1000);
  }
  if (!keepLocalOverrides) {
    settings = {
      ...settings,
      shopName: remote.shopName || settings.shopName,
      shopPhone: remote.shopPhone ?? settings.shopPhone,
      shopAddress: remote.shopAddress ?? settings.shopAddress,
      shopGstin: remote.shopGstin ?? settings.shopGstin,
      defaultPrintFormat: remote.defaultPrintFormat || settings.defaultPrintFormat,
      defaultGst: Number(remote.defaultGst) || settings.defaultGst,
      theme: remote.theme || settings.theme,
      motion: remote.motion || settings.motion,
      sound: typeof remote.sound === 'boolean' ? remote.sound : settings.sound,
      vibrate: typeof remote.vibrate === 'boolean' ? remote.vibrate : settings.vibrate,
    };
  }
}

function buildSettingsPayload() {
  return {
    shopName: (settings.shopName || 'QuickBill Shop').trim().slice(0, 60) || 'QuickBill Shop',
    shopPhone: (settings.shopPhone || '').trim().slice(0, 24),
    shopAddress: (settings.shopAddress || '').trim().slice(0, 120),
    shopGstin: (settings.shopGstin || '').trim().slice(0, 20),
    defaultPrintFormat: ['thermal-58', 'thermal-80', 'a4'].includes(settings.defaultPrintFormat)
      ? settings.defaultPrintFormat : 'thermal-58',
    defaultGst: Math.min(100, Math.max(0, Number(settings.defaultGst) || 0)),
    theme: settings.theme === 'light' ? 'light' : 'dark',
    motion: settings.motion === 'instant' ? 'instant' : 'smooth',
    sound: Boolean(settings.sound),
    vibrate: Boolean(settings.vibrate),
    invoiceSeq: Math.min(MAX_SEQ, Math.max(0, Math.floor(Number(state.invoiceSeq) || 0))),
    walkInSeq: Math.min(MAX_SEQ, Math.max(0, Math.floor(Number(state.walkInSeq) || 0))),
    customers: Array.from(
      new Set(state.customers.filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim().slice(0, 60)))
    ).slice(0, 1000),
    updatedAt: new Date().toISOString(),
  };
}

function applySettingsToUI() {
  const isLight = settings.theme === 'light';
  document.documentElement.setAttribute('data-theme', isLight ? 'light' : 'dark');
  document.documentElement.setAttribute('data-motion', settings.motion === 'instant' ? 'instant' : 'smooth');
  const barHex = isLight ? '#f3f4f6' : '#0b0f14';
  $('metaThemeColor').setAttribute('content', barHex);
  if (Capacitor.isNativePlatform()) {
    StatusBar.setBackgroundColor({ color: barHex }).catch(() => {});
    StatusBar.setStyle({ style: isLight ? Style.Light : Style.Dark }).catch(() => {});
  }
  const title = settings.shopName || 'QuickBill Shop';
  $('shopTitleHeading').textContent = title;
  $('sidebarShopName').textContent = title;

  document.querySelectorAll('#themeControl .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.theme === settings.theme));
  document.querySelectorAll('#motionControl .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.motion === settings.motion));
  $('soundToggle').checked = Boolean(settings.sound);
  $('vibrateToggle').checked = Boolean(settings.vibrate);
}

function updateNavBadges() {
  const prodBadge = $('navProductsBadge');
  if (products.length > 0) {
    prodBadge.textContent = String(products.length);
    prodBadge.hidden = false;
  } else {
    prodBadge.hidden = true;
  }

  const totalDue = state.invoices.reduce((s, inv) => s + (Number(inv.balanceDue) || 0), 0);
  const dueBadge = $('navDueBadge');
  if (totalDue > 0) {
    dueBadge.textContent = `₹${Math.round(totalDue).toLocaleString('en-IN')}`;
    dueBadge.hidden = false;
  } else {
    dueBadge.hidden = true;
  }
}

function updateAuthUI() {
  if (currentUser) {
    const first = currentUser.displayName
      ? currentUser.displayName.split(' ')[0]
      : (currentUser.email || 'Account').split('@')[0];
    $('authBtnLabel').textContent = first;
    $('authBtn').classList.add('signed-in');
    $('authNameSide').textContent = currentUser.displayName || first;
    $('authSubSide').textContent = currentUser.email || 'Synced';
    $('avatarSide').textContent = first.charAt(0).toUpperCase();
    $('accountStatusCopy').textContent = `Signed in as ${currentUser.email || first}. Your bills, products, and ledger sync across devices.`;
  } else {
    $('authBtnLabel').textContent = 'Sign in';
    $('authBtn').classList.remove('signed-in');
    $('authNameSide').textContent = 'Sign in';
    $('authSubSide').textContent = 'Sync across devices';
    $('avatarSide').textContent = '?';
    $('accountStatusCopy').textContent = 'Sign in with Google to sync your invoices, products, and ledger across devices.';
  }
  updateBillMeta();
}

function detachListeners() {
  [unsubInvoices, unsubProducts, unsubPayments, unsubSettings].forEach((fn) => { if (fn) fn(); });
  unsubInvoices = unsubProducts = unsubPayments = unsubSettings = null;
}

function attachListeners(user) {
  detachListeners();

  unsubSettings = subscribeShopSettings(
    user.uid,
    (data) => {
      if (data) {
        mergeRemoteSettingsProfile(data, false);
        applySettingsToUI();
        updateBillMeta();
      }
    },
    () => showToast('Could not load shop settings.')
  );

  unsubInvoices = subscribeInvoices(
    user.uid,
    (list) => {
      state.invoices = list;
      state.invoiceSeq = Math.min(MAX_SEQ, Math.max(state.invoiceSeq, list.length));
      updateBillMeta();
      updateNavBadges();
      if (currentView === 'invoices') renderInvoicesView();
      if (currentView === 'ledger') renderLedgerView();
      if (currentView === 'reports') renderReportsView();
    },
    () => showToast('Could not load invoices.')
  );

  unsubProducts = subscribeProducts(
    user.uid,
    (list) => {
      products = list;
      updateNavBadges();
      renderQuickProductStrip();
      if (currentView === 'products') renderProductsView();
    },
    () => showToast('Could not load products.')
  );

  unsubPayments = subscribePayments(
    user.uid,
    (list) => {
      payments = list;
      if (currentView === 'ledger') renderLedgerView();
    },
    () => showToast('Could not load payment history.')
  );
}

// ---------- Navigation ----------
const VIEW_IDS = ['bill', 'products', 'invoices', 'ledger', 'reports', 'settings'];

function switchView(viewName) {
  if (!VIEW_IDS.includes(viewName)) viewName = 'bill';
  currentView = viewName;

  VIEW_IDS.forEach((v) => {
    const el = $(`view${v.charAt(0).toUpperCase() + v.slice(1)}`);
    if (el) el.hidden = v !== viewName;
  });

  document.querySelectorAll('#sideNav .nav-item, #bottomNav .bnav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  if (viewName === 'products') renderProductsView();
  if (viewName === 'invoices') renderInvoicesView();
  if (viewName === 'ledger') renderLedgerView();
  if (viewName === 'reports') renderReportsView();
  if (viewName === 'settings') populateSettingsInputs();
}

function populateSettingsInputs() {
  $('setShopName').value = settings.shopName || '';
  $('setShopPhone').value = settings.shopPhone || '';
  $('setShopGstin').value = settings.shopGstin || '';
  $('setShopAddress').value = settings.shopAddress || '';
  $('setDefaultPrint').value = settings.defaultPrintFormat || 'thermal-58';
  $('setDefaultGst').value = String(settings.defaultGst || 0);
  applySettingsToUI();
}

// ---------- Billing View ----------
function setActiveField(field) {
  activeField = field === 'qty' ? 'qty' : 'price';
  $('priceBox').classList.toggle('active', activeField === 'price');
  $('qtyBox').classList.toggle('active', activeField === 'qty');
  $('priceBox').setAttribute('aria-pressed', String(activeField === 'price'));
  $('qtyBox').setAttribute('aria-pressed', String(activeField === 'qty'));
  updateEnterLabel();
}

function updateEnterLabel() {
  if (editingItemId) {
    $('enterBtnLabel').textContent = 'Update';
    $('enterBtnSub').textContent = 'Item ↵';
  } else if (activeField === 'price' && priceInput !== '' && qtyInput === '') {
    $('enterBtnLabel').textContent = 'Next';
    $('enterBtnSub').textContent = 'Qty ↵';
  } else {
    $('enterBtnLabel').textContent = 'Add';
    $('enterBtnSub').textContent = 'Item ↵';
  }
}

function updateInputDisplay() {
  $('priceValue').innerHTML = priceInput ? escapeHtml(priceInput) : '<span class="ph">0.00</span>';
  $('qtyValue').innerHTML = qtyInput ? escapeHtml(qtyInput) : '<span class="ph">1</span>';
  updateEnterLabel();
}

function resetEntryFields() {
  priceInput = '';
  qtyInput = '';
  $('itemNameInput').value = '';
  editingItemId = null;
  $('cancelItemEditBtn').hidden = true;
  $('deleteItemBtn').hidden = true;
  setActiveField('price');
  updateInputDisplay();
}

function handleDigit(ch) {
  if (activeField === 'price') priceInput = appendNumericChar(priceInput, ch, MAX_PRICE_DECIMALS);
  else qtyInput = appendNumericChar(qtyInput, ch, MAX_QTY_DECIMALS);
  updateInputDisplay();
}

function handleBackspace() {
  if (activeField === 'price') priceInput = priceInput.slice(0, -1);
  else qtyInput = qtyInput.slice(0, -1);
  updateInputDisplay();
}

function addProductToBill(prod) {
  if (draft.items.length >= 200) {
    showToast('Maximum 200 items per invoice.');
    return;
  }
  const existing = draft.items.find((it) => it.name === prod.name && Number(it.price) === Number(prod.price));
  if (existing) {
    existing.qty = Math.round((Number(existing.qty) + 1) * 1000) / 1000;
    existing.total = calculateLineTotal(existing.price, existing.qty);
  } else {
    draft.items.push({
      id: generateId('it'),
      name: String(prod.name).slice(0, 60),
      price: Number(prod.price),
      qty: 1,
      total: calculateLineTotal(prod.price, 1),
    });
  }
  vibrate(12);
  renderBill(true);
  showToast(`Added ${prod.name}`);
}

function renderQuickProductStrip() {
  const strip = $('quickProductStrip');
  const box = $('quickProductList');
  if (products.length === 0) {
    strip.hidden = true;
    box.innerHTML = '';
    return;
  }
  strip.hidden = false;
  box.innerHTML = '';
  products.slice(0, 18).forEach((p) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quick-chip';
    btn.innerHTML = `<span>${escapeHtml(p.name)}</span><span class="q-price">₹${formatRate(p.price)}</span>`;
    btn.addEventListener('click', () => addProductToBill(p));
    box.appendChild(btn);
  });
}

function handleEnter() {
  if (!editingItemId && activeField === 'price' && priceInput !== '' && qtyInput === '') {
    setActiveField('qty');
    return;
  }
  const price = parseFloat(priceInput);
  const qty = qtyInput === '' ? 1 : parseFloat(qtyInput);
  if (!Number.isFinite(price) || price <= 0) { showToast('Enter a valid price > 0.'); setActiveField('price'); return; }
  if (!Number.isFinite(qty) || qty <= 0) { showToast('Enter a valid quantity > 0.'); setActiveField('qty'); return; }
  const total = calculateLineTotal(price, qty);
  if (total <= 0) { showToast('Line total rounds to ₹0.00.'); return; }
  if (!editingItemId && draft.items.length >= 200) { showToast('Maximum 200 items per invoice.'); return; }

  const name = $('itemNameInput').value.trim().slice(0, 60) || '=';
  if (editingItemId) {
    const idx = draft.items.findIndex((x) => x.id === editingItemId);
    if (idx !== -1) {
      draft.items[idx] = { id: editingItemId, name, price, qty, total };
      showToast('Item updated');
    }
  } else {
    draft.items.push({ id: generateId('it'), name, price, qty, total });
  }
  vibrate(14);
  resetEntryFields();
  renderBill(true);
}

function deleteItemById(id) {
  const idx = draft.items.findIndex((x) => x.id === id);
  if (idx === -1) return;
  const removed = draft.items[idx];
  draft.items.splice(idx, 1);
  if (editingItemId === id) resetEntryFields();
  renderBill(false);
  vibrate([12, 20, 12]);
  showToast(`Removed "${removed.name}"`, {
    duration: 4500,
    actionLabel: 'Undo',
    onAction: () => {
      draft.items.splice(Math.min(idx, draft.items.length), 0, removed);
      renderBill(false);
    },
  });
}

function updateBillMeta() {
  if (draft.editingInvoiceId) {
    $('editingBillBanner').hidden = false;
    $('editingBillText').textContent = `Editing ${draft.editingInvoiceNo || 'bill'} · ${draft.editingCustomer}`;
    $('currentBillMeta').textContent = `Editing ${draft.editingInvoiceNo || ''}`;
    $('desktopBillHeading').textContent = `Editing ${draft.editingCustomer}`;
    $('desktopBillMeta').textContent = draft.editingInvoiceNo || '';
  } else {
    $('editingBillBanner').hidden = true;
    const nextNo = formatInvoiceNumber(state.invoiceSeq + 1);
    $('currentBillMeta').textContent = currentUser ? `${nextNo} · Ready` : `${nextNo} · Sign in on Save`;
    $('desktopBillHeading').textContent = 'Current Bill';
    $('desktopBillMeta').textContent = nextNo;
  }
}

function renderBill(scrollToBottom = false) {
  updateBillMeta();
  const items = draft.items;
  $('itemCountLabel').textContent = `${items.length} ${items.length === 1 ? 'item' : 'items'}`;
  const totals = calculateBillTotals(items);
  $('grandTotal').textContent = formatINR(totals.total);
  const units = items.reduce((s, it) => s + (Number(it.qty) || 0), 0);
  $('totalSubMeta').textContent = items.length > 0 ? `${formatQty(units)} units` : '';

  const box = $('billList');
  box.innerHTML = '';
  if (items.length === 0) {
    box.innerHTML = `<div class="empty-state"><p class="empty-title">Ready to bill</p><p class="empty-sub">Tap a product above or enter a price &amp; quantity on the keypad.</p><span class="empty-watermark" aria-hidden="true">© ayushtarani</span></div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  items.forEach((item, index) => {
    const wrap = document.createElement('div');
    wrap.className = 'bill-row-wrap';
    wrap.setAttribute('role', 'listitem');

    const bg = document.createElement('div');
    bg.className = 'swipe-bg';
    bg.textContent = 'Delete';

    const row = document.createElement('div');
    row.className = 'bill-row' + (item.id === editingItemId ? ' is-editing' : '');
    row.innerHTML = `
      <div class="cell-sr tabular">${index + 1}</div>
      <div class="cell-name">${escapeHtml(item.name)}</div>
      <div class="cell-num tabular">${formatRate(item.price)}</div>
      <div class="cell-qty tabular">${formatQty(item.qty)}</div>
      <div class="cell-total tabular">${formatINR(item.total)}</div>
    `;

    let sx = 0, sy = 0, cx = 0, st = 0, swiped = false;
    row.addEventListener('touchstart', (e) => {
      const t = e.touches[0]; sx = t.clientX; sy = t.clientY; cx = 0; st = 0; swiped = false;
    }, { passive: true });
    row.addEventListener('touchmove', (e) => {
      if (st === 2) return;
      const t = e.touches[0], dx = t.clientX - sx, dy = t.clientY - sy;
      if (st === 0) {
        if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) { st = 2; return; }
        if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) { st = 1; swiped = true; row.classList.add('swiping'); }
      }
      if (st === 1) {
        e.preventDefault();
        cx = dx < 0 ? dx : dx * 0.16;
        row.style.transform = `translate3d(${cx}px,0,0)`;
      }
    }, { passive: false });
    row.addEventListener('touchend', () => {
      if (st !== 1) return;
      row.classList.remove('swiping'); st = 0;
      if (cx < -82) {
        row.style.transform = 'translate3d(-105%,0,0)'; row.style.opacity = '0';
        setTimeout(() => deleteItemById(item.id), settings.motion === 'instant' ? 0 : 130);
      } else {
        row.style.transform = 'translate3d(0,0,0)';
      }
    });
    row.addEventListener('click', () => {
      if (swiped) return;
      editingItemId = item.id;
      $('itemNameInput').value = item.name === '=' ? '' : item.name;
      priceInput = String(item.price);
      qtyInput = String(item.qty);
      $('cancelItemEditBtn').hidden = false;
      $('deleteItemBtn').hidden = false;
      setActiveField('price');
      updateInputDisplay();
      renderBill(false);
    });
    wrap.appendChild(bg);
    wrap.appendChild(row);
    frag.appendChild(wrap);
  });
  box.appendChild(frag);
  if (scrollToBottom) box.scrollTop = box.scrollHeight;
}

// ---------- Products Catalog ----------
function openProductModal(prod = null) {
  editingProductId = prod ? prod.id : null;
  $('productModalTitle').textContent = prod ? 'Edit Product' : 'Add Product';
  $('prodName').value = prod ? prod.name : '';
  $('prodPrice').value = prod ? prod.price : '';
  $('prodUnit').value = prod ? prod.unit : 'pcs';
  $('prodCategory').value = prod ? prod.category : 'General';
  $('prodSku').value = prod ? prod.sku : '';
  $('prodGst').value = String(prod ? prod.gstPercent : (settings.defaultGst || 0));
  $('prodStock').value = prod ? prod.stock : '0';
  $('productModal').hidden = false;
  $('prodName').focus();
}

async function saveProductFromModal() {
  const name = $('prodName').value.trim().slice(0, 60);
  const price = Number($('prodPrice').value);
  if (!name) { showToast('Enter a product name.'); return; }
  if (!Number.isFinite(price) || price <= 0) { showToast('Enter a valid rate > 0.'); return; }

  const user = await ensureSignedIn();
  if (!user) return;

  const existing = editingProductId ? products.find((p) => p.id === editingProductId) : null;
  const nowIso = new Date().toISOString();
  const roundedPrice = Math.min(100000000, Math.round(price * 100) / 100);
  if (roundedPrice <= 0) { showToast('Enter a rate of at least ₹0.01.'); return; }
  const payload = {
    id: existing ? existing.id : generateId('prod'),
    ownerId: user.uid,
    name,
    price: roundedPrice,
    unit: $('prodUnit').value || 'pcs',
    category: ($('prodCategory').value.trim() || 'General').slice(0, 32),
    sku: $('prodSku').value.trim().slice(0, 32),
    gstPercent: Math.min(100, Math.max(0, Number($('prodGst').value) || 0)),
    stock: Math.min(1000000, Math.max(0, Math.round((Number($('prodStock').value) || 0) * 1000) / 1000)),
    createdAt: existing && existing.createdAt ? existing.createdAt : nowIso,
    updatedAt: nowIso,
  };

  try {
    await persistProduct(user.uid, payload);
    $('productModal').hidden = true;
    showToast(existing ? 'Product updated' : 'Product added');
  } catch {
    showToast('Could not save product.');
  }
}

function renderProductsView() {
  const cats = Array.from(new Set(products.map((p) => p.category || 'General'))).sort();
  const chipsEl = $('productCategoryChips');
  chipsEl.innerHTML = '';
  ['all', ...cats].forEach((c) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (productCategoryFilter === c ? ' active' : '');
    b.textContent = c === 'all' ? 'All' : c;
    b.onclick = () => { productCategoryFilter = c; renderProductsView(); };
    chipsEl.appendChild(b);
  });

  const grid = $('productsGrid');
  if (!currentUser) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><p class="empty-title">Sign in to manage products</p><p class="empty-sub">Save your catalog once for one-tap billing and low-stock alerts.</p><button type="button" class="btn btn-primary" id="prodSignInBtn" style="margin-top:12px;">Sign in with Google</button></div>`;
    $('prodSignInBtn')?.addEventListener('click', ensureSignedIn);
    return;
  }

  const q = $('productSearch').value.trim().toLowerCase();
  const list = products.filter(
    (p) =>
      (productCategoryFilter === 'all' || (p.category || 'General') === productCategoryFilter) &&
      (!q || p.name.toLowerCase().includes(q) || (p.sku || '').toLowerCase().includes(q) || (p.category || '').toLowerCase().includes(q))
  );

  if (list.length === 0) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><p class="empty-title">No products yet</p><p class="empty-sub">Add frequently sold items to add them to any bill in one tap.</p></div>`;
    return;
  }

  grid.innerHTML = '';
  list.forEach((p) => {
    const card = document.createElement('div');
    card.className = 'item-card';
    const lowStock = p.stock > 0 && p.stock <= 5;
    card.innerHTML = `
      <div class="item-card-top">
        <div style="min-width:0;">
          <div class="item-card-title">${escapeHtml(p.name)}</div>
          <div class="item-card-sub">${escapeHtml(p.category || 'General')}${p.sku ? ` · ${escapeHtml(p.sku)}` : ''}</div>
        </div>
        <div class="item-card-price tabular">₹${formatRate(p.price)}<span style="font-size:11px;color:var(--text-muted);font-weight:500;">/${escapeHtml(p.unit || 'pcs')}</span></div>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        ${p.gstPercent > 0 ? `<span class="badge badge-info">GST ${p.gstPercent}%</span>` : ''}
        <span class="badge ${lowStock ? 'badge-partial' : 'badge-neutral'}">Stock: ${formatQty(p.stock)}</span>
      </div>
      <div class="item-card-actions">
        <button type="button" class="btn btn-primary btn-sm" data-add>+ Add to Bill</button>
        <button type="button" class="btn btn-secondary btn-sm" data-edit>Edit</button>
        <button type="button" class="btn btn-ghost btn-sm danger-text" data-del>Delete</button>
      </div>
    `;
    card.querySelector('[data-add]').onclick = () => { addProductToBill(p); switchView('bill'); };
    card.querySelector('[data-edit]').onclick = () => openProductModal(p);
    card.querySelector('[data-del]').onclick = () => {
      openConfirm({
        title: 'Delete product?',
        message: `Remove "${p.name}" from your catalog?`,
        confirmLabel: 'Delete',
        onConfirm: async () => {
          try { await removeProduct(p.id); showToast('Product deleted'); }
          catch { showToast('Could not delete product.'); }
        },
      });
    };
    grid.appendChild(card);
  });
}

// ---------- Checkout / Save ----------
function getCheckoutTotals() {
  return calculateBillTotals(draft.items, {
    discountType,
    discountValue: parseFloat($('modalDiscountValue').value) || 0,
    gstPercent: parseFloat($('modalGstPercent').value) || 0,
    carriageCharge: parseFloat($('modalCarriageCharge').value) || 0,
    paymentStatus,
    amountPaid: parseFloat($('modalAmountPaid').value) || 0,
  });
}

function updateCheckoutPreview() {
  const t = getCheckoutTotals();
  $('sumSubtotal').textContent = formatINR(t.subtotal);
  $('sumDiscountRow').hidden = t.discountAmount <= 0;
  $('sumDiscount').textContent = `-${formatINR(t.discountAmount)}`;
  $('sumGstRow').hidden = t.gstAmount <= 0;
  $('sumGstLabel').textContent = `GST (${t.gstPercent}%)`;
  $('sumGst').textContent = formatINR(t.gstAmount);
  $('sumCarriageRow').hidden = t.carriageCharge <= 0;
  $('sumCarriage').textContent = formatINR(t.carriageCharge);
  $('sumGrandTotal').textContent = formatINR(t.total);
  $('sumDueRow').hidden = t.balanceDue <= 0;
  $('sumDue').textContent = formatINR(t.balanceDue);
  $('amountPaidGroup').hidden = paymentStatus !== 'partial';
}

function setDiscountType(type) {
  discountType = type === 'percent' ? 'percent' : 'flat';
  document.querySelectorAll('[data-disc-type]').forEach((b) => b.classList.toggle('active', b.dataset.discType === discountType));
  updateCheckoutPreview();
}

function setPaymentStatus(status) {
  paymentStatus = ['paid', 'partial', 'unpaid'].includes(status) ? status : 'paid';
  document.querySelectorAll('#paymentStatusControl .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.status === paymentStatus));
  updateCheckoutPreview();
}

function renderCustomerSuggestions() {
  const q = $('modalCustomerName').value.trim().toLowerCase();
  const matches = state.customers.filter((n) => !q || n.toLowerCase().includes(q)).slice(0, 8);
  const box = $('customerSuggestions');
  if (matches.length === 0) { box.hidden = true; return; }
  box.innerHTML = '';
  matches.forEach((name) => {
    const div = document.createElement('div');
    div.className = 'suggestion-item';
    div.textContent = name;
    div.onclick = () => { $('modalCustomerName').value = name; box.hidden = true; };
    box.appendChild(div);
  });
  box.hidden = false;
}

function openSaveModal() {
  if (draft.items.length === 0) { showToast('Add at least one item before saving.'); return; }
  $('saveModalTitle').textContent = draft.editingInvoiceId
    ? `Update ${draft.editingInvoiceNo || 'Invoice'}`
    : (currentUser ? 'Save Invoice' : 'Sign in & Save Invoice');
  $('modalCustomerName').value = draft.editingInvoiceId && !draft.editingIsWalkIn ? draft.editingCustomer : '';
  $('modalDiscountValue').value = draft.discountValue > 0 ? draft.discountValue : '';
  $('modalGstPercent').value = String(draft.editingInvoiceId ? draft.gstPercent : (settings.defaultGst || 0));
  $('modalCarriageCharge').value = draft.carriageCharge > 0 ? draft.carriageCharge : '';
  $('modalAmountPaid').value = draft.amountPaid > 0 ? draft.amountPaid : '';
  setDiscountType(draft.discountType || 'flat');
  setPaymentStatus(draft.paymentStatus || 'paid');
  $('customerSuggestions').hidden = true;
  $('saveModal').hidden = false;
  updateCheckoutPreview();
}

async function executeSave(mode = 'save') {
  if (isSaving || draft.items.length === 0) return;
  isSaving = true;
  try {
    const user = await ensureSignedIn();
    if (!user) return;

    const remoteSettings = await fetchShopSettings(user.uid);
    mergeRemoteSettingsProfile(remoteSettings, false);

    const totals = getCheckoutTotals();
    const rawName = $('modalCustomerName').value.trim().slice(0, 60);
    let isWalkIn = false;
    let customerName = rawName;

    if (!rawName) {
      if (draft.editingInvoiceId && draft.editingIsWalkIn) {
        isWalkIn = true;
        customerName = draft.editingCustomer;
      } else {
        isWalkIn = true;
        state.walkInSeq = Math.min(MAX_SEQ, state.walkInSeq + 1);
        customerName = `Walk-in #${state.walkInSeq}`;
      }
    } else {
      const existing = state.customers.find((c) => c.toLowerCase() === rawName.toLowerCase());
      if (existing) customerName = existing;
      else {
        state.customers.push(customerName);
        state.customers = Array.from(new Set(state.customers)).sort((a, b) => a.localeCompare(b)).slice(0, 1000);
      }
    }

    const nowIso = new Date().toISOString();
    const isEdit = Boolean(draft.editingInvoiceId);
    let invoiceNo = draft.editingInvoiceNo;
    if (!isEdit) {
      state.invoiceSeq = Math.min(MAX_SEQ, state.invoiceSeq + 1);
      invoiceNo = formatInvoiceNumber(state.invoiceSeq);
    }

    const invoice = {
      id: isEdit ? draft.editingInvoiceId : generateId('inv'),
      ownerId: user.uid,
      invoiceNo,
      customer: customerName,
      isWalkIn,
      createdAt: isEdit && draft.editingInvoiceCreatedAt ? draft.editingInvoiceCreatedAt : nowIso,
      updatedAt: isEdit ? nowIso : '',
      items: draft.items.map((item) => ({
        id: String(item.id),
        name: String(item.name).slice(0, 60),
        price: Number(item.price),
        qty: Number(item.qty),
        total: Number(item.total),
      })),
      ...totals,
    };

    await persistInvoiceAndSettings(user.uid, invoice, buildSettingsPayload());
    draft = createEmptyDraft();
    resetEntryFields();
    $('saveModal').hidden = true;
    $('customerSuggestions').hidden = true;
    renderBill(false);
    vibrate([18, 30, 18]);

    if (mode === 'preview') {
      openPreviewModal(invoice, settings.defaultPrintFormat || 'thermal-58');
      showToast(`Saved ${invoice.invoiceNo}`);
    } else if (mode === 'share') {
      const res = await shareInvoicePdf(invoice, settings.defaultPrintFormat || 'a4', { quiet: true });
      if (res.ok && res.method === 'download') {
        showToast(`Saved ${invoice.invoiceNo} & downloaded PDF`);
      } else if (res.needsGesture) {
        openPreviewModal(invoice, settings.defaultPrintFormat || 'a4');
        showToast(`Saved ${invoice.invoiceNo} — tap "Share PDF" to send`);
      } else if (res.error) {
        showToast(`Saved ${invoice.invoiceNo}. ${res.error}`);
      } else {
        showToast(`Saved ${invoice.invoiceNo}`);
      }
    } else {
      showToast(`Saved ${invoice.invoiceNo}`);
    }
  } catch {
    showToast('Could not save invoice. Check connection and try again.', { duration: 4500 });
  } finally {
    setTimeout(() => { isSaving = false; }, 350);
  }
}

async function shareInvoicePdf(invoice, fmt, opts = {}) {
  const targetFmt = ['thermal-58', 'thermal-80', 'a4'].includes(fmt)
    ? fmt
    : (settings.defaultPrintFormat || 'a4');
  const { blob, filename } = createInvoicePdfBlob(invoice, settings, targetFmt);
  const res = await sharePdfFile(blob, filename, invoice.invoiceNo || 'Invoice PDF');
  if (!opts.quiet) {
    if (res.ok && res.method === 'download') {
      showToast(`Downloaded ${filename}`);
    } else if (res.needsGesture) {
      openPreviewModal(invoice, targetFmt);
      showToast('Tap "Share PDF" to send the PDF');
    } else if (res.error) {
      showToast(res.error);
    }
  }
  return res;
}

// ---------- Invoice Preview / PDF Modal ----------
function openPreviewModal(invoice, fmt) {
  previewTargetInvoice = invoice;
  previewFormat = ['thermal-58', 'thermal-80', 'a4'].includes(fmt) ? fmt : (settings.defaultPrintFormat || 'thermal-58');
  $('previewModalTitle').textContent = `Invoice ${invoice.invoiceNo || ''}`;
  document.querySelectorAll('#previewFormatControl .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.fmt === previewFormat));
  $('previewPaper').innerHTML = renderReceiptHtml(invoice, settings, previewFormat);
  $('previewModal').hidden = false;
}

// ---------- Udhaar Payment Collection ----------
function openPaymentModal(inv) {
  paymentTargetInvoice = inv;
  $('paymentInvoiceMeta').textContent = `${inv.invoiceNo} · ${inv.customer} — Balance Due: ${formatINR(inv.balanceDue)}`;
  $('payAmount').value = Number(inv.balanceDue).toFixed(2);
  $('payMethod').value = 'cash';
  $('payNote').value = '';
  $('paymentModal').hidden = false;
  $('payAmount').focus();
}

async function submitPayment() {
  if (!paymentTargetInvoice) return;
  const user = await ensureSignedIn();
  if (!user) return;
  const inv = paymentTargetInvoice;
  const amt = Math.round((Number($('payAmount').value) || 0) * 100) / 100;
  if (amt <= 0 || amt > Number(inv.balanceDue) + 0.01) {
    showToast(`Enter an amount between ₹0.01 and ${formatINR(inv.balanceDue)}.`);
    return;
  }

  const nowIso = new Date().toISOString();
  const newPaid = Math.min(Number(inv.total), Math.round((Number(inv.amountPaid || 0) + amt) * 100) / 100);
  const newDue = Math.max(0, Math.round((Number(inv.total) - newPaid) * 100) / 100);
  const newStatus = newDue <= 0.01 ? 'paid' : newPaid > 0 ? 'partial' : 'unpaid';

  const payment = {
    id: generateId('pay'),
    ownerId: user.uid,
    invoiceId: inv.id,
    invoiceNo: inv.invoiceNo,
    customer: inv.customer,
    amount: Math.min(Number(inv.balanceDue), amt),
    method: $('payMethod').value,
    note: $('payNote').value.trim().slice(0, 120),
    createdAt: nowIso,
  };

  const updatedInvoice = {
    ...inv,
    amountPaid: newDue <= 0.01 ? Number(inv.total) : newPaid,
    balanceDue: newDue <= 0.01 ? 0 : newDue,
    paymentStatus: newStatus,
    updatedAt: nowIso,
  };

  try {
    await recordInvoicePayment(user.uid, payment, updatedInvoice);
    $('paymentModal').hidden = true;
    paymentTargetInvoice = null;
    showToast(`Recorded ${formatINR(payment.amount)} payment`);
  } catch {
    showToast('Could not record payment.');
  }
}

// ---------- Invoices View ----------
function loadInvoiceForEdit(inv) {
  const start = () => {
    draft = {
      items: (inv.items || []).map((it) => ({ ...it, id: it.id || generateId('it') })),
      editingInvoiceId: inv.id,
      editingInvoiceNo: inv.invoiceNo,
      editingInvoiceCreatedAt: inv.createdAt,
      editingCustomer: inv.customer,
      editingIsWalkIn: Boolean(inv.isWalkIn),
      discountType: inv.discountType || 'flat',
      discountValue: Number(inv.discountValue) || 0,
      gstPercent: Number(inv.gstPercent) || 0,
      carriageCharge: Number(inv.carriageCharge) || 0,
      paymentStatus: inv.paymentStatus || 'paid',
      amountPaid: Number(inv.amountPaid ?? inv.total ?? 0),
    };
    resetEntryFields();
    renderBill(false);
    switchView('bill');
  };
  if (draft.items.length > 0 && draft.editingInvoiceId !== inv.id) {
    openConfirm({
      title: 'Replace current bill?',
      message: `Opening ${inv.invoiceNo} replaces your unsaved items.`,
      confirmLabel: 'Open Bill',
      onConfirm: start,
    });
  } else start();
}

function buildInvoiceCard(inv) {
  const card = document.createElement('div');
  card.className = 'hist-card';
  const dt = formatDateTime(inv.createdAt);
  const status = inv.balanceDue > 0 ? (inv.amountPaid > 0 ? 'partial' : 'unpaid') : 'paid';
  const badgeLabel = status === 'paid' ? 'Paid' : status === 'partial' ? 'Partial' : 'Unpaid';

  const top = document.createElement('div');
  top.className = 'hist-top';
  top.innerHTML = `
    <div style="min-width:0;">
      <div class="hist-title">
        <span>${escapeHtml(inv.customer || 'Walk-in')}</span>
        <span class="badge badge-${status}">${badgeLabel}</span>
        ${inv.isWalkIn ? '<span class="badge badge-info">Walk-in</span>' : ''}
      </div>
      <div class="hist-sub">${escapeHtml(inv.invoiceNo || '')} · ${escapeHtml(dt.date)} ${escapeHtml(dt.time)} · ${(inv.items || []).length} items</div>
    </div>
    <div class="hist-amount tabular">
      <strong>${formatINR(inv.total)}</strong>
      ${inv.balanceDue > 0 ? `<small>Due ${formatINR(inv.balanceDue)}</small>` : ''}
    </div>
  `;
  top.onclick = () => openPreviewModal(inv);

  const btns = document.createElement('div');
  btns.className = 'hist-btns';
  const add = (lbl, cls, fn) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn btn-sm ${cls}`;
    b.textContent = lbl;
    b.onclick = fn;
    btns.appendChild(b);
  };
  add('View / PDF', 'btn-secondary', () => openPreviewModal(inv));
  add('Edit', 'btn-secondary', () => loadInvoiceForEdit(inv));
  add('Share PDF', 'btn-secondary', () => shareInvoicePdf(inv, settings.defaultPrintFormat || 'a4'));
  if (inv.balanceDue > 0) add('Collect', 'btn-primary', () => openPaymentModal(inv));
  add('Delete', 'btn-ghost danger-text', () => {
    openConfirm({
      title: 'Delete invoice?',
      message: `Permanently delete ${inv.invoiceNo} (${formatINR(inv.total)})?`,
      confirmLabel: 'Delete',
      onConfirm: async () => {
        try {
          await removeInvoice(inv.id);
          if (draft.editingInvoiceId === inv.id) { draft = createEmptyDraft(); renderBill(false); }
          showToast('Invoice deleted');
        } catch { showToast('Could not delete invoice.'); }
      },
    });
  });

  card.appendChild(top);
  card.appendChild(btns);
  return card;
}

function renderInvoicesView() {
  const box = $('invoicesList');
  box.innerHTML = '';
  if (!currentUser) {
    box.innerHTML = `<div class="empty-state"><p class="empty-title">Sign in to view invoices</p><p class="empty-sub">Access saved bills, PDF previews, and payment history from any device.</p><button type="button" class="btn btn-primary" id="invSignInBtn" style="margin-top:12px;">Sign in with Google</button></div>`;
    $('invSignInBtn')?.addEventListener('click', ensureSignedIn);
    return;
  }

  const q = $('invoiceSearch').value.trim().toLowerCase();
  const list = state.invoices.filter((inv) => {
    const st = inv.balanceDue > 0 ? (inv.amountPaid > 0 ? 'partial' : 'unpaid') : 'paid';
    if (invoiceStatusFilter !== 'all' && st !== invoiceStatusFilter) return false;
    if (!q) return true;
    const dt = formatDateTime(inv.createdAt);
    return (inv.customer || '').toLowerCase().includes(q) || (inv.invoiceNo || '').toLowerCase().includes(q) || dt.date.toLowerCase().includes(q);
  });

  if (list.length === 0) {
    box.innerHTML = `<div class="empty-state"><p class="empty-title">No matching invoices</p><p class="empty-sub">Save a bill from the New Bill tab to see it here.</p></div>`;
    return;
  }
  const frag = document.createDocumentFragment();
  list.forEach((inv) => frag.appendChild(buildInvoiceCard(inv)));
  box.appendChild(frag);
}

// ---------- Customer Ledger View ----------
function getCustomerKey(inv) { return inv.isWalkIn ? '__WALKIN__' : (inv.customer || 'Unnamed'); }
function getCustomerLabel(key) { return key === '__WALKIN__' ? 'Walk-in Customers' : key; }

function renderLedgerView() {
  const box = $('ledgerContent');
  box.innerHTML = '';

  if (!currentUser) {
    $('ledgerToolbar').hidden = true;
    box.innerHTML = `<div class="empty-state"><p class="empty-title">Sign in to view customer ledger</p><p class="empty-sub">Track Udhaar balances, collect partial payments, and send reminders.</p><button type="button" class="btn btn-primary" id="ledSignInBtn" style="margin-top:12px;">Sign in with Google</button></div>`;
    $('ledSignInBtn')?.addEventListener('click', ensureSignedIn);
    return;
  }

  if (selectedLedgerKey) {
    $('ledgerToolbar').hidden = true;
    const custBills = state.invoices.filter((inv) => getCustomerKey(inv) === selectedLedgerKey);
    const label = getCustomerLabel(selectedLedgerKey);
    const totalBilled = custBills.reduce((s, x) => s + (Number(x.total) || 0), 0);
    const totalDue = custBills.reduce((s, x) => s + (Number(x.balanceDue) || 0), 0);
    const billIds = new Set(custBills.map((x) => x.id));
    const custPayments = payments.filter((p) => billIds.has(p.invoiceId));

    const backBar = document.createElement('div');
    backBar.className = 'ledger-backbar';
    backBar.innerHTML = `
      <div class="ledger-backbar-left">
        <button type="button" class="btn btn-secondary btn-sm" id="ledBackBtn">← All</button>
        <strong>${escapeHtml(label)}</strong>
      </div>
      <div style="display:flex;gap:6px;align-items:center;">
        ${custBills.length > 0 ? `<button type="button" class="btn btn-secondary btn-sm" id="ledRemindBtn">Statement PDF</button>` : ''}
      </div>
    `;
    box.appendChild(backBar);
    $('ledBackBtn').onclick = () => { selectedLedgerKey = null; renderLedgerView(); };
    $('ledRemindBtn')?.addEventListener('click', async () => {
      const { blob, filename } = createLedgerStatementPdfBlob(label, custBills, custPayments, settings);
      const res = await sharePdfFile(blob, filename, `${label} Statement`);
      if (res.ok && res.method === 'download') {
        showToast(`Downloaded ${filename}`);
      } else if (res.needsGesture || res.error) {
        downloadPdf(blob, filename);
        showToast(`Downloaded ${filename}`);
      }
    });

    const kpis = document.createElement('div');
    kpis.className = 'stats-grid tabular';
    kpis.innerHTML = `
      <div class="stat-card"><div class="stat-label">Total Billed</div><div class="stat-val">${formatINR(totalBilled)}</div></div>
      <div class="stat-card"><div class="stat-label">Total Collected</div><div class="stat-val accent">${formatINR(totalBilled - totalDue)}</div></div>
      <div class="stat-card"><div class="stat-label">Pending Udhaar</div><div class="stat-val due">${formatINR(totalDue)}</div></div>
      <div class="stat-card"><div class="stat-label">Bills</div><div class="stat-val">${custBills.length}</div></div>
    `;
    box.appendChild(kpis);

    const bTitle = document.createElement('div');
    bTitle.className = 'ledger-section-title';
    bTitle.textContent = 'Invoices';
    box.appendChild(bTitle);
    custBills.forEach((inv) => box.appendChild(buildInvoiceCard(inv)));

    if (custPayments.length > 0) {
      const pTitle = document.createElement('div');
      pTitle.className = 'ledger-section-title';
      pTitle.textContent = 'Collected Payments';
      box.appendChild(pTitle);
      custPayments.forEach((pay) => {
        const dt = formatDateTime(pay.createdAt);
        const row = document.createElement('div');
        row.className = 'hist-card';
        row.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <div>
              <div class="hist-title">${escapeHtml(pay.invoiceNo)} <span class="badge badge-paid">${escapeHtml(pay.method)}</span></div>
              <div class="hist-sub">${escapeHtml(dt.date)} ${escapeHtml(dt.time)}${pay.note ? ` · ${escapeHtml(pay.note)}` : ''}</div>
            </div>
            <strong class="tabular" style="color:var(--accent);">+${formatINR(pay.amount)}</strong>
          </div>`;
        box.appendChild(row);
      });
    }
    return;
  }

  $('ledgerToolbar').hidden = false;
  const map = new Map();
  state.invoices.forEach((inv) => {
    const k = getCustomerKey(inv);
    if (!map.has(k)) map.set(k, { key: k, label: getCustomerLabel(k), isWalkIn: k === '__WALKIN__', count: 0, billed: 0, due: 0, lastTs: 0 });
    const g = map.get(k);
    g.count += 1;
    g.billed += Number(inv.total) || 0;
    g.due += Number(inv.balanceDue) || 0;
    const ts = new Date(inv.createdAt).getTime() || 0;
    if (ts > g.lastTs) g.lastTs = ts;
  });

  const q = $('ledgerSearch').value.trim().toLowerCase();
  const list = Array.from(map.values())
    .filter((g) => (ledgerFilter === 'all' || g.due > 0) && (!q || g.label.toLowerCase().includes(q)))
    .sort((a, b) => b.due - a.due || b.lastTs - a.lastTs);

  if (list.length === 0) {
    box.innerHTML = `<div class="empty-state"><p class="empty-title">No customers found</p><p class="empty-sub">Save invoices with customer names to build your ledger automatically.</p></div>`;
    return;
  }

  list.forEach((g) => {
    const card = document.createElement('div');
    card.className = 'hist-card';
    const dt = formatDateTime(g.lastTs ? new Date(g.lastTs).toISOString() : '');
    const top = document.createElement('div');
    top.className = 'hist-top';
    top.innerHTML = `
      <div>
        <div class="hist-title">${escapeHtml(g.label)} ${g.isWalkIn ? '<span class="badge badge-info">Grouped</span>' : ''}</div>
        <div class="hist-sub">${g.count} bill(s) · Last: ${escapeHtml(dt.date || '—')}</div>
      </div>
      <div class="hist-amount tabular">
        <strong>${formatINR(g.billed)}</strong>
        ${g.due > 0 ? `<small>Due ${formatINR(g.due)}</small>` : `<small style="color:var(--accent);">Settled</small>`}
      </div>`;
    top.onclick = () => { selectedLedgerKey = g.key; renderLedgerView(); };
    card.appendChild(top);
    box.appendChild(card);
  });
}

// ---------- Reports & Analytics View ----------
function renderReportsView() {
  const box = $('reportsContent');
  if (!currentUser) {
    box.innerHTML = `<div class="empty-state"><p class="empty-title">Sign in to view sales reports</p><p class="empty-sub">Charts and daily/monthly summaries appear automatically once you save bills.</p><button type="button" class="btn btn-primary" id="repSignInBtn" style="margin-top:12px;">Sign in with Google</button></div>`;
    $('repSignInBtn')?.addEventListener('click', ensureSignedIn);
    return;
  }

  const now = new Date();
  let today = 0, month = 0, total = 0, due = 0, paidCount = 0, partialCount = 0, unpaidCount = 0;
  const itemAgg = new Map();

  // Last 7 days buckets
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    d.setDate(now.getDate() - i);
    days.push({
      dateKey: `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`,
      shortLabel: d.toLocaleDateString('en-IN', { weekday: 'short' }),
      label: d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }),
      total: 0, count: 0, isToday: i === 0,
    });
  }
  const dayMap = new Map(days.map((d) => [d.dateKey, d]));

  state.invoices.forEach((inv) => {
    const t = Number(inv.total) || 0;
    const d = Number(inv.balanceDue) || 0;
    total += t;
    due += d;
    if (d <= 0) paidCount++; else if (inv.amountPaid > 0) partialCount++; else unpaidCount++;
    if (isSameLocalDay(inv.createdAt, now)) today += t;
    if (isSameLocalMonth(inv.createdAt, now)) month += t;

    const dt = new Date(inv.createdAt);
    if (!Number.isNaN(dt.getTime())) {
      const k = `${dt.getFullYear()}-${dt.getMonth()}-${dt.getDate()}`;
      if (dayMap.has(k)) { dayMap.get(k).total += t; dayMap.get(k).count += 1; }
    }

    let lastNamedItem = 'Unnamed';
    (inv.items || []).forEach((it) => {
      const raw = (it.name || '').trim();
      const nm = raw && raw !== '=' ? raw : lastNamedItem;
      if (raw && raw !== '=') lastNamedItem = raw;
      if (!itemAgg.has(nm)) itemAgg.set(nm, { name: nm, qty: 0, rev: 0 });
      const rec = itemAgg.get(nm);
      rec.qty += Number(it.qty) || 0;
      rec.rev += Number(it.total) || 0;
    });
  });

  const topItems = Array.from(itemAgg.values()).sort((a, b) => b.rev - a.rev).slice(0, 6);

  box.innerHTML = `
    <div class="stats-grid tabular">
      <div class="stat-card"><div class="stat-label">Today</div><div class="stat-val accent">${formatINR(today)}</div><div class="stat-sub">${days[6].count} bill(s)</div></div>
      <div class="stat-card"><div class="stat-label">This Month</div><div class="stat-val">${formatINR(month)}</div></div>
      <div class="stat-card"><div class="stat-label">All-Time Sales</div><div class="stat-val">${formatINR(total)}</div><div class="stat-sub">${state.invoices.length} bill(s)</div></div>
      <div class="stat-card"><div class="stat-label">Pending Udhaar</div><div class="stat-val due">${formatINR(due)}</div><div class="stat-sub">${partialCount + unpaidCount} open</div></div>
    </div>

    <div class="charts-grid">
      <div class="chart-box">
        <h3 class="chart-title">Last 7 Days Sales</h3>
        ${renderSalesBarChartSvg(days)}
      </div>
      <div class="chart-box">
        <h3 class="chart-title">Payment Status</h3>
        <div class="donut-wrap">
          ${renderPaymentDonutSvg(paidCount, partialCount, unpaidCount)}
          <div class="legend-list tabular">
            <div class="legend-row"><span class="legend-dot" style="background:var(--accent)"></span><span>Paid: <strong>${paidCount}</strong></span></div>
            <div class="legend-row"><span class="legend-dot" style="background:var(--warning)"></span><span>Partial: <strong>${partialCount}</strong></span></div>
            <div class="legend-row"><span class="legend-dot" style="background:var(--danger)"></span><span>Unpaid: <strong>${unpaidCount}</strong></span></div>
          </div>
        </div>
      </div>
    </div>

    <div class="chart-box">
      <h3 class="chart-title">Top Selling Items</h3>
      ${topItems.length === 0
        ? '<p class="card-copy">Save invoices to see top items ranked by revenue.</p>'
        : topItems.map((it) => `
          <div class="top-item-row tabular">
            <span style="font-weight:600;">${escapeHtml(it.name)}</span>
            <span style="color:var(--text-muted);">${formatQty(it.qty)} sold · <strong style="color:var(--text);">${formatINR(it.rev)}</strong></span>
          </div>`).join('')}
    </div>
  `;
}

// ---------- Safe Quick Preference Sync (Preserves ALL Remote Profile Fields) ----------
async function syncQuickPreference(patch) {
  settings = { ...settings, ...patch };
  applySettingsToUI();
  if (!currentUser) return;
  try {
    const remote = await fetchShopSettings(currentUser.uid);
    if (remote) {
      mergeRemoteSettingsProfile(remote, false);
      settings = { ...settings, ...patch };
      applySettingsToUI();
    }
    await persistShopSettings(currentUser.uid, buildSettingsPayload());
  } catch {}
}

// ---------- Wire Events ----------
function initEvents() {
  document.body.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.key, .icon-btn, .num-display, .btn, .seg-btn, .chip, .nav-item, .bnav-item, .quick-chip')) {
      playClick();
      vibrate(8);
    }
  });

  // Nav buttons
  document.querySelectorAll('#sideNav .nav-item, #bottomNav .bnav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.view === 'ledger') selectedLedgerKey = null;
      switchView(btn.dataset.view);
    });
  });
  $('mobileSettingsBtn').addEventListener('click', () => switchView('settings'));

  // PWA Install events
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    syncInstallButtons();
    if (!isStandaloneMode()) $('installBanner').hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    $('installBanner').hidden = true;
    syncInstallButtons();
    showToast('QuickBill installed!');
  });
  ['installBtnSide', 'installBtnTop', 'installBannerBtn', 'settingsInstallBtn'].forEach((id) => {
    $(id).addEventListener('click', triggerInstall);
  });
  $('dismissInstallBannerBtn').addEventListener('click', () => { $('installBanner').hidden = true; });
  window.addEventListener('online', updateOnlineStatus);
  window.addEventListener('offline', updateOnlineStatus);

  // Auth buttons
  const onAuthClick = async () => {
    if (currentUser) {
      openConfirm({
        title: 'Sign out?',
        message: `Sign out from ${currentUser.email || 'your account'}? Your saved data stays safe in your account.`,
        confirmLabel: 'Sign out',
        onConfirm: async () => { await signOutUser(); showToast('Signed out'); },
      });
    } else await ensureSignedIn();
  };
  $('authBtn').addEventListener('click', onAuthClick);
  $('authBtnSide').addEventListener('click', onAuthClick);
  if (isEmbeddedIframe()) $('openInBrowserLink').href = getStandaloneBrowserUrl();

  // Keypad
  document.querySelectorAll('.key[data-num]').forEach((btn) => btn.addEventListener('click', () => handleDigit(btn.dataset.num)));
  $('priceBox').addEventListener('click', () => setActiveField('price'));
  $('qtyBox').addEventListener('click', () => setActiveField('qty'));
  $('enterBtn').addEventListener('click', handleEnter);
  $('saveBtn').addEventListener('click', openSaveModal);

  let delT = null, delI = null;
  const stopDel = () => { clearTimeout(delT); clearInterval(delI); };
  $('backspaceBtn').addEventListener('pointerdown', (e) => {
    e.preventDefault(); handleBackspace();
    delT = setTimeout(() => { delI = setInterval(() => { handleBackspace(); playClick(); }, 85); }, 360);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => $('backspaceBtn').addEventListener(ev, stopDel));

  $('cancelItemEditBtn').addEventListener('click', () => { resetEntryFields(); renderBill(false); });
  $('deleteItemBtn').addEventListener('click', () => { if (editingItemId) deleteItemById(editingItemId); });
  $('cancelBillEditBtn').addEventListener('click', () => {
    openConfirm({
      title: 'Discard edits?',
      message: 'Exit editing this saved bill without saving changes?',
      confirmLabel: 'Discard',
      onConfirm: () => { draft = createEmptyDraft(); resetEntryFields(); renderBill(false); },
    });
  });
  $('clearBtn').addEventListener('click', () => {
    if (draft.items.length === 0 && !draft.editingInvoiceId) return;
    openConfirm({
      title: 'Clear bill?',
      message: 'Remove all items from the current bill?',
      confirmLabel: 'Clear',
      onConfirm: () => { draft = createEmptyDraft(); resetEntryFields(); renderBill(false); showToast('Bill cleared'); },
    });
  });

  // Checkout modal
  $('modalCustomerName').addEventListener('input', renderCustomerSuggestions);
  $('modalCustomerName').addEventListener('focus', renderCustomerSuggestions);
  ['modalDiscountValue', 'modalCarriageCharge', 'modalAmountPaid'].forEach((id) => {
    $(id).addEventListener('input', updateCheckoutPreview);
    $(id).addEventListener('blur', () => {
      const v = parseFloat($(id).value);
      if ($(id).value !== '' && (!Number.isFinite(v) || v < 0)) { $(id).value = '0'; updateCheckoutPreview(); }
    });
  });
  $('modalGstPercent').addEventListener('change', updateCheckoutPreview);
  document.querySelectorAll('[data-disc-type]').forEach((b) => b.addEventListener('click', () => setDiscountType(b.dataset.discType)));
  document.querySelectorAll('#paymentStatusControl .seg-btn').forEach((b) => b.addEventListener('click', () => setPaymentStatus(b.dataset.status)));
  $('saveOnlyBtn').addEventListener('click', () => executeSave('save'));
  $('savePreviewBtn').addEventListener('click', () => executeSave('preview'));
  $('saveShareBtn').addEventListener('click', () => executeSave('share'));

  // Products
  $('addProductBtn').addEventListener('click', () => openProductModal(null));
  $('saveProductBtn').addEventListener('click', saveProductFromModal);
  $('productSearch').addEventListener('input', renderProductsView);

  // Invoices
  $('invoiceSearch').addEventListener('input', renderInvoicesView);
  document.querySelectorAll('#invoiceStatusChips .chip').forEach((c) => {
    c.addEventListener('click', () => {
      invoiceStatusFilter = c.dataset.filter;
      document.querySelectorAll('#invoiceStatusChips .chip').forEach((x) => x.classList.toggle('active', x === c));
      renderInvoicesView();
    });
  });

  // Ledger
  $('ledgerSearch').addEventListener('input', renderLedgerView);
  document.querySelectorAll('#ledgerFilterChips .chip').forEach((c) => {
    c.addEventListener('click', () => {
      ledgerFilter = c.dataset.ledgerFilter;
      document.querySelectorAll('#ledgerFilterChips .chip').forEach((x) => x.classList.toggle('active', x === c));
      renderLedgerView();
    });
  });

  // Payment modal
  $('submitPaymentBtn').addEventListener('click', submitPayment);

  // Preview modal
  document.querySelectorAll('#previewFormatControl .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      if (!previewTargetInvoice) return;
      previewFormat = b.dataset.fmt;
      document.querySelectorAll('#previewFormatControl .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      $('previewPaper').innerHTML = renderReceiptHtml(previewTargetInvoice, settings, previewFormat);
    });
  });
  $('previewPrintBtn').addEventListener('click', () => { if (previewTargetInvoice) printInvoice(previewTargetInvoice, settings, previewFormat); });
  $('previewDownloadBtn').addEventListener('click', () => {
    if (!previewTargetInvoice) return;
    const { blob, filename } = createInvoicePdfBlob(previewTargetInvoice, settings, previewFormat);
    downloadPdf(blob, filename);
    showToast(`Downloaded ${filename}`);
  });
  $('previewShareBtn').addEventListener('click', () => {
    if (!previewTargetInvoice) return;
    shareInvoicePdf(previewTargetInvoice, previewFormat);
  });

  // Settings
  document.querySelectorAll('#themeControl .seg-btn').forEach((b) => b.addEventListener('click', () => syncQuickPreference({ theme: b.dataset.theme })));
  document.querySelectorAll('#motionControl .seg-btn').forEach((b) => b.addEventListener('click', () => syncQuickPreference({ motion: b.dataset.motion })));
  $('soundToggle').addEventListener('change', (e) => syncQuickPreference({ sound: e.target.checked }));
  $('vibrateToggle').addEventListener('change', (e) => syncQuickPreference({ vibrate: e.target.checked }));
  $('saveSettingsBtn').addEventListener('click', async () => {
    const patch = {
      shopName: $('setShopName').value.trim().slice(0, 60) || 'QuickBill Shop',
      shopPhone: $('setShopPhone').value.trim().slice(0, 24),
      shopGstin: $('setShopGstin').value.trim().toUpperCase().slice(0, 20),
      shopAddress: $('setShopAddress').value.trim().slice(0, 120),
      defaultPrintFormat: $('setDefaultPrint').value,
      defaultGst: Number($('setDefaultGst').value) || 0,
    };
    settings = { ...settings, ...patch };
    applySettingsToUI();
    const user = await ensureSignedIn();
    if (!user) return;
    try {
      const remote = await fetchShopSettings(user.uid);
      mergeRemoteSettingsProfile(remote, true);
      await persistShopSettings(user.uid, buildSettingsPayload());
      showToast('Settings saved');
    } catch { showToast('Could not save settings.'); }
  });

  // Exports & Backup Restore
  const doJsonExport = () => {
    const stamp = new Date().toISOString().slice(0, 10);
    const payload = { ...buildBackupPayload(state, settings), products, payments };
    downloadTextFile(sanitizeFilename(`quickbill_backup_${stamp}`) + '.json', JSON.stringify(payload, null, 2), 'application/json');
    showToast('Backup JSON downloaded');
  };
  const doCsvExport = () => {
    if (state.invoices.length === 0) { showToast('No invoices to export yet.'); return; }
    const stamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(sanitizeFilename(`quickbill_invoices_${stamp}`) + '.csv', buildInvoicesCSV(state.invoices), 'text/csv;charset=utf-8');
    showToast('Invoices CSV downloaded');
  };
  ['exportJsonBtn', 'reportsExportJsonBtn'].forEach((id) => $(id).addEventListener('click', doJsonExport));
  ['exportCsvBtn', 'invoicesExportCsvBtn', 'reportsExportCsvBtn'].forEach((id) => $(id).addEventListener('click', doCsvExport));

  $('importJsonInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseBackupPayload(String(reader.result || ''));
      if (!parsed.ok) { showToast(parsed.error); return; }
      openConfirm({
        title: 'Restore backup?',
        message: `Upload ${parsed.state.invoices.length} invoice(s) to your account?`,
        confirmLabel: 'Restore',
        onConfirm: async () => {
          const user = await ensureSignedIn();
          if (!user) return;
          try {
            const remote = await fetchShopSettings(user.uid);
            mergeRemoteSettingsProfile(remote, false);
            state.invoiceSeq = Math.min(MAX_SEQ, Math.max(state.invoiceSeq, Math.floor(Number(parsed.state.invoiceSeq) || 0)));
            state.walkInSeq = Math.min(MAX_SEQ, Math.max(state.walkInSeq, Math.floor(Number(parsed.state.walkInSeq) || 0)));
            state.customers = Array.from(new Set([...state.customers, ...parsed.state.customers].map((c) => String(c).trim().slice(0, 60)).filter(Boolean))).slice(0, 1000);
            if (parsed.settings) { settings = { ...settings, ...parsed.settings }; applySettingsToUI(); }

            const nowIso = new Date().toISOString();
            const cleanInvoices = parsed.state.invoices.map((inv) => {
              const rawItems = Array.isArray(inv.items) ? inv.items.slice(0, 200) : [];
              const cleanItems = rawItems.map((it, idx) => {
                const price = Math.min(100000000, Number(it && it.price) || 0);
                const qty = Math.min(1000000, Number(it && it.qty) || 0);
                if (price <= 0 || qty <= 0) return null;
                return {
                  id: (typeof it.id === 'string' && it.id.trim() && !it.id.includes('/') ? it.id.trim() : generateId('it')).slice(0, 128),
                  name: (typeof it.name === 'string' && it.name.trim() ? it.name.trim() : `Item ${idx + 1}`).slice(0, 60),
                  price, qty, total: calculateLineTotal(price, qty),
                };
              }).filter(Boolean);
              if (cleanItems.length === 0) return null;
              const totals = calculateBillTotals(cleanItems, {
                discountType: inv.discountType === 'percent' ? 'percent' : 'flat',
                discountValue: inv.discountValue, gstPercent: inv.gstPercent,
                carriageCharge: inv.carriageCharge, paymentStatus: inv.paymentStatus, amountPaid: inv.amountPaid,
              });
              const safeId = typeof inv.id === 'string' && inv.id.trim() && !inv.id.includes('/') ? inv.id.trim().slice(0, 128) : generateId('inv');
              let invoiceNo = typeof inv.invoiceNo === 'string' ? inv.invoiceNo.trim() : '';
              if (!INV_NO_RE.test(invoiceNo)) {
                state.invoiceSeq = Math.min(MAX_SEQ, state.invoiceSeq + 1);
                invoiceNo = formatInvoiceNumber(state.invoiceSeq);
              } else {
                const num = parseInt(invoiceNo.slice(4), 10);
                if (Number.isFinite(num) && num <= MAX_SEQ && num > state.invoiceSeq) state.invoiceSeq = num;
              }
              return {
                id: safeId, ownerId: user.uid, invoiceNo,
                customer: (typeof inv.customer === 'string' && inv.customer.trim() ? inv.customer.trim() : 'Walk-in').slice(0, 80),
                isWalkIn: Boolean(inv.isWalkIn), items: cleanItems, ...totals,
                createdAt: typeof inv.createdAt === 'string' && ISO_UTC_RE.test(inv.createdAt) ? inv.createdAt : nowIso,
                updatedAt: typeof inv.updatedAt === 'string' && ISO_UTC_RE.test(inv.updatedAt) ? inv.updatedAt : nowIso,
              };
            }).filter(Boolean);
            if (cleanInvoices.length === 0) { showToast('No valid invoices in backup.'); return; }
            await restoreBackupToCloud(user.uid, cleanInvoices, buildSettingsPayload());
            showToast(`Restored ${cleanInvoices.length} invoice(s)`);
          } catch { showToast('Backup restore failed.'); }
        },
      });
    };
    reader.readAsText(file);
  });

  // Modals & Confirm
  $('confirmCancelBtn').addEventListener('click', closeConfirm);
  $('confirmYesBtn').addEventListener('click', () => { const fn = confirmAction; closeConfirm(); if (typeof fn === 'function') fn(); });
  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => { const m = $(b.dataset.close); if (m) m.hidden = true; }));
  ['saveModal', 'productModal', 'paymentModal', 'previewModal', 'iosInstallModal', 'confirmModal'].forEach((id) => {
    $(id).addEventListener('click', (e) => { if (e.target === $(id)) { if (id === 'confirmModal') closeConfirm(); else $(id).hidden = true; } });
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.autocomplete-wrap')) $('customerSuggestions').hidden = true; });
  $('toastActionBtn').addEventListener('click', () => { const fn = toastUndoAction; clearTimeout(toastTimer); $('toast').hidden = true; toastUndoAction = null; if (fn) fn(); });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    const modalOpen = ['saveModal', 'productModal', 'paymentModal', 'previewModal', 'iosInstallModal', 'confirmModal'].some((id) => !$(id).hidden);
    if (e.key === 'Escape') {
      if (!$('confirmModal').hidden) closeConfirm();
      else ['saveModal', 'productModal', 'paymentModal', 'previewModal', 'iosInstallModal'].forEach((id) => { $(id).hidden = true; });
      if (!modalOpen && editingItemId) { resetEntryFields(); renderBill(false); }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (!modalOpen && currentView === 'bill') openSaveModal(); return; }
    if (modalOpen || currentView !== 'bill') return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      if (e.key === 'Enter' && e.target === $('itemNameInput')) { e.preventDefault(); $('itemNameInput').blur(); setActiveField('price'); }
      return;
    }
    if (/^[0-9.]$/.test(e.key)) { e.preventDefault(); handleDigit(e.key); }
    else if (e.key === 'Backspace') { e.preventDefault(); handleBackspace(); }
    else if (e.key === 'Enter') { e.preventDefault(); handleEnter(); }
    else if (e.key === 'Tab') { e.preventDefault(); setActiveField(activeField === 'price' ? 'qty' : 'price'); }
  });
}

// ---------- Service Worker (Web only — APK bundles assets locally) ----------
if (!Capacitor.isNativePlatform() && 'serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
  }).catch(() => {});
}

// ---------- Boot ----------
const initialTab = new URLSearchParams(window.location.search).get('tab');
applySettingsToUI();
updateOnlineStatus();
syncInstallButtons();
updateInputDisplay();
renderBill(false);
initEvents();
switchView(VIEW_IDS.includes(initialTab) ? initialTab : 'bill');

subscribeAuth((user) => {
  currentUser = user || null;
  updateAuthUI();
  if (user) {
    $('authFallbackBanner').hidden = true;
    attachListeners(user);
  } else {
    detachListeners();
    state = createEmptyState();
    products = [];
    payments = [];
    settings = { ...DEFAULT_SETTINGS };
    selectedLedgerKey = null;
    applySettingsToUI();
    updateNavBadges();
    renderQuickProductStrip();
    switchView(currentView);
  }
});
