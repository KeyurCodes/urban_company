const express = require('express');
const crypto = require('crypto');
const { db, num, setting, setSetting, DEFAULT_SETTINGS } = require('../db');
const h = require('../helpers');
const dispatch = require('../dispatch');
const notify = require('../notify');
const { razorpay, brevo, smtp, msg91 } = require('../integrations');

const router = express.Router();
const path = require('path');
const fs = require('fs');
const multer = require('multer');

const CATALOG_DIR = path.join(__dirname, '..', '..', 'uploads', 'catalog');
const catalogUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => { fs.mkdirSync(CATALOG_DIR, { recursive: true }); cb(null, CATALOG_DIR); },
    filename: (req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 30 },
  fileFilter: (req, file, cb) => cb(null, /\.(jpe?g|png|webp)$/i.test(file.originalname) && /^image\//.test(file.mimetype)),
}).any();
const removeCatalogFile = f => { if (f) fs.rmSync(path.join(CATALOG_DIR, path.basename(f)), { force: true }); };

const ADMIN_EMAIL = () => process.env.ADMIN_EMAIL || 'admin@homeserv.in';
const ADMIN_PASSWORD = () => process.env.ADMIN_PASSWORD || 'admin123';

router.use((req, res, next) => {
  res.locals.section = req.path.split('/')[1] || 'dashboard';
  if (req.session.admin) {
    res.locals.badges = {
      unassigned: db.prepare(`SELECT COUNT(*) n FROM bookings WHERE status = 'unassigned'`).get().n,
      approvals: db.prepare(`SELECT COUNT(*) n FROM workers WHERE status = 'pending'`).get().n,
    };
  }
  next();
});

/* ---------- Auth ---------- */

router.get('/login', (req, res) => res.render('admin/login', { title: 'Admin login', error: null, email: '' }));

router.post('/login', (req, res) => {
  const ok = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const { email = '', password = '' } = req.body;
  if (ok(email.trim().toLowerCase(), ADMIN_EMAIL().toLowerCase()) && ok(password, ADMIN_PASSWORD())) {
    req.session.admin = { email: ADMIN_EMAIL() };
    return res.redirect('/admin');
  }
  res.render('admin/login', { title: 'Admin login', error: 'Wrong email or password.', email });
});

router.get('/logout', (req, res) => { delete req.session.admin; res.redirect('/admin/login'); });

router.use(h.requireAdmin);

/* ---------- Dashboard ---------- */

