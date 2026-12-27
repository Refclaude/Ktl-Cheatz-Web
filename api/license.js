javascript
/**
 * File: api/license.js (Serverless Function untuk Vercel)
 * Terintegrasi penuh dengan:
 * 1. Webhook Otomatis Saweria (https://saweria.co/CukurukukAseli) -> Auto-Generate Key KTL-XXXX
 * 2. Lacak Pesanan & Sinkronisasi Storefront (index.html)
 * 3. Verifikasi & HWID Lock dari Launcher Android (KTL_Cheatz.sh)
 * 4. Reset HWID Mandiri & Kontrol Diskon/Reseller Owner
 */

import crypto from 'crypto';

const BIN_ID = process.env.JSONBIN_BIN_ID;
const API_KEY = process.env.JSONBIN_API_KEY;
const BIN_URL = BIN_ID ? `https://api.jsonbin.io/v3/b/${BIN_ID}` : null;

const PACKAGE_CATALOG = {
  '12h': { id: '12h', code: '12H', name: '12 Jam',  hours: 12,  basePrice: 10000 },
  '1d':  { id: '1d',  code: '1D',  name: '1 Hari',  hours: 24,  basePrice: 15000 },
  '3d':  { id: '3d',  code: '3D',  name: '3 Hari',  hours: 72,  basePrice: 40000 },
  '7d':  { id: '7d',  code: '7D',  name: '7 Hari',  hours: 168, basePrice: 45000 },
  '10d': { id: '10d', code: '10D', name: '10 Hari', hours: 240, basePrice: 100000 },
  '30d': { id: '30d', code: '30D', name: '30 Hari', hours: 720, basePrice: 250000 }
};

const PRICE_TO_PACKAGE = {
  10000:  PACKAGE_CATALOG['12h'],
  15000:  PACKAGE_CATALOG['1d'],
  40000:  PACKAGE_CATALOG['3d'],
  45000:  PACKAGE_CATALOG['7d'],
  80000:  PACKAGE_CATALOG['7d'],
  100000: PACKAGE_CATALOG['10d'],
  250000: PACKAGE_CATALOG['30d']
};

// Fallback penyimpanan memori jika JSONBin belum dikonfigurasi di Vercel Env
let fallbackDB = {
  pendingOrders: [],
  orders: [],
  discounts: { '12h': 10, '1d': 15, '3d': 15, '7d': 20, '10d': 20, '30d': 20 },
  resellers: {}
};

async function loadDB() {
  if (!BIN_URL || !API_KEY) return fallbackDB;
  try {
    const res = await fetch(BIN_URL, { headers: { 'X-Master-Key': API_KEY } });
    const json = await res.json();
    const rec = json.record || {};
    return {
      pendingOrders: Array.isArray(rec.pendingOrders) ? rec.pendingOrders : [],
      orders: Array.isArray(rec.orders) ? rec.orders : (Array.isArray(rec.keys) ? rec.keys : []),
      discounts: rec.discounts || fallbackDB.discounts,
      resellers: rec.resellers || {}
    };
  } catch (e) {
    return fallbackDB;
  }
}

async function saveDB(db) {
  fallbackDB = db;
  if (!BIN_URL || !API_KEY) return;
  try {
    await fetch(BIN_URL, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Master-Key': API_KEY },
      body: JSON.stringify(db)
    });
  } catch (e) {}
}

