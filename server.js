require('dotenv').config();
const express         = require('express');
const crypto          = require('crypto');
const path            = require('path');
const fs              = require('fs');
const { DatabaseSync } = require('node:sqlite');
const axios           = require('axios');
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Only explicit opt-in enables external requests and persistent storage.
const MOCK_MODE = process.env.MOCK_MODE !== 'false';
const POLL_MS = Number(process.env.POLL_INTERVAL_MS || 300000);
if (!Number.isInteger(POLL_MS) || POLL_MS < 10000 || POLL_MS > 2147483647)
  throw new Error('Invalid polling interval');
const SECRET_KEY = MOCK_MODE ? crypto.randomBytes(32).toString('hex') : process.env.SECRET_KEY;
if (!/^[a-f0-9]{64}$/i.test(SECRET_KEY || ''))
  throw new Error('Live mode requires a 32-byte hex SECRET_KEY');

const dataDir = path.join(__dirname, 'data');
if (!MOCK_MODE) fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(MOCK_MODE ? ':memory:' : path.join(dataDir, 'buybox.db'));
db.exec('PRAGMA journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    id         TEXT PRIMARY KEY,
    seller_id  TEXT NOT NULL,
    enc_key    TEXT NOT NULL,
    iv_key     TEXT NOT NULL,
    tag_key    TEXT NOT NULL,
    enc_secret TEXT NOT NULL,
    iv_secret  TEXT NOT NULL,
    tag_secret TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS watches (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    barcode    TEXT NOT NULL,
    last_order INTEGER,
    last_price REAL,
    updated_at INTEGER,
    UNIQUE(session_id, barcode)
  );
  CREATE TABLE IF NOT EXISTS alerts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    barcode    TEXT NOT NULL,
    old_order  INTEGER,
    new_order  INTEGER NOT NULL,
    price      REAL,
    created_at INTEGER NOT NULL,
    seen       INTEGER DEFAULT 0
  );
`);

// ── Şifreleme ──────────────────────────────────────────────────────────────
const KEY_BUF = Buffer.from(SECRET_KEY, 'hex');

function encrypt(text) {
  const iv     = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY_BUF, iv);
  const enc    = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return { enc: enc.toString('hex'), iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex') };
}

function decrypt(enc, iv, tag) {
  const dec = crypto.createDecipheriv('aes-256-gcm', KEY_BUF, Buffer.from(iv, 'hex'));
  dec.setAuthTag(Buffer.from(tag, 'hex'));
  return Buffer.concat([dec.update(Buffer.from(enc, 'hex')), dec.final()]).toString('utf8');
}

// ── Trendyol API ───────────────────────────────────────────────────────────
async function callBuyboxApi(session, barcodes) {
  const apiKey    = decrypt(session.enc_key,    session.iv_key,    session.tag_key);
  const apiSecret = decrypt(session.enc_secret, session.iv_secret, session.tag_secret);
  const auth      = Buffer.from(`${apiKey}:${apiSecret}`).toString('base64');

  const { data } = await axios.post(
    `https://apigw.trendyol.com/integration/product/sellers/${session.seller_id}/products/buybox-information`,
    { barcodes },
    {
      headers: {
        Authorization:  `Basic ${auth}`,
        'User-Agent':   `${session.seller_id} - SelfIntegration`,
        'Content-Type': 'application/json',
      },
      timeout: 15000,
    }
  );


  const items = data?.content ?? data;
  if (!Array.isArray(items)) throw new Error('Unexpected Buy Box response');
  return items.filter(item => barcodes.includes(item?.barcode)
    && Number.isInteger(item.buyboxOrder) && Number.isFinite(item.buyboxPrice))
    .map(({ barcode, buyboxOrder, buyboxPrice, hasMultipleSeller }) =>
      ({ barcode, buyboxOrder, buyboxPrice, hasMultipleSeller: Boolean(hasMultipleSeller) }));
}
// ── Mock buybox verisi ─────────────────────────────────────────────────────
const MOCK_ORDERS = [1,1,1,2,3,2,5,4,1,7,3,1,8,2,4,1,3,6,2,1,5,3,1,4,2];
const MOCK_PRICES = [149.90,199.00,89.99,259.50,34.90,499.00,124.00,79.90,319.00,54.50,
                     44.90,189.00,69.90,299.00,39.90,459.00,99.00,74.90,219.00,49.90,
                     159.00,329.00,89.00,249.00,119.00];