router.get('/', (req, res) => {
  const today = h.todayISO();
  const count = sql => db.prepare(sql).get().n;
  const stats = {
    todayBookings: db.prepare(`SELECT COUNT(*) n FROM bookings WHERE service_date = ? AND status != 'pending_payment'`).get(today).n,
    activeNow: count(`SELECT COUNT(*) n FROM bookings WHERE status IN ('en_route','arrived','in_progress')`),
    searching: count(`SELECT COUNT(*) n FROM bookings WHERE status = 'searching'`),
    unassigned: count(`SELECT COUNT(*) n FROM bookings WHERE status = 'unassigned'`),
    online: count(`SELECT COUNT(*) n FROM workers WHERE online = 1 AND status = 'approved'`),
    approved: count(`SELECT COUNT(*) n FROM workers WHERE status = 'approved'`),
    pendingApprovals: count(`SELECT COUNT(*) n FROM workers WHERE status = 'pending'`),
  };
  const money = db.prepare(`SELECT COALESCE(SUM(total),0) gmv, COALESCE(SUM(commission),0) commission,
    COALESCE(SUM(platform_fee + visit_fee),0) fees, COUNT(*) jobs, ROUND(AVG(rating),2) rating
    FROM bookings WHERE status = 'completed' AND date(completed_at) >= ?`).get(h.todayISO(-6));
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = h.todayISO(-i);
    const r = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(total),0) amt FROM bookings WHERE date(paid_at) = ? AND payment_status != 'pending'`).get(d);
    days.push({ label: h.prettyDate(d).split(',')[0] + ' ' + d.slice(8), ...r });
  }
  const attention = db.prepare(`SELECT b.*, ar.locality, (SELECT GROUP_CONCAT(name, ', ') FROM booking_items WHERE booking_id = b.id) items
    FROM bookings b LEFT JOIN areas ar ON ar.pincode = b.pincode WHERE b.status IN ('unassigned','searching') ORDER BY b.paid_at`).all();
  const recent = db.prepare(`SELECT b.*, c.name customer, w.name worker FROM bookings b JOIN customers c ON c.id = b.customer_id
    LEFT JOIN workers w ON w.id = b.worker_id WHERE b.status != 'pending_payment' ORDER BY b.id DESC LIMIT 8`).all();
  const mapBookings = db.prepare(`SELECT code, lat, lng, status, slot FROM bookings WHERE service_date = ? AND status NOT IN ('pending_payment','cancelled') AND lat IS NOT NULL`).all(today);
  const mapWorkers = db.prepare(`SELECT name, lat, lng, live_lat, live_lng, live_at, online FROM workers WHERE status = 'approved' AND lat IS NOT NULL`).all().map(w => ({ name: w.name, online: w.online, ...h.workerPosition(w) }));
  res.render('admin/dashboard', { title: 'Dashboard', stats, money, days, attention, recent, mapBookings, mapWorkers });
});

/* ---------- Bookings ---------- */

router.get('/bookings', (req, res) => {
  const { status = '', q = '', date = '' } = req.query;
  const where = [`b.status != 'pending_payment'`];
  const args = [];
  if (status) { where.push('b.status = ?'); args.push(status); }
  if (date) { where.push('b.service_date = ?'); args.push(date); }
  if (q) { where.push('(b.code LIKE ? OR c.phone LIKE ? OR c.name LIKE ? OR w.name LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`); }
  const bookings = db.prepare(`SELECT b.*, c.name customer, c.phone customer_phone, w.name worker, ar.locality,
    (SELECT GROUP_CONCAT(name, ', ') FROM booking_items WHERE booking_id = b.id) items
    FROM bookings b JOIN customers c ON c.id = b.customer_id LEFT JOIN workers w ON w.id = b.worker_id LEFT JOIN areas ar ON ar.pincode = b.pincode
    WHERE ${where.join(' AND ')} ORDER BY b.service_date DESC, b.slot DESC LIMIT 200`).all(...args);
  const counts = Object.fromEntries(db.prepare(`SELECT status, COUNT(*) n FROM bookings WHERE status != 'pending_payment' GROUP BY status`).all().map(r => [r.status, r.n]));
  res.render('admin/bookings', { title: 'Bookings', bookings, counts, filter: { status, q, date } });
});

const fullBooking = code => db.prepare(`SELECT b.*, c.name customer, c.phone customer_phone, c.email customer_email, cat.name cat_name,
  w.name worker, w.phone worker_phone, a.house, a.street, a.landmark, ar.locality, ar.city
  FROM bookings b JOIN customers c ON c.id = b.customer_id JOIN categories cat ON cat.id = b.category_id LEFT JOIN workers w ON w.id = b.worker_id
  LEFT JOIN addresses a ON a.id = b.address_id LEFT JOIN areas ar ON ar.pincode = b.pincode WHERE b.code = ?`).get(code);

router.get('/bookings/:code', (req, res, next) => {
  const booking = fullBooking(req.params.code);
  if (!booking) return next();
  const items = db.prepare('SELECT * FROM booking_items WHERE booking_id = ?').all(booking.id);
  const events = db.prepare('SELECT * FROM booking_events WHERE booking_id = ? ORDER BY id').all(booking.id);
  const offers = db.prepare('SELECT o.*, w.name FROM offers o JOIN workers w ON w.id = o.worker_id WHERE booking_id = ? ORDER BY o.id').all(booking.id);
  const messages = db.prepare('SELECT * FROM notifications WHERE booking_id = ? ORDER BY id').all(booking.id);
  const options = ['completed', 'cancelled', 'in_progress', 'arrived', 'pending_payment'].includes(booking.status) ? [] : dispatch.eligibleForManual(booking);
  res.render('admin/booking', { title: 'Booking ' + booking.code, booking, items, events, offers, messages, options, refund: h.refundFor(booking) });
});