function generateLicenseKey(durationCode = '1D') {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const part = () => Array.from({ length: 4 }, () => chars[crypto.randomInt(0, chars.length)]).join('');
  return `KTL-${durationCode}-${part()}-${part()}`;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const { action } = req.query;
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const db = await loadDB();

  // 1. WEBHOOK OTOMATIS SAWERIA (POST langsung ke /api/license tanpa query param)
  if (req.method === 'POST' && (!action || action === 'webhook') && (body.type === 'donation' || body.amount_raw !== undefined)) {
    const amount = Number(body.amount_raw || 0);
    const rawMsg = (body.message || '').trim();
    const invoiceMatch = rawMsg.match(/INV-KTL[A-Z0-9]+/i);
    const invoiceCode = invoiceMatch ? invoiceMatch[0].toUpperCase() : ('INV-KTL' + Date.now().toString().slice(-6));

    // Cari sesi pre-order dari web berdasarkan kode invoice di kolom pesan Saweria
    const pendingIdx = db.pendingOrders.findIndex(p => p.invoice === invoiceCode);
    const pending = pendingIdx !== -1 ? db.pendingOrders[pendingIdx] : null;
    const matchedPkg = pending
      ? (PACKAGE_CATALOG[pending.packageId] || PRICE_TO_PACKAGE[amount] || PACKAGE_CATALOG['1d'])
      : (PRICE_TO_PACKAGE[amount] || PACKAGE_CATALOG['1d']);

    const licenseKey = generateLicenseKey(matchedPkg.code);
    const expiresAt = Date.now() + matchedPkg.hours * 3600 * 1000;

    const completedOrder = {
      invoice: invoiceCode,
      packageId: matchedPkg.id,
      packageName: pending ? pending.packageName : `Langganan KTL Cheatz (${matchedPkg.name})`,
      price: amount || matchedPkg.basePrice,
      whatsapp: pending ? pending.whatsapp : (body.donator_email || body.donator_name || 'Saweria Buyer'),
      userEmail: pending ? pending.userEmail : null,
      key: licenseKey,
      hwid: null,
      hours: matchedPkg.hours,
      expiresAt,
      status: 'SELESAI',
      active: true,
      createdAt: new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })
    };

    if (pendingIdx !== -1) db.pendingOrders.splice(pendingIdx, 1);
    db.orders.unshift(completedOrder);
    await saveDB(db);

    return res.status(200).json({ ok: true, status: 'KEY_CREATED', key: licenseKey, invoice: invoiceCode });
  }

  // 2. SIMPAN PRE-ORDER SAAT PEMBELI KLIK CHECKOUT KE SAWERIA
  if (req.method === 'POST' && action === 'create-order') {
    if (!body.invoice) return res.status(400).json({ ok: false, message: 'Invoice wajib diisi' });
    db.pendingOrders.unshift({
      invoice: body.invoice.toUpperCase(),
      packageId: body.packageId || '1d',
      packageName: body.packageName || 'Langganan KTL Cheatz',
      durationCode: body.durationCode || '1D',
      hours: Number(body.hours || 24),
      price: Number(body.price || 15000),
      whatsapp: body.whatsapp || '',
      userEmail: body.userEmail || null,
      createdAt: Date.now()
    });
    if (db.pendingOrders.length > 200) db.pendingOrders = db.pendingOrders.slice(0, 200);
    await saveDB(db);
    return res.status(200).json({ ok: true });
  }

  // 3. SINKRONISASI KATALOG & DISKON KE FRONTEND
  if (req.method === 'GET' && action === 'sync') {
    return res.status(200).json({
      ok: true,
      discounts: db.discounts,
      orders: db.orders.slice(0, 50)
    });
  }

  // 4. LACAK PESANAN & POLLING STATUS BAYAR SAWERIA
  if (req.method === 'GET' && action === 'track') {
    const q = (req.query.q || '').toLowerCase().trim();
    if (!q) return res.status(400).json({ ok: false, results: [] });

    const results = db.orders.filter(o =>
      (o.invoice && o.invoice.toLowerCase().includes(q)) ||
      (o.whatsapp && o.whatsapp.toLowerCase().includes(q)) ||
      (o.key && o.key.toLowerCase().includes(q))
    );
    return res.status(200).json({ ok: true, results });
  }

  // 5. VERIFIKASI LISENSI & HWID LOCK DARI LAUNCHER (KTL_Cheatz.sh)
  if (req.method === 'POST' && (!action || action === 'verify')) {
    const keyInput = (body.key || '').trim().toUpperCase();
    const hwid = (body.hwid || '').trim();
    if (!keyInput) return res.status(400).json({ status: 'INVALID_LICENSE', valid: false });

    const item = db.orders.find(o => o.key === keyInput);
    if (!item || item.active === false) {
      return res.status(401).json({ status: 'INVALID_LICENSE', valid: false, message: 'Key tidak ditemukan' });
    }

    if (item.expiresAt && Date.now() > Number(item.expiresAt)) {
      return res.status(403).json({ status: 'EXPIRED', valid: false, message: 'Masa aktif key sudah habis' });
    }

    if (!item.hwid && hwid) {
      item.hwid = hwid;
      await saveDB(db);
    } else if (item.hwid && hwid && item.hwid !== hwid) {
      return res.status(403).json({ status: 'INVALID_HWID', valid: false, message: 'Key sudah terikat di perangkat lain' });
    }

    return res.status(200).json({
      status: 'BYPASSED',
      valid: true,
      brand: 'KTL CHEATZ',
      icon_txt: 'KTL',
      product: item.packageName,
      expiry: item.expiresAt ? new Date(item.expiresAt).toISOString() : null
    });
  }

  // 6. RESET HWID MANDIRI MEMBER
  if (req.method === 'POST' && action === 'reset-hwid') {
    const keyInput = (body.key || '').trim().toUpperCase();
    const item = db.orders.find(o => o.key === keyInput);
    if (!item) return res.status(404).json({ ok: false, message: 'License Key tidak ditemukan' });

    const today = new Date().toISOString().slice(0, 10);
    if (item.lastResetDate === today) {
      return res.status(429).json({ ok: false, message: 'Kuota reset key hari ini sudah terpakai (1x/hari)' });
    }

    item.hwid = null;
    item.lastResetDate = today;
    await saveDB(db);
    return res.status(200).json({ ok: true, message: 'HWID berhasil direset!' });
  }

  return res.status(404).json({ ok: false, message: 'Endpoint tidak ditemukan' });
}
