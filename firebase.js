/**
 * Firebase Web SDK initialization, Google Sign-In helper,
 * and structured Firestore CRUD for Invoices, Products, Payments, and ShopSettings.
 */

import { Capacitor } from '@capacitor/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  onAuthStateChanged,
  signInWithCredential,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getFirestore,
  onSnapshot,
  query,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import firebaseConfig from './firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

export function normalizeLocalhostForAuth() {
  if (Capacitor.isNativePlatform()) return false;
  const url = new URL(window.location.href);
  if (url.hostname === '127.0.0.1') {
    url.hostname = 'localhost';
    window.location.replace(url.toString());
    return true;
  }
  return false;
}

export function handleFirestoreError(error, operationType, path) {
  const u = auth.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u ? u.uid : null,
      email: u ? u.email : null,
      emailVerified: u ? u.emailVerified : null,
      isAnonymous: u ? u.isAnonymous : null,
      tenantId: u ? u.tenantId : null,
      providerInfo:
        u && Array.isArray(u.providerData)
          ? u.providerData.map((p) => ({ providerId: p.providerId, email: p.email }))
          : [],
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function isEmbeddedIframe() {
  if (Capacitor.isNativePlatform()) return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function getStandaloneBrowserUrl() {
  const url = new URL(window.location.href);
  if (url.hostname === '127.0.0.1') url.hostname = 'localhost';
  return url.toString();
}

const POPUP_FALLBACK_CODES = new Set([
  'auth/popup-blocked',
  'auth/popup-closed-by-user',
  'auth/cancelled-popup-request',
  'auth/unauthorized-domain',
]);

export async function signInWithGoogle() {
  if (normalizeLocalhostForAuth()) return { ok: false, redirecting: true };
  if (auth.currentUser) return { ok: true, user: auth.currentUser };

  // Native Android Google Sign-In via Capacitor plugin
  if (Capacitor.isNativePlatform()) {
    try {
      const result = await FirebaseAuthentication.signInWithGoogle();
      const idToken = result && result.credential && result.credential.idToken;
      if (!idToken) {
        return { ok: false, needsBrowserOpen: false, message: 'Google Sign-In did not return an ID token.' };
      }
      const credential = GoogleAuthProvider.credential(idToken);
      const userCred = await signInWithCredential(auth, credential);
      return { ok: true, user: userCred.user };
    } catch (err) {
      return {
        ok: false,
        needsBrowserOpen: false,
        code: (err && err.code) || '',
        message: (err && err.message) || 'Native Google Sign-In failed. Ensure your SHA-1 fingerprint is registered in Firebase.',
      };
    }
  }

  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const cred = await signInWithPopup(auth, provider);
    return { ok: true, user: cred.user };
  } catch (err) {
    const code = (err && err.code) || '';
    if (isEmbeddedIframe() || POPUP_FALLBACK_CODES.has(code)) {
      return {
        ok: false,
        needsBrowserOpen: true,
        code,
        message: 'Sign-in popup could not complete here. Open in a browser tab to sign in.',
      };
    }
    return {
      ok: false,
      needsBrowserOpen: false,
      code,
      message: (err && err.message) || 'Google Sign-In failed. Please try again.',
    };
  }
}

export async function signOutUser() {
  if (Capacitor.isNativePlatform()) {
    try { await FirebaseAuthentication.signOut(); } catch {}
  }
  await signOut(auth);
}

export function subscribeAuth(callback) {
  return onAuthStateChanged(auth, callback);
}

/** Subscribe to owner-scoped invoices. */
export function subscribeInvoices(ownerId, onData, onError) {
  const q = query(collection(db, 'invoices'), where('ownerId', '==', ownerId));
  return onSnapshot(
    q,
    (snapshot) => {
      const list = [];
      snapshot.forEach((snapDoc) => list.push({ ...snapDoc.data(), id: snapDoc.id }));
      list.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
      onData(list);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'invoices');
      } catch (wrapped) {
        if (onError) onError(wrapped);
      }
    }
  );
}

