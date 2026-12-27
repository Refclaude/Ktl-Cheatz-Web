// File: api/license.js
const BIN_ID = process.env.JSONBIN_BIN_ID;
const API_KEY = process.env.JSONBIN_API_KEY;
const BIN_URL = `https://api.jsonbin.io/v3/b/${BIN_ID}`;

// Pemetaan Nominal Saweria -> Durasi (dalam Jam)
const PRICE_MAP = {
  10000: 12,    // Rp 10.000  = 12 Jam
  15000: 24,    // Rp 15.000  = 1 Hari
  40000: 72,    // Rp 40.000  = 3 Hari
  45000: 168,   // Rp 45.000  = 7 Hari
  80000: 168,   // Rp 80.000  = 7 Hari
  100000: 240,  // Rp 100.000 = 10 Hari
  250000: 720   // Rp 250.000 = 30 Hari
};

function generateKey() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const part = () => Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  return `KTL-${part()}-${part()}`;
}

async function getDB() {
  const res = await fetch(BIN_URL, { headers: { 'X-Master-Key': API_KEY } });
  const data = await res.json();
  return data.record || { keys: [] };
}

async function saveDB(record) {
  await fetch(BIN_URL, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Master-Key': API_KEY },
    body: JSON.stringify(record)
  });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ status: 'METHOD_NOT_ALLOWED' });
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const db = await getDB();

  // ==========================================================
  // 1. JALUR WEBHOOK SAWERIA (Otomatis Buat Key Saat Dibayar)
  // ==========================================================
  if (body.type === 'donation' || body.amount_raw) {
    const amount = Number(body.amount_raw || 0);
    const hours = PRICE_MAP[amount] || 24; // Default 24 jam jika nominal custom
    const orderNote = (body.message || '').trim(); // ID order dari web

    const newKey = generateKey();
    const expiresAt = Date.now() + hours * 3600 * 1000;

    db.keys.push({
      key: newKey,
      orderId: orderNote,
      amount: amount,
      hours: hours,
      expiresAt: expiresAt,
      hwid: null, // Terkunci saat pertama kali login di HP pembeli
      createdAt: new Date().toISOString()
    });

    await saveDB(db);
    return res.status(200).json({ status: 'KEY_CREATED', key: newKey });
  }

  // ==========================================================
  // 2. JALUR CEK STATUS ORDER DARI WEB (index.html)
  // ==========================================================
  if (body.action === 'check_order' && body.orderId) {
    const found = db.keys.find(k => k.orderId === body.orderId);
    if (!found) return res.status(200).json({ paid: false });
    return res.status(200).json({ paid: true, key: found.key, hours: found.hours });
  }

  // ==========================================================
  // 3. JALUR LOGIN & HWID LOCK DARI LAUNCHER (KTL_Cheatz.sh)
  // ==========================================================
  const { key, hwid } = body;
  if (!key) return res.status(400).json({ status: 'INVALID_LICENSE' });

  const item = db.keys.find(k => k.key === key.trim().toUpperCase());
  if (!item) {
    return res.status(401).json({ status: 'INVALID_LICENSE', message: 'Key tidak ditemukan' });
  }

  if (Date.now() > item.expiresAt) {
    return res.status(403).json({ status: 'EXPIRED', message: 'Masa aktif key sudah habis' });
  }

  // Lock 1 Device (HWID)
  if (!item.hwid && hwid) {
    item.hwid = hwid;
    await saveDB(db);
  } else if (item.hwid && hwid && item.hwid !== hwid) {
    return res.status(403).json({ status: 'INVALID_HWID', message: 'Key sudah terikat di perangkat lain' });
  }

  return res.status(200).json({
    status: 'BYPASSED',
    brand: 'KTL CHEATZ',
    icon_txt: 'KTL',
    expiry: new Date(item.expiresAt).toISOString()
  });
}