function mockBuyboxResults(barcodes) {
  return barcodes.map((barcode, i) => {
    const idx        = MOCK_PRODUCTS.findIndex(p => p.barcode === barcode);
    const n          = idx >= 0 ? idx : i;
    const buyboxOrder = MOCK_ORDERS[n % MOCK_ORDERS.length];
    const buyboxPrice = MOCK_PRICES[n % MOCK_PRICES.length];
    const factor      = 1.10 + (n % 6) * 0.025; // 1.10 → 1.225
    const currentPrice = buyboxOrder === 1
      ? buyboxPrice
      : Math.round(buyboxPrice * factor * 100) / 100;
    return {
      barcode,
      buyboxOrder,
      buyboxPrice,
      currentPrice,
      hasMultipleSeller: n % 3 !== 0,
    };
  });
}

// Demo catalog ─────────────────
const MOCK_PRODUCTS = [
  { barcode: '8680201100023', title: 'Erkek Slim Fit Gömlek - Lacivert L' },
  { barcode: '8680201100047', title: 'Kadın Yüksek Bel Skinny Jean - Siyah 36' },
  { barcode: '8680201100061', title: 'Unisex Kapüşonlu Sweatshirt - Gri M' },
  { barcode: '8680201100085', title: 'Erkek Spor Ayakkabı - Beyaz 42' },
  { barcode: '8680201100108', title: 'Kadın Trençkot - Bej S' },
  { barcode: '8680201100122', title: 'Erkek Chino Pantolon - Haki 32' },
  { barcode: '8680201100146', title: 'Kadın Bluz Çiçek Desenli - M' },
  { barcode: '8680201100160', title: 'Unisex Keten Şort - Açık Mavi L' },
  { barcode: '8680201100184', title: 'Erkek Deri Cüzdan - Kahverengi' },
  { barcode: '8680201100207', title: 'Kadın Omuz Çantası - Siyah' },
  { barcode: '8680201100221', title: 'Erkek Polo Yaka T-Shirt - Beyaz XL' },
  { barcode: '8680201100245', title: 'Kadın Koşu Taytı - Antrasit M' },
  { barcode: '8680201100269', title: 'Unisex Termal İçlik Set - Lacivert S' },
  { barcode: '8680201100283', title: 'Erkek Kaban - Siyah L' },
  { barcode: '8680201100306', title: 'Kadın Elbise Midi Boy - Bordo 38' },
  { barcode: '8680201100320', title: 'Erkek Oversize T-Shirt - Ekru XL' },
  { barcode: '8680201100344', title: 'Kadın Spor Bra - Pembe M' },
  { barcode: '8680201100368', title: 'Unisex Bere Örgü - Gri' },
  { barcode: '8680201100382', title: 'Erkek Takım Elbise - Lacivert 50' },
  { barcode: '8680201100405', title: 'Kadın Etek Pilili - Yeşil 36' },
  { barcode: '8680201100429', title: 'Erkek Sandalet - Kahverengi 43' },
  { barcode: '8680201100443', title: 'Kadın Sneaker - Beyaz 38' },
  { barcode: '8680201100467', title: 'Unisex Çorap 6lı Paket - Karışık' },
  { barcode: '8680201100481', title: 'Erkek Kemer Hakiki Deri - Siyah' },
  { barcode: '8680201100504', title: 'Kadın Şal Kaşmir Karışımı - Krem' },
];

const MOCK_ORDER_LIST = [
  { orderId:'TY-20260629-8432', productName:'Erkek Slim Fit Gömlek - Lacivert L',       amount:299.90, status:'Yeni',         date:'2026-06-29' },
  { orderId:'TY-20260629-7381', productName:'Kadın Bluz Çiçek Desenli - M',             amount:189.90, status:'Yeni',         date:'2026-06-29' },
  { orderId:'TY-20260628-7291', productName:'Kadın Yüksek Bel Skinny Jean - Siyah 36',  amount:459.00, status:'Kargoda',      date:'2026-06-28' },
  { orderId:'TY-20260628-6270', productName:'Erkek Chino Pantolon - Haki 32',           amount:349.90, status:'Kargoda',      date:'2026-06-28' },
  { orderId:'TY-20260627-6180', productName:'Unisex Kapüşonlu Sweatshirt - Gri M',      amount:199.90, status:'Kargoda',      date:'2026-06-27' },
  { orderId:'TY-20260627-5029', productName:'Erkek Spor Ayakkabı - Beyaz 42',           amount:549.00, status:'İptal',        date:'2026-06-27' },
  { orderId:'TY-20260626-4918', productName:'Kadın Trençkot - Bej S',                   amount:879.00, status:'Teslim Edildi',date:'2026-06-26' },
  { orderId:'TY-20260625-3807', productName:'Erkek Deri Cüzdan - Kahverengi',           amount:259.00, status:'Teslim Edildi',date:'2026-06-25' },
  { orderId:'TY-20260624-2696', productName:'Kadın Koşu Taytı - Antrasit M',            amount:279.00, status:'Teslim Edildi',date:'2026-06-24' },
  { orderId:'TY-20260623-1585', productName:'Erkek Polo Yaka T-Shirt - Beyaz XL',       amount:149.90, status:'İptal',        date:'2026-06-23' },
];

