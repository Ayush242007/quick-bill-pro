# QuickBill Pro

Full-stack installable shop billing, product catalog, customer Udhaar ledger, sales analytics, and thermal/A4 PDF invoicing app — works on **Android (APK)**, **iPhone / iPad (Home Screen Web App)**, and **Desktop browsers**.

## Live App & Downloads

- **Android APK (one-click download from GitHub):** [Download `QuickBill.apk` (v3.5.0 · 6.4 MB)](https://github.com/Ayush242007/quick-bill-pro/raw/main/downloads/QuickBill.apk)
- **Android APK (browse file in repo):** [`downloads/QuickBill.apk`](downloads/QuickBill.apk)
- **Android APK (direct live download):** https://quickbill-pro-127194092598.asia-southeast1.run.app/download/QuickBill.apk
- **Web / iPhone App:** https://quickbill-pro-127194092598.asia-southeast1.run.app

## Key Features

- **Fast POS Keypad Billing:** Price/quantity keypad with `=` ditto mark support (leaving Item Name blank repeats the previous item as `=`, rolled up properly in Reports).
- **Real Vector PDF Sharing (no plain-text bills):** Generates crisp offline vector PDFs for **58mm**, **80mm** (dynamic height), **A4 Invoices**, and **A4 Customer Statements** via `jsPDF` + `jspdf-autotable`.
  - Native file sharing on **Android APK** (`@capacitor/filesystem` + `@capacitor/share`).
  - Native PDF file sharing on **iOS Safari** (`navigator.share({ files })`, with one-tap Preview fallback when needed).
  - Direct `.pdf` download on desktop browsers.
- **Product Catalog:** Quick-add chip strip right inside New Bill plus full product CRUD (rate, unit, category, SKU, GST %, stock).
- **Customer Udhaar Ledger:** Track billed/collected/due balances, record partial or full payments (`cash`, `upi`, `card`, `bank`), and share A4 Statement PDFs.
- **Sales Reports:** Daily/monthly KPIs and inline SVG bar & donut charts.
- **Exact Math & Validation:** Integer-scaled arithmetic, monotonic invoice numbers (`INV-0001`, …), safe filename/HTML escaping, swipe-to-delete with Undo, and JSON/CSV backup & restore.
- **Mobile & iOS Polish:**
  - `16px` inputs prevent iOS Safari auto-zoom.
  - Standalone PWA viewport fix removes the iOS Home Screen bottom gap.
  - Dark & light themes with versioned Service Worker (`public/sw.js`).
- **Cloud Sync:** Google Sign-In and owner-scoped Firestore storage (`firestore.rules` audited).

## Project Structure

```text
quick-bill-pro/
├── index.html                 # Semantic HTML shell & modals
├── styles.css                 # Theme tokens, responsive POS shell, iOS PWA fixes
├── app.js                     # State, views, checkout, ledger, PDF share wiring
├── pdf.js                     # Offline vector PDF generator & file share engine
├── print.js                   # HTML receipt preview & browser/AirPrint printing
├── charts.js                  # Inline SVG sales & payment charts
├── firebase.js                # Auth, Firestore real-time sync & atomic writes
├── firestore.rules            # Owner-scoped security rules
├── storage.js                 # Backup JSON / CSV export & draft helpers
├── utils.js                   # Currency/qty math, validation, formatting
├── server.js                  # Express production server + /download/QuickBill.apk
├── public/                    # manifest.json, sw.js, PWA icons
├── android/                   # Capacitor 7 Android project (com.quickbill.pro)
└── tests/utils.test.mjs       # Unit tests
```

## Build & Run Locally

```bash
# Install dependencies
npm install

# Run unit tests (Node 22+)
node --test tests/utils.test.mjs

# Build production web bundle
npm run build

# Start production Express server
npm start
```

## Rebuild Android APK

```bash
# Sync built web assets & plugins to Android
npm run build && npx cap sync android

# Build debug APK (requires JDK 17/21 + Android SDK)
cd android && ./gradlew assembleDebug --no-daemon
# Output: android/app/build/outputs/apk/debug/app-debug.apk
```

## Author

Crafted & owned by **Ayush Tarani** (`@ayushtarani`) — [github.com/Ayush242007](https://github.com/Ayush242007)