router.post('/bookings/:code/assign', (req, res, next) => {
  const b = fullBooking(req.params.code);
  const w = db.prepare(`SELECT * FROM workers WHERE id = ? AND status = 'approved'`).get(req.body.worker_id);
  if (!b || !w || ['completed', 'cancelled', 'in_progress', 'arrived'].includes(b.status)) return next();
  db.transaction(() => {
    db.prepare(`UPDATE offers SET response = 'withdrawn' WHERE booking_id = ? AND response = 'pending'`).run(b.id);
    db.prepare(`UPDATE bookings SET status = 'assigned', worker_id = ?, assigned_at = datetime('now','localtime') WHERE id = ?`).run(w.id, b.id);
  })();
  h.logEvent(b.id, 'assigned', `${w.name} assigned by ops`, 'admin');
  req.flash('success', `${w.name} assigned to ${b.code}.`);
  res.redirect('/admin/bookings/' + b.code);
});

router.post('/bookings/:code/redispatch', (req, res, next) => {
  const b = fullBooking(req.params.code);
  if (!b || ['completed', 'cancelled', 'in_progress', 'arrived', 'pending_payment'].includes(b.status)) return next();
  dispatch.release(b.id, 'Sent back to automatic matching by ops', 'admin');
  req.flash('success', 'Booking sent back to automatic matching.');
  res.redirect('/admin/bookings/' + b.code);
});

router.post('/bookings/:code/cancel', async (req, res, next) => {
  try {
    const b = fullBooking(req.params.code);
    if (!b || ['completed', 'cancelled'].includes(b.status)) return next();
    const refund = b.payment_status === 'paid' ? Math.min(b.total, Math.max(0, Number(req.body.refund) || 0)) : 0;
    if (refund > 0 && razorpay.enabled && b.payment_ref && !b.payment_ref.startsWith('TEST')) await razorpay.refund(b.payment_ref, refund);
    db.prepare(`UPDATE bookings SET status = 'cancelled', cancelled_at = datetime('now','localtime'), cancel_reason = ?, refund_amount = ?,
      payment_status = CASE WHEN ? > 0 THEN 'refunded' ELSE payment_status END WHERE id = ?`).run(req.body.reason || 'Cancelled by ops', refund, refund, b.id);
    db.prepare(`UPDATE offers SET response = 'withdrawn' WHERE booking_id = ? AND response = 'pending'`).run(b.id);
    h.logEvent(b.id, 'cancelled', `Cancelled by ops. Refund ${h.rupees(refund)}${req.body.reason ? ' — ' + req.body.reason : ''}`, 'admin');
    req.flash('success', `Booking cancelled, refund ${h.rupees(refund)}.`);
    res.redirect('/admin/bookings/' + b.code);
  } catch (e) { next(e); }
});

/* ---------- Professionals ---------- */

router.get('/workers', (req, res) => {
  const status = req.query.status || '';
  const workers = db.prepare(`SELECT w.*, (SELECT COUNT(*) FROM bookings WHERE worker_id = w.id AND status IN ('assigned','en_route','arrived','in_progress')) active_jobs,
    (SELECT COALESCE(SUM(worker_earning),0) FROM bookings WHERE worker_id = w.id AND status = 'completed' AND payout_id IS NULL) due
    FROM workers w ${status ? 'WHERE w.status = ?' : ''} ORDER BY CASE w.status WHEN 'pending' THEN 0 ELSE 1 END, w.name`).all(...(status ? [status] : []));
  const counts = Object.fromEntries(db.prepare('SELECT status, COUNT(*) n FROM workers GROUP BY status').all().map(r => [r.status, r.n]));
  res.render('admin/workers', { title: 'Professionals', workers, counts, status, categories: db.prepare('SELECT * FROM categories').all() });
});