// ── API: Siparişler ────────────────────────────────────────────────────────
app.get('/api/orders/:sessionId', async (req, res) => {
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(req.params.sessionId);
  if (!session) return res.status(404).json({ error: 'Oturum bulunamadı.' });
  if (MOCK_MODE) return res.json({ orders: MOCK_ORDER_LIST });

  res.status(501).json({ error: 'Demo only' });
});

app.get('/api/products/:sessionId', (req, res) => {
  if (!MOCK_MODE) return res.status(501).json({ error: 'Demo only' });
  res.json({ products: MOCK_PRODUCTS, totalCount: MOCK_PRODUCTS.length });
});

app.get('/api/config', (_, res) => res.json({ demo: MOCK_MODE, ms: POLL_MS }));
function validBarcodes(values, limit) {
  return Array.isArray(values) && values.length > 0 && values.length <= limit &&
    values.every(value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value));
}

app.post('/api/session', (req, res) => {
  const { sellerId, apiKey, apiSecret } = MOCK_MODE
    ? { sellerId: 'Demo', apiKey: 'demo', apiSecret: 'demo' } : req.body || {};
  if (!MOCK_MODE && !/^[0-9]{1,20}$/.test(sellerId))
    return res.status(400).json({ error: 'Invalid seller ID' });
  if (!sellerId || !apiKey || !apiSecret)
    return res.status(400).json({ error: 'sellerId, apiKey ve apiSecret zorunludur.' });

  const eKey    = encrypt(String(apiKey));
  const eSecret = encrypt(String(apiSecret));
  const id      = crypto.randomUUID();

  db.prepare(`
    INSERT INTO sessions
      (id, seller_id, enc_key, iv_key, tag_key, enc_secret, iv_secret, tag_secret, created_at)
    VALUES (?,?,?,?,?,?,?,?,?)
  `).run(id, String(sellerId), eKey.enc, eKey.iv, eKey.tag, eSecret.enc, eSecret.iv, eSecret.tag, Date.now());

  res.json({ sessionId: id, sellerId });
});

// ── API: Oturum bilgisi ────────────────────────────────────────────────────
app.get('/api/session/:id', (req, res) => {
  const row = db.prepare('SELECT id, seller_id, created_at FROM sessions WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Oturum bulunamadı.' });
  res.json({ sellerId: row.seller_id, createdAt: row.created_at });
});

// ── API: Oturumu sil ──────────────────────────────────────────────────────
app.delete('/api/session/:id', (req, res) => {
  const { id } = req.params;
  db.prepare('DELETE FROM watches  WHERE session_id = ?').run(id);
  db.prepare('DELETE FROM alerts   WHERE session_id = ?').run(id);
  db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  res.json({ ok: true });
});

// ── API: Takip listesi kaydet ──────────────────────────────────────────────
app.post('/api/watch/:sessionId', (req, res) => {
  const { sessionId } = req.params;
  const { barcodes }  = req.body || {};

  if (!db.prepare('SELECT id FROM sessions WHERE id = ?').get(sessionId))
    return res.status(404).json({ error: 'Oturum bulunamadı.' });

  if (!validBarcodes(barcodes, 200))
    return res.status(400).json({ error: '1–200 arası barkod girilmeli.' });

  db.prepare('DELETE FROM watches WHERE session_id = ?').run(sessionId);
  const ins = db.prepare('INSERT OR IGNORE INTO watches (session_id, barcode) VALUES (?,?)');
  barcodes.forEach(b => ins.run(sessionId, b.trim()));
  res.json({ ok: true, count: barcodes.length });
});

