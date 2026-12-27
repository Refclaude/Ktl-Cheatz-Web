import crypto from 'crypto';

const BASE_PACKAGES = {
  '12h': { name: '12 Jam', durationHours: 12, basePrice: 10000 },
  '1d':  { name: '1 Hari', durationHours: 24, basePrice: 15000 },
  '3d':  { name: '3 Hari', durationHours: 72, basePrice: 40000 },
  '7d':  { name: '7 Hari', durationHours: 168, basePrice: 45000 },
  '10d': { name: '10 Hari', durationHours: 240, basePrice: 100000 },
  '30d': { name: '30 Hari', durationHours: 720, basePrice: 250000 }
};

let packageDiscounts = { '12h': 10, '1d': 15, '3d': 15, '7d': 20, '10d': 20, '30d': 20 };
const licensesDB = new Map();
const usersDB = new Map([
  ['owner@ktlcheatz.id', { email: 'owner@ktlcheatz.id', role: 'owner', status: 'active', purchaseLimit: 999999, purchasedCount: 0 }],
  ['reseller@ktlcheatz.id', { email: 'reseller@ktlcheatz.id', role: 'reseller', status: 'active', purchaseLimit: 10, purchasedCount: 0 }]
]);

function generateCustomKey(durationTag) {
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `KTL-${durationTag.toUpperCase()}-${rand.slice(0, 4)}-${rand.slice(4, 8)}`;
}

async function verifyTurnstile(token) {
  if (!process.env.TURNSTILE_SECRET_KEY) return true;
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ secret: process.env.TURNSTILE_SECRET_KEY, response: token })
  });
  const data = await res.json();
  return Boolean(data.success);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { action } = req.query;
  const body = req.body || {};

  try {
    if (action === 'verify') {
      const { key, hwid } = body;
      if (!key || !hwid) return res.status(400).json({ valid: false, message: 'Key dan HWID wajib diisi' });

      const record = licensesDB.get(key.toUpperCase());
      if (!record) return res.status(404).json({ valid: false, message: 'License key tidak ditemukan' });
      if (record.status !== 'active') return res.status(403).json({ valid: false, message: 'License key diblokir' });
      if (Date.now() > record.expiresAt) return res.status(403).json({ valid: false, message: 'Masa aktif key sudah habis' });

      if (!record.hwid) {
        record.hwid = hwid;
        licensesDB.set(key.toUpperCase(), record);
      } else if (record.hwid !== hwid) {
        return res.status(403).json({ valid: false, message: 'Key terkunci di perangkat lain. Silakan Reset Key di Area Member.' });
      }

      return res.status(200).json({ valid: true, expiresAt: record.expiresAt, package: record.packageName });
    }

    if (action === 'mayar-webhook') {
      const signature = req.headers['x-callback-token'];
      if (process.env.MAYAR_WEBHOOK_SECRET && signature !== process.env.MAYAR_WEBHOOK_SECRET) {
        return res.status(401).json({ error: 'Invalid Mayar webhook token' });
      }

      const event = body.event || body.status;
      if (event === 'payment.received' || event === 'SUCCESS' || event === 'PAID') {
        const customerEmail = (body.data?.customerEmail || body.customerEmail || '').toLowerCase();
        const pkgId = body.data?.metadata?.packageId || '1d';
        const pkg = BASE_PACKAGES[pkgId] || BASE_PACKAGES['1d'];

        const user = usersDB.get(customerEmail);
        if (user) {
          if (user.status === 'banned' || user.status === 'frozen') {
            return res.status(403).json({ error: `Akun ${user.status}, transaksi ditolak.` });
          }
          if (user.role === 'reseller' && user.purchasedCount >= user.purchaseLimit) {
            return res.status(403).json({ error: 'Kuota pembelian reseller telah mencapai batas maksimal.' });
          }
          user.purchasedCount += 1;
          usersDB.set(customerEmail, user);
        }

        const newKey = generateCustomKey(pkgId);
        const expiresAt = Date.now() + pkg.durationHours * 3600 * 1000;
        licensesDB.set(newKey, {
          key: newKey,
          packageId: pkgId,
          packageName: pkg.name,
          ownerEmail: customerEmail,
          hwid: null,
          status: 'active',
          expiresAt
        });

        return res.status(200).json({ received: true, generatedKey: newKey });
      }
      return res.status(200).json({ received: true });
    }

    if (action === 'owner-update') {
      const { ownerEmail, type, payload } = body;
      const requester = usersDB.get((ownerEmail || '').toLowerCase());
      if (!requester || requester.role !== 'owner') {
        return res.status(403).json({ error: 'Forbidden: Hanya Owner yang memiliki hak akses ini.' });
      }

      if (type === 'discounts') {
        packageDiscounts = { ...packageDiscounts, ...payload };
        return res.status(200).json({ success: true, discounts: packageDiscounts });
      }

      if (type === 'reseller') {
        const target = usersDB.get((payload.email || '').toLowerCase());
        if (!target) return res.status(404).json({ error: 'Reseller tidak ditemukan' });
        if (payload.status) target.status = payload.status;
        if (typeof payload.purchaseLimit === 'number') target.purchaseLimit = payload.purchaseLimit;
        usersDB.set(target.email, target);
        return res.status(200).json({ success: true, reseller: target });
      }
    }

    if (action === 'verify-captcha') {
      const ok = await verifyTurnstile(body.token);
      return res.status(200).json({ success: ok });
    }

    return res.status(400).json({ error: 'Endpoint action tidak dikenal' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