/** Subscribe to owner-scoped product catalog. */
export function subscribeProducts(ownerId, onData, onError) {
  const q = query(collection(db, 'products'), where('ownerId', '==', ownerId));
  return onSnapshot(
    q,
    (snapshot) => {
      const list = [];
      snapshot.forEach((snapDoc) => list.push({ ...snapDoc.data(), id: snapDoc.id }));
      list.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
      onData(list);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'products');
      } catch (wrapped) {
        if (onError) onError(wrapped);
      }
    }
  );
}

/** Subscribe to owner-scoped Udhaar payment records. */
export function subscribePayments(ownerId, onData, onError) {
  const q = query(collection(db, 'payments'), where('ownerId', '==', ownerId));
  return onSnapshot(
    q,
    (snapshot) => {
      const list = [];
      snapshot.forEach((snapDoc) => list.push({ ...snapDoc.data(), id: snapDoc.id }));
      list.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
      onData(list);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'payments');
      } catch (wrapped) {
        if (onError) onError(wrapped);
      }
    }
  );
}

export async function fetchShopSettings(ownerId) {
  const ref = doc(db, 'shopSettings', ownerId);
  try {
    const snap = await getDoc(ref);
    return snap.exists() ? snap.data() : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `shopSettings/${ownerId}`);
  }
}

export function subscribeShopSettings(ownerId, onData, onError) {
  const ref = doc(db, 'shopSettings', ownerId);
  return onSnapshot(
    ref,
    (snap) => onData(snap.exists() ? snap.data() : null),
    (err) => {
      try {
        handleFirestoreError(err, OperationType.GET, `shopSettings/${ownerId}`);
      } catch (wrapped) {
        if (onError) onError(wrapped);
      }
    }
  );
}

export async function persistInvoiceAndSettings(ownerId, invoice, settingsPayload) {
  const batch = writeBatch(db);
  batch.set(doc(db, 'invoices', invoice.id), { ...invoice, id: invoice.id, ownerId });
  batch.set(doc(db, 'shopSettings', ownerId), { ...settingsPayload, ownerId });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `invoices/${invoice.id}`);
  }
}

export async function persistInvoice(ownerId, invoice) {
  try {
    await setDoc(doc(db, 'invoices', invoice.id), { ...invoice, id: invoice.id, ownerId });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `invoices/${invoice.id}`);
  }
}

export async function removeInvoice(invoiceId) {
  try {
    await deleteDoc(doc(db, 'invoices', invoiceId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `invoices/${invoiceId}`);
  }
}

export async function persistProduct(ownerId, product) {
  try {
    await setDoc(doc(db, 'products', product.id), { ...product, id: product.id, ownerId });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `products/${product.id}`);
  }
}

export async function removeProduct(productId) {
  try {
    await deleteDoc(doc(db, 'products', productId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `products/${productId}`);
  }
}

/** Atomically record a payment entry and update the linked invoice balance. */
export async function recordInvoicePayment(ownerId, payment, updatedInvoice) {
  const batch = writeBatch(db);
  batch.set(doc(db, 'payments', payment.id), { ...payment, id: payment.id, ownerId });
  batch.set(doc(db, 'invoices', updatedInvoice.id), { ...updatedInvoice, id: updatedInvoice.id, ownerId });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `payments/${payment.id}`);
  }
}

export async function removePayment(paymentId) {
  try {
    await deleteDoc(doc(db, 'payments', paymentId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `payments/${paymentId}`);
  }
}

export async function persistShopSettings(ownerId, settingsPayload) {
  try {
    await setDoc(doc(db, 'shopSettings', ownerId), { ...settingsPayload, ownerId });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `shopSettings/${ownerId}`);
  }
}

export async function restoreBackupToCloud(ownerId, invoices, settingsPayload) {
  const CHUNK_SIZE = 400;
  try {
    for (let i = 0; i < invoices.length; i += CHUNK_SIZE) {
      const batch = writeBatch(db);
      const slice = invoices.slice(i, i + CHUNK_SIZE);
      const restoreTs = new Date().toISOString();
      slice.forEach((inv) => {
        batch.set(doc(db, 'invoices', inv.id), {
          ...inv,
          id: inv.id,
          ownerId,
          updatedAt: inv.updatedAt || restoreTs,
        });
      });
      await batch.commit();
    }
    await persistShopSettings(ownerId, settingsPayload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'invoices');
  }
}