router.get('/workers/:id', (req, res, next) => {
  const worker = db.prepare('SELECT * FROM workers WHERE id = ?').get(req.params.id);
  if (!worker) return next();
  const jobs = db.prepare(`SELECT b.*, (SELECT GROUP_CONCAT(name, ', ') FROM booking_items WHERE booking_id = b.id) items FROM bookings b WHERE worker_id = ? ORDER BY b.id DESC LIMIT 20`).all(worker.id);
  const offerStats = db.prepare(`SELECT COUNT(*) total, SUM(response = 'accepted') accepted, SUM(response = 'declined') declined, SUM(response = 'expired') expired FROM offers WHERE worker_id = ?`).get(worker.id);
  res.render('admin/worker', { title: worker.name, worker, jobs, offerStats, categories: db.prepare('SELECT * FROM categories ORDER BY sort').all(), areas: db.prepare('SELECT * FROM areas ORDER BY city, locality').all() });
});

router.post('/workers/:id/status', (req, res, next) => {
  const w = db.prepare('SELECT * FROM workers WHERE id = ?').get(req.params.id);
  const status = req.body.status;
  if (!w || !['approved', 'rejected', 'suspended'].includes(status)) return next();
  if (status === 'rejected' && !req.body.reason) { req.flash('error', 'Give a reason so the applicant knows what to fix.'); return res.redirect('/admin/workers/' + w.id); }
  db.prepare(`UPDATE workers SET status = ?, reject_reason = ?, online = CASE WHEN ? = 'approved' THEN online ELSE 0 END,
    approved_at = CASE WHEN ? = 'approved' AND approved_at IS NULL THEN datetime('now','localtime') ELSE approved_at END WHERE id = ?`)
    .run(status, status === 'rejected' ? req.body.reason : null, status, status, w.id);
  notify.partnerStatus(db.prepare('SELECT * FROM workers WHERE id = ?').get(w.id)).catch(() => {});
  req.flash('success', `${w.name} is now ${status}.`);
  res.redirect('/admin/workers/' + w.id);
});

router.post('/workers/:id', (req, res, next) => {
  const w = db.prepare('SELECT * FROM workers WHERE id = ?').get(req.params.id);
  if (!w) return next();
  const skills = [].concat(req.body.skills || []);
  const pins = [].concat(req.body.pincodes || []);
  if (!skills.length || !pins.length) { req.flash('error', 'Keep at least one skill and one area.'); return res.redirect('/admin/workers/' + w.id); }
  db.prepare('UPDATE workers SET skills = ?, pincodes = ? WHERE id = ?').run(skills.join(','), pins.join(','), w.id);
  req.flash('success', 'Skills and areas updated.');
  res.redirect('/admin/workers/' + w.id);
});

/* ---------- Customers ---------- */

router.get('/customers', (req, res) => {
  const q = req.query.q || '';
  const customers = db.prepare(`SELECT c.*, COUNT(b.id) bookings, COALESCE(SUM(CASE WHEN b.payment_status = 'paid' THEN b.total END),0) spent, MAX(b.service_date) last
    FROM customers c LEFT JOIN bookings b ON b.customer_id = c.id AND b.status != 'pending_payment'
    ${q ? 'WHERE c.phone LIKE ? OR c.name LIKE ? OR c.email LIKE ?' : ''} GROUP BY c.id ORDER BY c.id DESC`).all(...(q ? [`%${q}%`, `%${q}%`, `%${q}%`] : []));
  res.render('admin/customers', { title: 'Customers', customers, q });
});

/* ---------- Services ---------- */

router.get('/services', (req, res) => {
  const categories = db.prepare('SELECT * FROM categories ORDER BY sort').all().map(c => ({
    ...c,
    services: db.prepare(`SELECT s.*, (SELECT GROUP_CONCAT(label || ': Rs ' || price, ' · ') FROM variants WHERE service_id = s.id) prices FROM services s WHERE category_id = ? ORDER BY name`).all(c.id),
  }));
  res.render('admin/services', { title: 'Services & prices', categories });
});

