const path = require('path');
const fs = require('fs');
const { open } = require('./sqlite');

const DATA_DIR = path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = open(path.join(DATA_DIR, 'homeserv.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  tagline TEXT,
  icon TEXT,
  sort INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  duration_min INTEGER NOT NULL,
  includes TEXT,
  excludes TEXT,
  active INTEGER DEFAULT 1,
  rating REAL DEFAULT 0,
  rating_count INTEGER DEFAULT 0,
  bookings_count INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS variants (
  id INTEGER PRIMARY KEY,
  service_id INTEGER NOT NULL REFERENCES services(id),
  label TEXT NOT NULL,
  price INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS areas (
  pincode TEXT PRIMARY KEY,
  locality TEXT NOT NULL,
  city TEXT NOT NULL,
  lat REAL,
  lng REAL,
  active INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY,
  phone TEXT UNIQUE NOT NULL,
  name TEXT,
  email TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS addresses (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  house TEXT NOT NULL,
  street TEXT,
  landmark TEXT,
  pincode TEXT NOT NULL,
  lat REAL,
  lng REAL
);

CREATE TABLE IF NOT EXISTS workers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT UNIQUE NOT NULL,
  email TEXT,
  gender TEXT,
  dob TEXT,
  home_pincode TEXT,
  skills TEXT NOT NULL,
  pincodes TEXT NOT NULL,
  experience_years INTEGER DEFAULT 0,
  languages TEXT,
  aadhaar_last4 TEXT,
  pan TEXT,
  bank_name TEXT,
  account_last4 TEXT,
  ifsc TEXT,
  photo TEXT,
  aadhaar_file TEXT,
  pan_file TEXT,
  police_file TEXT,
  status TEXT DEFAULT 'pending',
  reject_reason TEXT,
  online INTEGER DEFAULT 0,
  rating REAL DEFAULT 0,
  rating_count INTEGER DEFAULT 0,
  jobs_done INTEGER DEFAULT 0,
  lat REAL,
  lng REAL,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  approved_at TEXT
);

CREATE TABLE IF NOT EXISTS coupons (
  code TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  value INTEGER NOT NULL,
  max_discount INTEGER,
  min_order INTEGER DEFAULT 0,
  max_uses INTEGER,
  uses INTEGER DEFAULT 0,
  active INTEGER DEFAULT 1,
  description TEXT
);

CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  category_id INTEGER NOT NULL REFERENCES categories(id),
  address_id INTEGER REFERENCES addresses(id),
  pincode TEXT NOT NULL,
  lat REAL,
  lng REAL,
  service_date TEXT NOT NULL,
  slot TEXT NOT NULL,
  duration_min INTEGER NOT NULL,
  notes TEXT,
  item_total INTEGER NOT NULL,
  discount INTEGER DEFAULT 0,
  coupon TEXT,
  visit_fee INTEGER DEFAULT 0,
  platform_fee INTEGER DEFAULT 0,
  tax INTEGER DEFAULT 0,
  total INTEGER NOT NULL,
  status TEXT NOT NULL,
  payment_status TEXT DEFAULT 'pending',
  payment_ref TEXT,
  gateway_order_id TEXT,
  worker_id INTEGER REFERENCES workers(id),
  start_otp TEXT,
  commission_pct REAL,
  commission INTEGER,
  worker_earning INTEGER,
  payout_id INTEGER,
  refund_amount INTEGER DEFAULT 0,
  cancel_reason TEXT,
  rescheduled INTEGER DEFAULT 0,
  rating INTEGER,
  review TEXT,
  photos TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  paid_at TEXT,
  assigned_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  cancelled_at TEXT
);

CREATE TABLE IF NOT EXISTS booking_items (
  id INTEGER PRIMARY KEY,
  booking_id INTEGER NOT NULL REFERENCES bookings(id),
  service_id INTEGER NOT NULL REFERENCES services(id),
  variant_id INTEGER NOT NULL REFERENCES variants(id),
  name TEXT NOT NULL,
  qty INTEGER NOT NULL,
  unit_price INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS booking_events (
  id INTEGER PRIMARY KEY,
  booking_id INTEGER NOT NULL REFERENCES bookings(id),
  status TEXT NOT NULL,
  note TEXT,
  actor TEXT,
  at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS offers (
  id INTEGER PRIMARY KEY,
  booking_id INTEGER NOT NULL REFERENCES bookings(id),
  worker_id INTEGER NOT NULL REFERENCES workers(id),
  distance_km REAL,
  sent_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  response TEXT DEFAULT 'pending',
  responded_at INTEGER
);

CREATE TABLE IF NOT EXISTS payouts (
  id INTEGER PRIMARY KEY,
  worker_id INTEGER NOT NULL REFERENCES workers(id),
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  jobs INTEGER NOT NULL,
  gross INTEGER NOT NULL,
  commission INTEGER NOT NULL,
  net INTEGER NOT NULL,
  status TEXT DEFAULT 'pending',
  reference TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  paid_at TEXT
);

CREATE TABLE IF NOT EXISTS otps (
  phone TEXT NOT NULL,
  purpose TEXT NOT NULL,
  code TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (phone, purpose)
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY,
  channel TEXT NOT NULL,
  recipient TEXT NOT NULL,
  subject TEXT,
  body TEXT NOT NULL,
  booking_id INTEGER,
  status TEXT NOT NULL,
  provider_ref TEXT,
  error TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings(status);
CREATE INDEX IF NOT EXISTS idx_bookings_slot ON bookings(service_date, slot, pincode);
CREATE INDEX IF NOT EXISTS idx_offers_pending ON offers(response, expires_at);
`);

// Small schema upgrades for databases created by an earlier version.
for (const sql of [
  'ALTER TABLE coupons ADD COLUMN first_only INTEGER DEFAULT 0',
  'ALTER TABLE workers ADD COLUMN live_lat REAL',
  'ALTER TABLE workers ADD COLUMN live_lng REAL',
  'ALTER TABLE workers ADD COLUMN live_at INTEGER',
  'ALTER TABLE bookings ADD COLUMN enroute_at INTEGER',
  'ALTER TABLE bookings ADD COLUMN enroute_lat REAL',
  'ALTER TABLE bookings ADD COLUMN enroute_lng REAL',
  'ALTER TABLE bookings ADD COLUMN arrived_at TEXT',
  'ALTER TABLE services ADD COLUMN image TEXT',
  'ALTER TABLE variants ADD COLUMN image TEXT',
]) {
  try { db.exec(sql); } catch (e) { /* column already exists */ }
}

const DEFAULT_SETTINGS = {
  commission_pct: '20',
  platform_fee: '49',
  gst_pct: '18',
  min_order: '499',
  visit_fee: '79',
  free_cancel_hours: '3',
  cancel_fee: '99',
  offer_timeout_sec: '60',
  max_offers: '5',
  search_window_min: '10',
  match_radius_km: '8',
  slot_times: '08:00,10:00,12:00,14:00,16:00,18:00',
  slot_capacity: '4',
  booking_days_ahead: '7',
  simulate_travel: '1',
  travel_sim_minutes: '3',
  support_phone: '+91 79 4000 0000',
  support_email: 'support@homeserv.in',
};

const getSetting = db.prepare('SELECT value FROM settings WHERE key = ?');
const putSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');

for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
  if (!getSetting.get(k)) putSetting.run(k, v);
}

function setting(key) {
  const row = getSetting.get(key);
  return row ? row.value : DEFAULT_SETTINGS[key];
}
function num(key) {
  return Number(setting(key));
}
function setSetting(key, value) {
  putSetting.run(key, String(value));
}

module.exports = { db, setting, num, setSetting, DEFAULT_SETTINGS };
