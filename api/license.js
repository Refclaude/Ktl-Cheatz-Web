import crypto from 'crypto';

const BASE_PACKAGES = {
  '12h': { name: '12 Jam', durationHours: 12, basePrice: 10000 },
  '1d':  { name: '1 Hari', durationHours: 24, basePrice: 15000 },
  '3d':  { name: '3 Hari', durationHours: 72, basePrice: 40000 },
  '7d':  { name: '7 Hari', durationHours: 168, basePrice: 45000 },
  '10d': { name: '10 Hari', durationHours: 240, basePrice: 100000 },
  '30d': { name: '30 Hari', durationHours: 720, basePrice: 250000 }
};

function generateCustomKey(durationTag) {
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `KTL-${durationTag.toUpperCase()}-${rand.slice(0, 4)}-${rand.slice(4, 8)}`;
}

async function readDB() {
  const binId = process.env.JSONBIN_BIN_ID;
  const masterKey = process.env.JSONBIN_MASTER_KEY;
  const res = await fetch(`https://api.jsonbin.io/v3/b/${binId}/latest`, {
    headers: { 'X-Master-Key': masterKey }
  });
  if (!res.ok) throw new Error('Gagal membaca database JSONBin');
  const json = await res.json();
  return json.record;
}

async function writeDB(record) {
  const binId = process.env.JSONBIN_BIN_ID;
  const masterKey = process.env.JSONBIN_MASTER_KEY;
  const res = await fetch(`https://api.jsonbin.io/v3/b/${binId}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'X-Master-Key': masterKey
    },
    body: JSON.stringify(record)
  });
  if (!res.ok) throw new Error('Gagal menyimpan ke database JSONBin');
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { action } = req.query;
  const body = req.body || {};

  try {
    // 1. AMBIL DATA UNTUK WEBSITE (Lacak Pesanan, Member, Diskon Owner)
    if (action === 'sync') {
      const db = await readDB();
      return res.status(200).json({
        discounts: db.discounts || {},
        orders: db.orders || [],
        users: (db.users || []).map(({ password, ...safeUser }) => safeUser)
      });
    }

    // 2. VERIFIKASI KEY & HWID DARI APK / SCRIPT CLIENT
    if (action === 'verify') {
      const { key, hwid } = body;
      if (!key || !hwid) return res.status(400).json({ valid: false, message: 'Key dan HWID wajib diisi' });

      const db = await readDB();
      const upperKey = key.toUpperCase();
      const record = db.licenses?.[upperKey];

      if (!record) return res.status(404).json({ valid: false, message: 'License key tidak ditemukan' });
      if (record.status !== 'active') return res.status(403).json({ valid: false, message: 'License key diblokir' });
      if (Date.now() > record.expiresAt) return res.status(403).json({ valid: false, message: 'Masa aktif key sudah habis' });

      if (!record.hwid) {
        record.hwid = hwid;
        db.licenses[upperKey] = record;
        await writeDB(db);
      } else if (record.hwid !== hwid) {
        return res.status(403).json({ valid: false, message: 'Key terkunci di perangkat lain. Silakan Reset Key di Area Member.' });
      }

      return res.status(200).json({ valid: true, expiresAt: record.expiresAt, package: record.packageName });
    }

    // 3. RESET HWID DARI AREA MEMBER (MAKS 1X/HARI)
    if (action === 'reset-hwid') {
      const { key } = body;
      if (!key) return res.status(400).json({ error: 'License key wajib diisi' });

      const db = await readDB();
      const upperKey = key.toUpperCase();
      const record = db.licenses?.[upperKey];
      if (!record) return res.status(404).json({ error: 'License key tidak ditemukan' });

      const oneDay = 24 * 3600 * 1000;
      if (record.lastResetAt && Date.now() - record.lastResetAt < oneDay) {
        return res.status(429).json({ error: 'Reset HWID hanya dapat dilakukan 1x dalam 24 jam.' });
      }

      record.hwid = null;
      record.lastResetAt = Date.now();
      db.licenses[upperKey] = record;
      await writeDB(db);

      return res.status(200).json({ success: true, message: 'HWID berhasil direset!' });
    }

    // 4. WEBHOOK PEMBAYARAN OTOMATIS MAYAR
    if (action === 'mayar-webhook') {
      const event = body.event || body.status;
      if (event === 'testing') return res.status(200).json({ received: true, mode: 'testing' });

      if (event === 'payment.received' || event === 'SUCCESS' || event === 'PAID') {
        const db = await readDB();
        const data = body.data || body;
        const customerEmail = (data.customerEmail || '').toLowerCase();
        const customerWa = String(data.customerMobile || '').replace(/^0/, '62');
        const amount = Number(data.amount || 0);

        // Deteksi paket berdasarkan metadata atau nominal pembayaran Mayar
        let pkgId = data.metadata?.packageId;
        if (!pkgId) {
          const matched = Object.entries(BASE_PACKAGES).find(([, p]) => p.basePrice === amount);
          pkgId = matched ? matched[0] : '1d';
        }
        const pkg = BASE_PACKAGES[pkgId] || BASE_PACKAGES['1d'];

        const newKey = generateCustomKey(pkgId);
        const expiresAt = Date.now() + pkg.durationHours * 3600 * 1000;
        const invoice = 'INV-KTL' + Date.now().toString().slice(-7);

        db.licenses = db.licenses || {};
        db.licenses[newKey] = {
          key: newKey,
          packageId: pkgId,
          packageName: pkg.name,
          ownerEmail: customerEmail,
          hwid: null,
          status: 'active',
          expiresAt
        };

        db.orders = db.orders || [];
        db.orders.unshift({
          invoice,
          packageId: pkgId,
          packageName: `Langganan KTL Cheatz (${pkg.name})`,
          price: amount || pkg.basePrice,
          whatsapp: customerWa,
          userEmail: customerEmail,
          key: newKey,
          status: 'SELESAI',
          createdAt: new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })
        });

        await writeDB(db);
        return res.status(200).json({ received: true, generatedKey: newKey, invoice });
      }
      return res.status(200).json({ received: true });
    }

    // 5. KONTROL OWNER DASHBOARD
    if (action === 'owner-update') {
      const { ownerEmail, type, payload } = body;
      const db = await readDB();
      const requester = (db.users || []).find(u => u.email.toLowerCase() === (ownerEmail || '').toLowerCase());
      if (!requester || requester.role !== 'owner') {
        return res.status(403).json({ error: 'Akses ditolak: Khusus Owner.' });
      }

      if (type === 'discounts') {
        db.discounts = { ...db.discounts, ...payload };
      } else if (type === 'reseller') {
        const target = (db.users || []).find(u => u.email.toLowerCase() === (payload.email || '').toLowerCase());
        if (!target) return res.status(404).json({ error: 'Reseller tidak ditemukan' });
        if (payload.status) target.status = payload.status;
        if (typeof payload.purchaseLimit === 'number') target.purchaseLimit = payload.purchaseLimit;
      }

      await writeDB(db);
      return res.status(200).json({ success: true });
    }

    return res.status(200).json({ received: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