router.get('/services/:id', (req, res, next) => {
  const isNew = req.params.id === 'new';
  const service = isNew ? { id: 'new', name: '', description: '', duration_min: 60, includes: '', excludes: '', active: 1, category_id: Number(req.query.category) || 1 }
    : db.prepare('SELECT * FROM services WHERE id = ?').get(req.params.id);
  if (!service) return next();
  const variants = isNew ? [] : db.prepare('SELECT * FROM variants WHERE service_id = ? ORDER BY price').all(service.id);
  res.render('admin/service', { title: isNew ? 'New service' : service.name, service, variants, isNew, categories: db.prepare('SELECT * FROM categories ORDER BY sort').all() });
});

router.post('/services/:id', (req, res, next) => catalogUpload(req, res, err => {
  if (err) { req.flash('error', err.code === 'LIMIT_FILE_SIZE' ? 'Each photo must be under 5 MB.' : 'Photo upload failed. Use JPG, PNG or WebP.'); return res.redirect('/admin/services/' + req.params.id); }
  next();
}), (req, res) => {
  const b = req.body;
  const files = Object.fromEntries((req.files || []).map(f => [f.fieldname, f.filename]));
  const labels = [].concat(b.v_label || []);
  const prices = [].concat(b.v_price || []);
  const ids = [].concat(b.v_id || []);
  const rows = labels.map((l, i) => ({ id: ids[i], label: l.trim(), price: Math.round(Number(prices[i])) })).filter(r => r.label && r.price > 0);
  if (!b.name || !rows.length) { Object.values(files).forEach(removeCatalogFile); req.flash('error', 'A service needs a name and at least one option with a price.'); return res.redirect('/admin/services/' + req.params.id); }
  const slug = b.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  const id = db.transaction(() => {
    let sid = req.params.id;
    const vals = [Number(b.category_id), b.name.trim(), b.description || '', Number(b.duration_min) || 60, (b.includes || '').split('\n').map(s => s.trim()).filter(Boolean).join('|'), (b.excludes || '').split('\n').map(s => s.trim()).filter(Boolean).join('|'), b.active ? 1 : 0];
    if (sid === 'new') {
      const taken = db.prepare('SELECT 1 FROM services WHERE slug = ?').get(slug);
      sid = db.prepare('INSERT INTO services (category_id, name, description, duration_min, includes, excludes, active, slug) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(...vals, taken ? `${slug}-${Date.now() % 10000}` : slug).lastInsertRowid;
    } else {
      db.prepare('UPDATE services SET category_id = ?, name = ?, description = ?, duration_min = ?, includes = ?, excludes = ?, active = ? WHERE id = ?').run(...vals, sid);
    }
    const keep = rows.filter(r => r.id && r.id !== 'new').map(r => Number(r.id));
    const existing = db.prepare('SELECT id FROM variants WHERE service_id = ?').all(sid).map(r => r.id);
    for (const vid of existing) {
      if (keep.includes(vid)) continue;
      const used = db.prepare('SELECT 1 FROM booking_items WHERE variant_id = ? LIMIT 1').get(vid);
      if (!used) db.prepare('DELETE FROM variants WHERE id = ?').run(vid);
    }
    for (const r of rows) {
      if (r.id && r.id !== 'new') db.prepare('UPDATE variants SET label = ?, price = ? WHERE id = ? AND service_id = ?').run(r.label, r.price, r.id, sid);
      else db.prepare('INSERT INTO variants (service_id, label, price) VALUES (?, ?, ?)').run(sid, r.label, r.price);
    }
    // Photos: a new upload replaces the old one; a ticked "remove" goes back to the illustration.
    const setPhoto = (table, id, field, removeKey) => {
      const old = db.prepare(`SELECT image FROM ${table} WHERE id = ?`).get(id);
      if (!old) return;
      if (files[field]) { db.prepare(`UPDATE ${table} SET image = ? WHERE id = ?`).run(files[field], id); removeCatalogFile(old.image); delete files[field]; }
      else if (b[removeKey]) { db.prepare(`UPDATE ${table} SET image = NULL WHERE id = ?`).run(id); removeCatalogFile(old.image); }
    };
    setPhoto('services', sid, 'service_photo', 'service_photo_remove');
    for (const vid of db.prepare('SELECT id FROM variants WHERE service_id = ?').all(sid).map(r => r.id)) setPhoto('variants', vid, 'v_photo_' + vid, 'v_photo_remove_' + vid);
    return sid;
  })();
  Object.values(files).forEach(removeCatalogFile); // uploads for rows that no longer exist
  req.flash('success', 'Service saved.');
  res.redirect('/admin/services/' + id);
});

/* ---------- Areas ---------- */

router.get('/areas', (req, res) => {
  const areas = db.prepare(`SELECT ar.*, (SELECT COUNT(*) FROM workers w WHERE w.status = 'approved' AND (',' || w.pincodes || ',') LIKE '%,' || ar.pincode || ',%') workers,
    (SELECT COUNT(*) FROM bookings b WHERE b.pincode = ar.pincode AND b.status != 'pending_payment') bookings FROM areas ar ORDER BY city, locality`).all();
  res.render('admin/areas', { title: 'Service areas', areas, slotTimes: setting('slot_times'), capacity: num('slot_capacity') });
});

router.post('/areas', (req, res) => {
  const { pincode = '', locality = '', city = '', lat, lng } = req.body;
  if (!/^\d{6}$/.test(pincode.trim()) || !locality.trim() || !city.trim()) { req.flash('error', 'Enter a 6-digit pincode, locality and city.'); return res.redirect('/admin/areas'); }
  db.prepare(`INSERT INTO areas (pincode, locality, city, lat, lng) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(pincode) DO UPDATE SET locality = excluded.locality, city = excluded.city, lat = excluded.lat, lng = excluded.lng`)
    .run(pincode.trim(), locality.trim(), city.trim(), lat ? Number(lat) : null, lng ? Number(lng) : null);
  req.flash('success', `${locality} (${pincode}) saved.`);
  res.redirect('/admin/areas');
});

router.post('/areas/:pin/toggle', (req, res) => {
  db.prepare('UPDATE areas SET active = 1 - active WHERE pincode = ?').run(req.params.pin);
  res.redirect('/admin/areas');
});

/* ---------- Coupons ---------- */

router.get('/coupons', (req, res) => {
  res.render('admin/coupons', { title: 'Coupons', coupons: db.prepare('SELECT * FROM coupons ORDER BY active DESC, code').all() });
});

router.post('/coupons', (req, res) => {
  const b = req.body;
  const code = String(b.code || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{3,15}$/.test(code) || !(Number(b.value) > 0)) { req.flash('error', 'Use 3–15 letters/numbers for the code and a value above 0.'); return res.redirect('/admin/coupons'); }
  if (b.kind === 'pct' && Number(b.value) > 90) { req.flash('error', 'Percentage discount cannot be more than 90%.'); return res.redirect('/admin/coupons'); }
  db.prepare(`INSERT INTO coupons (code, kind, value, max_discount, min_order, max_uses, description, first_only) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET kind = excluded.kind, value = excluded.value, max_discount = excluded.max_discount, min_order = excluded.min_order, max_uses = excluded.max_uses, description = excluded.description, first_only = excluded.first_only`)
    .run(code, b.kind === 'pct' ? 'pct' : 'flat', Number(b.value), Number(b.max_discount) || null, Number(b.min_order) || 0, Number(b.max_uses) || null, b.description || null, b.first_only ? 1 : 0);
  req.flash('success', `Coupon ${code} saved.`);
  res.redirect('/admin/coupons');
});

router.post('/coupons/:code/toggle', (req, res) => {
  db.prepare('UPDATE coupons SET active = 1 - active WHERE code = ?').run(req.params.code);
  res.redirect('/admin/coupons');
});

/* ---------- Payouts ---------- */

router.get('/payouts', (req, res) => {
  const due = db.prepare(`SELECT w.id, w.name, w.phone, w.bank_name, w.account_last4, w.ifsc, COUNT(b.id) jobs, SUM(b.item_total) gross, SUM(b.commission) commission, SUM(b.worker_earning) net,
    MIN(date(b.completed_at)) first, MAX(date(b.completed_at)) last
    FROM bookings b JOIN workers w ON w.id = b.worker_id WHERE b.status = 'completed' AND b.payout_id IS NULL GROUP BY w.id ORDER BY net DESC`).all();
  const payouts = db.prepare('SELECT p.*, w.name, w.bank_name, w.account_last4 FROM payouts p JOIN workers w ON w.id = p.worker_id ORDER BY p.id DESC LIMIT 100').all();
  res.render('admin/payouts', { title: 'Payouts', due, payouts });
});

router.post('/payouts/generate', (req, res) => {
  const due = db.prepare(`SELECT worker_id, COUNT(*) jobs, SUM(item_total) gross, SUM(commission) commission, SUM(worker_earning) net,
    MIN(date(completed_at)) first, MAX(date(completed_at)) last FROM bookings WHERE status = 'completed' AND payout_id IS NULL GROUP BY worker_id`).all();
  if (!due.length) { req.flash('warn', 'No completed jobs waiting for payout.'); return res.redirect('/admin/payouts'); }
  db.transaction(() => {
    for (const d of due) {
      const pid = db.prepare('INSERT INTO payouts (worker_id, period_start, period_end, jobs, gross, commission, net) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(d.worker_id, d.first, d.last, d.jobs, d.gross, d.commission, d.net).lastInsertRowid;
      db.prepare(`UPDATE bookings SET payout_id = ? WHERE worker_id = ? AND status = 'completed' AND payout_id IS NULL`).run(pid, d.worker_id);
    }
  })();
  req.flash('success', `${due.length} payout statement(s) created. Transfer the money, then mark each one as paid.`);
  res.redirect('/admin/payouts');
});

router.post('/payouts/:id/paid', (req, res, next) => {
  const p = db.prepare(`SELECT * FROM payouts WHERE id = ? AND status = 'pending'`).get(req.params.id);
  if (!p) return next();
  const ref = String(req.body.reference || '').trim();
  if (!ref) { req.flash('error', 'Enter the bank transfer reference (UTR) before marking as paid.'); return res.redirect('/admin/payouts'); }
  db.prepare(`UPDATE payouts SET status = 'paid', reference = ?, paid_at = datetime('now','localtime') WHERE id = ?`).run(ref, p.id);
  const worker = db.prepare('SELECT * FROM workers WHERE id = ?').get(p.worker_id);
  notify.payoutPaid({ ...p, reference: ref }, worker).catch(() => {});
  req.flash('success', `Payout to ${worker.name} marked as paid.`);
  res.redirect('/admin/payouts');
});

router.get('/payouts.csv', (req, res) => {
  const rows = db.prepare(`SELECT p.id, w.name, w.phone, w.bank_name, w.ifsc, w.account_last4, p.period_start, p.period_end, p.jobs, p.gross, p.commission, p.net, p.status, p.reference, p.paid_at
    FROM payouts p JOIN workers w ON w.id = p.worker_id ORDER BY p.id`).all();
  const head = 'Payout ID,Name,Phone,Bank,IFSC,Account (last 4),From,To,Jobs,Gross,Commission,Net,Status,UTR,Paid at';
  const esc = v => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="payouts-${h.todayISO()}.csv"`);
  res.send([head, ...rows.map(r => Object.values(r).map(esc).join(','))].join('\n'));
});

/* ---------- Messages ---------- */

router.get('/messages', (req, res) => {
  const channel = req.query.channel || '';
  const messages = db.prepare(`SELECT n.*, b.code FROM notifications n LEFT JOIN bookings b ON b.id = n.booking_id ${channel ? 'WHERE n.channel = ?' : ''} ORDER BY n.id DESC LIMIT 200`).all(...(channel ? [channel] : []));
  res.render('admin/messages', { title: 'Messages', messages, channel });
});

router.get('/messages/:id', (req, res, next) => {
  const m = db.prepare('SELECT * FROM notifications WHERE id = ?').get(req.params.id);
  if (!m) return next();
  res.set('Content-Security-Policy', 'sandbox; default-src \'none\'; style-src \'unsafe-inline\'; img-src *');
  if (m.channel === 'email') return res.type('html').send(m.body);
  res.type('text').send(m.body);
});

/* ---------- Settings ---------- */

const SETTING_LABELS = {
  commission_pct: ['Commission on each job (%)', 'number'],
  platform_fee: ['Platform fee per booking (Rs)', 'number'],
  gst_pct: ['GST on fees (%)', 'number'],
  min_order: ['Minimum order before visit fee applies (Rs)', 'number'],
  visit_fee: ['Visit fee for small orders (Rs)', 'number'],
  free_cancel_hours: ['Free cancellation until (hours before slot)', 'number'],
  cancel_fee: ['Late cancellation fee (Rs)', 'number'],
  offer_timeout_sec: ['Time a professional gets to accept (seconds)', 'number'],
  max_offers: ['Offers before flagging for ops', 'number'],
  search_window_min: ['Minutes to search before flagging for ops', 'number'],
  match_radius_km: ['Matching radius (km)', 'number'],
  simulate_travel: ['Demo: move the professional on the map when their GPS is off (1 = on, 0 = off)', 'number'],
  travel_sim_minutes: ['Demo: minutes the simulated trip takes', 'number'],
  slot_times: ['Slot start times (comma separated, 24h)', 'text'],
  slot_capacity: ['Bookings allowed per slot per pincode', 'number'],
  booking_days_ahead: ['Days customers can book ahead', 'number'],
  support_phone: ['Support phone', 'text'],
  support_email: ['Support email', 'text'],
};

router.get('/settings', (req, res) => {
  const values = Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map(k => [k, setting(k)]));
  const env = process.env;
  const integrations = [
    { name: 'Razorpay payments', on: razorpay.enabled, detail: razorpay.enabled ? (razorpay.testMode ? 'Test keys (rzp_test_…) — no real money moves' : 'LIVE keys — real payments') : 'Not connected — built-in test checkout is used', keys: 'RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET' },
    { name: 'Email', on: smtp.enabled || brevo.enabled, detail: smtp.enabled ? `SMTP (${env.SMTP_HOST || 'smtp.gmail.com'}) from ${env.SMTP_USER}` : brevo.enabled ? `Brevo, from ${env.BREVO_SENDER_EMAIL}` : 'Not connected — emails are saved under Messages', keys: 'SMTP_USER, SMTP_PASS (Gmail App Password) or BREVO_API_KEY, BREVO_SENDER_EMAIL' },
    { name: 'SMS', on: brevo.smsEnabled || msg91.enabled, detail: msg91.enabled ? 'MSG91 for OTP' : brevo.smsEnabled ? 'Brevo SMS' : 'Not connected — SMS saved under Messages, OTP shown on screen', keys: 'BREVO_SMS_SENDER or MSG91_AUTH_KEY, MSG91_OTP_TEMPLATE_ID' },
    { name: 'Maps', on: Boolean(env.GOOGLE_MAPS_API_KEY), detail: env.GOOGLE_MAPS_API_KEY ? 'Google Maps with Google address search' : 'Free map (OpenFreeMap, OpenStreetMap data, no key) with OpenStreetMap address search', keys: 'GOOGLE_MAPS_API_KEY' },
  ];
  res.render('admin/settings', { title: 'Settings', values, labels: SETTING_LABELS, integrations });
});

router.post('/settings', (req, res) => {
  const errors = [];
  for (const [k, [label, type]] of Object.entries(SETTING_LABELS)) {
    if (req.body[k] === undefined) continue;
    const v = String(req.body[k]).trim();
    if (type === 'number' && !(Number(v) >= 0)) { errors.push(label); continue; }
    if (k === 'slot_times' && !v.split(',').every(t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t.trim()))) { errors.push(label + ' (use HH:MM)'); continue; }
    setSetting(k, k === 'slot_times' ? v.split(',').map(t => t.trim()).join(',') : v);
  }
  if (errors.length) req.flash('error', 'Not saved: ' + errors.join(', '));
  else req.flash('success', 'Settings saved.');
  res.redirect('/admin/settings');
});

module.exports = router;
