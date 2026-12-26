import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distDir = path.join(__dirname, 'dist');

const app = express();

app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  next();
});

app.get('/healthz', (_req, res) => {
  res.status(200).json({ ok: true });
});

// Direct Android APK download endpoint
const apkPath = path.join(__dirname, 'downloads', 'QuickBill.apk');
app.get(['/download', '/download/QuickBill.apk', '/QuickBill.apk'], (_req, res) => {
  res.setHeader('Content-Type', 'application/vnd.android.package-archive');
  res.setHeader('Content-Disposition', 'attachment; filename="QuickBill.apk"');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(apkPath);
});

// Never cache the service worker itself
app.get('/sw.js', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.sendFile(path.join(distDir, 'sw.js'));
});

app.use('/assets', express.static(path.join(distDir, 'assets'), {
  maxAge: '1y',
  immutable: true,
  fallthrough: false,
}));

app.use(express.static(distDir, {
  maxAge: '1h',
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html') || filePath.endsWith('manifest.json')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    }
  },
}));

// Never return index.html for missing static assets (prevents wrong MIME type / broken CSS!)
app.get('/{*splat}', (req, res) => {
  if (/\.(css|js|mjs|json|png|jpg|jpeg|svg|ico|webp|woff2?|map|apk)$/i.test(req.path)) {
    res.status(404).type('text/plain').send('Not found');
    return;
  }
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.sendFile(path.join(distDir, 'index.html'));
});

// Express error handler so missing /assets/* cleanly returns 404 instead of 500/HTML
app.use((err, req, res, _next) => {
  if (req.path.startsWith('/assets/') && (err.status === 404 || err.statusCode === 404)) {
    res.status(404).type('text/plain').send('Asset not found');
    return;
  }
  res.status(err.status || 500).type('text/plain').send('Server error');
});

const port = Number(process.env.PORT) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.listen(port, host, () => {
  console.log(`QuickBill Pro running at http://localhost:${port}`);
});