// ── API: Anlık sorgu ──────────────────────────────────────────────────────
app.post('/api/query/:sessionId', async (req, res) => {
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(req.params.sessionId);
  if (!session) return res.status(404).json({ error: 'Oturum bulunamadı.' });

  const { barcodes } = req.body || {};
  if (!validBarcodes(barcodes, 10))
    return res.status(400).json({ error: '1–10 arası barkod girilmeli.' });

  if (MOCK_MODE) {
    return res.json({ results: mockBuyboxResults(barcodes) });
  }

  try {
    const results = await callBuyboxApi(session, barcodes);
    res.json({ results });
  } catch (err) {
    const status = err.response?.status;
    if (status === 401 || status === 403)
      return res.status(401).json({ error: 'API kimlik bilgileri hatalı.' });
    res.status(502).json({ error: `Trendyol API hatası: ${err.message}` });
  }
});

// ── API: Fiyat güncelle ────────────────────────────────────────────────────
app.put('/api/price/:sessionId', async (req, res) => {
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(req.params.sessionId);
  if (!session) return res.status(404).json({ error: 'Oturum bulunamadı.' });

  const { barcode, salePrice } = req.body || {};
  if (!barcode || !salePrice) return res.status(400).json({ error: 'barcode ve salePrice zorunludur.' });

  if (MOCK_MODE) {
    console.log(`[Mock] Fiyat güncellendi — ${barcode} → ₺${salePrice}`);
    return res.json({ ok: true });
  }


  res.status(501).json({ error: 'Price changes are disabled' });
});

// ── API: Bekleyen bildirimler ──────────────────────────────────────────────
app.get('/api/alerts/:sessionId', (req, res) => {
  const { sessionId } = req.params;
  const alerts = db.prepare(
    'SELECT * FROM alerts WHERE session_id = ? AND seen = 0 ORDER BY created_at DESC'
  ).all(sessionId);

  if (alerts.length)
    db.prepare('UPDATE alerts SET seen = 1 WHERE session_id = ? AND seen = 0').run(sessionId);

  res.json({ alerts });
});

// ── Otomatik yoklama ──────────────────────────────────────────────────────
async function pollAll() {
  const sessions = db.prepare('SELECT DISTINCT session_id FROM watches').all();
  for (const { session_id } of sessions) {
    const rows = db.prepare('SELECT barcode, last_order FROM watches WHERE session_id = ?').all(session_id);
    if (!rows.length) continue;

    const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(session_id);
    if (!session) continue;

    try {
      const allBarcodes = rows.map(r => r.barcode);
      const chunks = [];
      for (let i = 0; i < allBarcodes.length; i += 10) chunks.push(allBarcodes.slice(i, i + 10));

      const results = [];
      for (let i = 0; i < chunks.length; i++) {
        if (!MOCK_MODE && i > 0) await new Promise(r => setTimeout(r, 1500));
        const batch = MOCK_MODE
          ? mockBuyboxResults(chunks[i])
          : await callBuyboxApi(session, chunks[i]);
        results.push(...batch);
      }

      const upd = db.prepare(
        'UPDATE watches SET last_order = ?, last_price = ?, updated_at = ? WHERE session_id = ? AND barcode = ?'
      );
      const ins = db.prepare(
        'INSERT INTO alerts (session_id, barcode, old_order, new_order, price, created_at) VALUES (?,?,?,?,?,?)'
      );

      // A watch may have been removed while waiting for the marketplace.
      for (const item of results) {
        const prev = rows.find(r => r.barcode === item.barcode);
        if (!upd.run(item.buyboxOrder, item.buyboxPrice, Date.now(), session_id, item.barcode).changes) continue;
        if (prev?.last_order != null && prev.last_order !== item.buyboxOrder) {
          ins.run(session_id, item.barcode, prev.last_order, item.buyboxOrder, item.buyboxPrice, Date.now());
        }
      }

      console.log(`[${new Date().toLocaleTimeString('tr-TR')}] Yoklama OK — satıcı ${session.seller_id} (${results.length} ürün)`);
    } catch (err) {
      console.error(`[Yoklama hatası] ${session_id}:`, err.message);
    }
  }
}


if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  app.listen(port, '127.0.0.1', () => {
    console.log(`BoxPulse (${MOCK_MODE ? 'demo' : 'live'}) http://127.0.0.1:${port}`);
  });
  async function schedule() {
    try { await pollAll(); }
    finally { setTimeout(schedule, POLL_MS); }
  }
  setTimeout(schedule, POLL_MS);
}

module.exports = { app, db, pollAll };
