const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { db, setting, num } = require('./db');

const rupees = n => 'Rs ' + Number(n || 0).toLocaleString('en-IN');

function todayISO(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const tz = d.getTimezoneOffset() * 60000;
  return new Date(d - tz).toISOString().slice(0, 10);
}

function prettyDate(iso) {
  const d = new Date(iso + 'T00:00:00');
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
}

function prettySlot(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const hr = h % 12 === 0 ? 12 : h % 12;
  return `${hr}:${String(m).padStart(2, '0')} ${suffix}`;
}

function slotStart(dateIso, hhmm) {
  return new Date(`${dateIso}T${hhmm}:00`);
}

function bookingCode() {
  return 'HS' + Date.now().toString().slice(-6) + crypto.randomInt(10, 99);
}

function otp(len = 4) {
  let s = '';
  for (let i = 0; i < len; i++) s += crypto.randomInt(0, 10);
  return s;
}

// Distance between two points on the map, in km.
function distanceKm(aLat, aLng, bLat, bLng) {
  if ([aLat, aLng, bLat, bLng].some(v => v === null || v === undefined)) return null;
  const R = 6371;
  const toRad = d => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x)) * 10) / 10;
}

// Where a professional is right now: live GPS if recent, else their home area.
const LIVE_FRESH_MS = 15 * 60 * 1000;
function workerPosition(w) {
  if (w.live_lat != null && w.live_at && Date.now() - w.live_at < LIVE_FRESH_MS) return { lat: w.live_lat, lng: w.live_lng, live: true, at: w.live_at };
  return { lat: w.lat, lng: w.lng, live: false, at: null };
}

function logEvent(bookingId, status, note, actor = 'system') {
  db.prepare('INSERT INTO booking_events (booking_id, status, note, actor) VALUES (?, ?, ?, ?)').run(bookingId, status, note || null, actor);
  // Send the SMS/email for this step in the background.
  setImmediate(() => require('./notify').onEvent(bookingId, status, note).catch(e => console.error('notify', e.message)));
}

// Slots for one pincode and category over the next few days, with how many places are left.
function slotsFor(pincode, days = num('booking_days_ahead')) {
  const times = setting('slot_times').split(',').map(s => s.trim()).filter(Boolean);
  const cap = num('slot_capacity');
  const taken = db.prepare(`SELECT COUNT(*) n FROM bookings WHERE service_date = ? AND slot = ? AND pincode = ?
    AND status NOT IN ('cancelled','pending_payment')`);
  const now = new Date();
  const out = [];
  for (let d = 0; d < days; d++) {
    const date = todayISO(d);
    const slots = times.map(t => {
      const left = cap - taken.get(date, t, pincode).n;
      const startsIn = (slotStart(date, t) - now) / 60000;
      return { time: t, label: prettySlot(t), left, available: left > 0 && startsIn > 90 };
    });
    out.push({ date, label: d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : prettyDate(date), slots });
  }
  return out;
}

function priceCart(items, couponCode, customerId) {
  const itemTotal = items.reduce((s, i) => s + i.price * i.qty, 0);
  let discount = 0;
  let coupon = null;
  let couponError = null;
  if (couponCode) {
    coupon = db.prepare('SELECT * FROM coupons WHERE code = ? AND active = 1').get(couponCode.toUpperCase());
    if (!coupon) couponError = 'This coupon code is not valid.';
    else if (coupon.max_uses && coupon.uses >= coupon.max_uses) { couponError = 'This coupon has been fully used.'; coupon = null; }
    else if (coupon.first_only && customerId && db.prepare(`SELECT 1 FROM bookings WHERE customer_id = ? AND payment_status != 'pending' LIMIT 1`).get(customerId)) { couponError = `${coupon.code} is only for your first booking.`; coupon = null; }
    else if (itemTotal < coupon.min_order) { couponError = `Add ${rupees(coupon.min_order - itemTotal)} more to use ${coupon.code}.`; coupon = null; }
    else {
      discount = coupon.kind === 'pct' ? Math.round(itemTotal * coupon.value / 100) : coupon.value;
      if (coupon.max_discount) discount = Math.min(discount, coupon.max_discount);
      discount = Math.min(discount, itemTotal);
    }
  }
  const visitFee = itemTotal > 0 && itemTotal < num('min_order') ? num('visit_fee') : 0;
  const platformFee = itemTotal > 0 ? num('platform_fee') : 0;
  const tax = Math.round((platformFee + visitFee) * num('gst_pct') / 100);
  const total = itemTotal - discount + visitFee + platformFee + tax;
  return { itemTotal, discount, coupon, couponError, visitFee, platformFee, tax, total, minOrder: num('min_order') };
}

function refundFor(booking) {
  if (['completed', 'in_progress', 'cancelled'].includes(booking.status)) return 0;
  if (booking.payment_status !== 'paid') return 0;
  if (!booking.worker_id) return booking.total;
  const hoursLeft = (slotStart(booking.service_date, booking.slot) - new Date()) / 3600000;
  const late = hoursLeft < num('free_cancel_hours') || ['en_route', 'arrived'].includes(booking.status);
  return late ? Math.max(0, booking.total - num('cancel_fee')) : booking.total;
}

const STATUS_LABELS = {
  pending_payment: 'Awaiting payment',
  searching: 'Finding a professional',
  unassigned: 'Needs manual assignment',
  assigned: 'Professional assigned',
  en_route: 'On the way',
  arrived: 'Arrived',
  in_progress: 'In progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

const requireCustomer = (req, res, next) => {
  if (req.session.customerId) return next();
  res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
};
const requireWorker = (req, res, next) => {
  if (req.session.workerId) return next();
  res.redirect('/partner/login');
};
const requireAdmin = (req, res, next) => {
  if (req.session.admin) return next();
  res.redirect('/admin/login');
};

/* ---------- Pictures for services and options ----------
   A photo uploaded in the ops panel wins. Otherwise the built-in illustration
   for the service (public/img/svc/<slug>.svg), else one for its category. */
const ART_DIR = path.join(__dirname, '..', 'public', 'img', 'svc');
const CAT_ART = { 'home-cleaning': 'full-home-deep-cleaning', 'kitchen-dishes': 'kitchen-deep-cleaning', 'household-help': 'home-help-4-hours' };
const photoUrl = f => '/media/catalog/' + encodeURIComponent(f);
function serviceImage(s, catSlug) {
  if (s.image) return photoUrl(s.image);
  if (s.slug && fs.existsSync(path.join(ART_DIR, s.slug + '.svg'))) return `/static/img/svc/${s.slug}.svg`;
  return `/static/img/svc/${CAT_ART[catSlug] || 'full-home-deep-cleaning'}.svg`;
}
function variantImage(v, s, catSlug) { return v && v.image ? photoUrl(v.image) : serviceImage(s, catSlug); }
function variantImageById(id) {
  const r = db.prepare('SELECT v.image, s.slug, s.image simage, c.slug cat FROM variants v JOIN services s ON s.id = v.service_id JOIN categories c ON c.id = s.category_id WHERE v.id = ?').get(id);
  return r ? variantImage(r, { slug: r.slug, image: r.simage }, r.cat) : serviceImage({}, '');
}

module.exports = {
  serviceImage, variantImage, variantImageById,
  workerPosition, LIVE_FRESH_MS, rupees, todayISO, prettyDate, prettySlot, slotStart, bookingCode, otp, distanceKm, logEvent,
  slotsFor, priceCart, refundFor, STATUS_LABELS, requireCustomer, requireWorker, requireAdmin,
};
