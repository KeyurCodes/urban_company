const path = require('path');
const express = require('express');
const multer = require('multer');
const { db, num } = require('../db');
const h = require('../helpers');
const dispatch = require('../dispatch');
const notify = require('../notify');

const router = express.Router();

const upload = multer({
  storage: multer.diskStorage({
    destination: path.join(__dirname, '..', '..', 'uploads'),
    filename: (req, file, cb) => cb(null, `${Date.now()}-${file.fieldname}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, /\.(jpe?g|png|pdf|webp)$/i.test(file.originalname)),
});

router.use((req, res, next) => {
  res.locals.worker = req.session.workerId ? db.prepare('SELECT * FROM workers WHERE id = ?').get(req.session.workerId) : null;
  next();
});

const categories = () => db.prepare('SELECT * FROM categories ORDER BY sort').all();
const areas = () => db.prepare('SELECT * FROM areas WHERE active = 1 ORDER BY city, locality').all();

router.get('/', (req, res) => {
  if (req.session.workerId) return res.redirect('/partner/home');
  res.render('partner/landing', { title: 'Become a partner', categories: categories() });
});

/* ---------- Registration ---------- */

router.get('/register', (req, res) => {
  res.render('partner/register', { title: 'Partner registration', categories: categories(), areas: areas(), form: {}, error: null });
});

const docFields = upload.fields([{ name: 'photo' }, { name: 'aadhaar_file' }, { name: 'pan_file' }, { name: 'police_file' }]);

router.post('/register', docFields, (req, res) => {
  const b = req.body;
  const files = req.files || {};
  const phone = String(b.phone || '').replace(/\D/g, '').slice(-10);
  const skills = [].concat(b.skills || []);
  const pins = [].concat(b.pincodes || []);
  const fail = error => res.render('partner/register', { title: 'Partner registration', categories: categories(), areas: areas(), form: b, error });

  if (!b.name || phone.length !== 10) return fail('Please enter your full name and a 10-digit mobile number.');
  if (db.prepare('SELECT 1 FROM workers WHERE phone = ?').get(phone)) return fail('This mobile number is already registered. Please log in instead.');
  if (!skills.length) return fail('Choose at least one type of work you do.');
  if (!pins.length) return fail('Choose at least one area where you can work.');
  if (!/^\d{4}$/.test(b.aadhaar_last4 || '')) return fail('Enter the last 4 digits of your Aadhaar.');
  if (!files.aadhaar_file || !files.photo) return fail('Please upload your photo and Aadhaar card.');
  if (!b.agree) return fail('Please accept the partner terms to continue.');

  const home = db.prepare('SELECT * FROM areas WHERE pincode = ?').get(b.home_pincode) || db.prepare('SELECT * FROM areas WHERE pincode = ?').get(pins[0]);
  const f = k => (files[k] ? files[k][0].filename : null);
  const acct = String(b.account_number || '').replace(/\D/g, '');

  const id = db.prepare(`INSERT INTO workers (name, phone, email, gender, dob, home_pincode, skills, pincodes, experience_years, languages,
    aadhaar_last4, pan, bank_name, account_last4, ifsc, photo, aadhaar_file, pan_file, police_file, lat, lng)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    b.name.trim(), phone, b.email || null, b.gender || null, b.dob || null, home?.pincode || null, skills.join(','), pins.join(','),
    Number(b.experience_years) || 0, b.languages || null, b.aadhaar_last4, (b.pan || '').toUpperCase() || null, b.bank_name || null,
    acct.slice(-4) || null, (b.ifsc || '').toUpperCase() || null, f('photo'), f('aadhaar_file'), f('pan_file'), f('police_file'), home?.lat ?? null, home?.lng ?? null,
  ).lastInsertRowid;

  req.session.workerId = id;
  notify.partnerStatus(db.prepare('SELECT * FROM workers WHERE id = ?').get(id)).catch(() => {});
  req.flash('success', 'Application submitted. Our team will verify your documents within 48 hours.');
  res.redirect('/partner/home');
});

/* ---------- Login ---------- */

router.get('/login', (req, res) => res.render('partner/login', { title: 'Partner login', step: 'phone', phone: '', testOtp: null }));

router.post('/login', async (req, res) => {
  const phone = String(req.body.phone || '').replace(/\D/g, '').slice(-10);
  const worker = db.prepare('SELECT * FROM workers WHERE phone = ?').get(phone);
  if (req.body.code === undefined) {
    if (!worker) return res.render('partner/login', { title: 'Partner login', step: 'phone', phone, testOtp: null, error: 'No partner account with this number. Register first.' });
    const code = h.otp(4);
    db.prepare(`INSERT INTO otps (phone, purpose, code, expires_at) VALUES (?, 'partner', ?, ?)
      ON CONFLICT(phone, purpose) DO UPDATE SET code = excluded.code, expires_at = excluded.expires_at`).run(phone, code, Date.now() + 5 * 60000);
    const sent = await notify.otp(phone, code, 'partner');
    return res.render('partner/login', { title: 'Partner login', step: 'code', phone, testOtp: sent ? null : code });
  }
  const row = db.prepare(`SELECT * FROM otps WHERE phone = ? AND purpose = 'partner'`).get(phone);
  if (!worker || !row || row.code !== String(req.body.code).trim() || row.expires_at < Date.now()) {
    return res.render('partner/login', { title: 'Partner login', step: 'code', phone, testOtp: null, error: 'That code is wrong or has expired.' });
  }
  db.prepare(`DELETE FROM otps WHERE phone = ? AND purpose = 'partner'`).run(phone);
  req.session.workerId = worker.id;
  res.redirect('/partner/home');
});

router.get('/logout', (req, res) => {
  if (req.session.workerId) db.prepare('UPDATE workers SET online = 0 WHERE id = ?').run(req.session.workerId);
  delete req.session.workerId;
  res.redirect('/partner/login');
});

/* ---------- Home & offers ---------- */

const jobRow = `SELECT b.*, c.name cat_name, cu.name customer_name, a.house, a.street, a.landmark, ar.locality,
  (SELECT GROUP_CONCAT(name || ' x' || qty, ', ') FROM booking_items WHERE booking_id = b.id) items
  FROM bookings b JOIN categories c ON c.id = b.category_id JOIN customers cu ON cu.id = b.customer_id
  LEFT JOIN addresses a ON a.id = b.address_id LEFT JOIN areas ar ON ar.pincode = b.pincode`;

router.get('/home', h.requireWorker, (req, res) => {
  const wid = req.session.workerId;
  const today = h.todayISO();
  const active = db.prepare(`${jobRow} WHERE b.worker_id = ? AND b.status IN ('assigned','en_route','arrived','in_progress') ORDER BY b.service_date, b.slot`).all(wid);
  const stats = db.prepare(`SELECT COUNT(*) jobs, COALESCE(SUM(worker_earning),0) earned FROM bookings WHERE worker_id = ? AND status = 'completed' AND date(completed_at) = ?`).get(wid, today);
  const week = db.prepare(`SELECT COUNT(*) jobs, COALESCE(SUM(worker_earning),0) earned FROM bookings WHERE worker_id = ? AND status = 'completed' AND date(completed_at) >= ?`).get(wid, h.todayISO(-6));
  res.render('partner/home', { title: 'Partner home', active, stats, week, today, offerTimeout: num('offer_timeout_sec') });
});

// Phone GPS from the partner app while online or on a job.
router.post('/api/location', h.requireWorker, (req, res) => {
  const lat = Number(req.body.lat), lng = Number(req.body.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return res.status(400).json({ ok: false });
  db.prepare('UPDATE workers SET live_lat = ?, live_lng = ?, live_at = ? WHERE id = ?').run(lat, lng, Date.now(), req.session.workerId);
  res.json({ ok: true });
});

router.post('/online', h.requireWorker, (req, res) => {
  const w = res.locals.worker;
  if (w.status !== 'approved') return res.redirect('/partner/home');
  const online = req.body.online === '1' ? 1 : 0;
  db.prepare('UPDATE workers SET online = ? WHERE id = ?').run(online, w.id);
  if (online) dispatch.sweep();
  res.redirect('/partner/home');
});

router.get('/api/offer', h.requireWorker, (req, res) => {
  const o = db.prepare(`SELECT o.*, b.code, b.service_date, b.slot, b.duration_min, b.item_total, ar.locality, b.pincode,
    (SELECT GROUP_CONCAT(name || ' x' || qty, ', ') FROM booking_items WHERE booking_id = b.id) items
    FROM offers o JOIN bookings b ON b.id = o.booking_id LEFT JOIN areas ar ON ar.pincode = b.pincode
    WHERE o.worker_id = ? AND o.response = 'pending' AND o.expires_at > ? ORDER BY o.id DESC LIMIT 1`).get(req.session.workerId, Date.now());
  if (!o) return res.json({ offer: null });
  const earning = o.item_total - Math.round(o.item_total * num('commission_pct') / 100);
  res.json({
    offer: {
      id: o.id, items: o.items, area: `${o.locality}, ${o.pincode}`, when: `${h.prettyDate(o.service_date)}, ${h.prettySlot(o.slot)}`,
      duration: o.duration_min, earning: h.rupees(earning), distance: o.distance_km, secondsLeft: Math.max(0, Math.round((o.expires_at - Date.now()) / 1000)),
    },
  });
});

router.post('/offers/:id/accept', h.requireWorker, (req, res) => {
  const r = dispatch.accept(Number(req.params.id), req.session.workerId);
  if (!r.ok) { req.flash('error', r.error); return res.redirect('/partner/home'); }
  const code = db.prepare('SELECT code FROM bookings WHERE id = ?').get(r.bookingId).code;
  req.flash('success', 'Job accepted. Please reach on time.');
  res.redirect('/partner/jobs/' + code);
});

router.post('/offers/:id/decline', h.requireWorker, (req, res) => {
  dispatch.decline(Number(req.params.id), req.session.workerId);
  res.redirect('/partner/home');
});

/* ---------- Jobs ---------- */

const ownJob = req => db.prepare(`${jobRow} WHERE b.code = ? AND b.worker_id = ?`).get(req.params.code, req.session.workerId);

router.get('/jobs', h.requireWorker, (req, res) => {
  const jobs = db.prepare(`${jobRow} WHERE b.worker_id = ? ORDER BY b.service_date DESC, b.slot DESC LIMIT 50`).all(req.session.workerId);
  res.render('partner/jobs', { title: 'My jobs', jobs });
});

router.get('/jobs/:code', h.requireWorker, (req, res, next) => {
  const job = ownJob(req);
  if (!job) return next();
  const items = db.prepare('SELECT * FROM booking_items WHERE booking_id = ?').all(job.id);
  const earning = job.worker_earning ?? (job.item_total - Math.round(job.item_total * num('commission_pct') / 100));
  res.render('partner/job', { title: 'Job ' + job.code, job, items, earning });
});

router.post('/jobs/:code/enroute', h.requireWorker, (req, res, next) => {
  const job = ownJob(req);
  if (!job || job.status !== 'assigned') return next();
  const me = db.prepare('SELECT * FROM workers WHERE id = ?').get(req.session.workerId);
  const pos = h.workerPosition(me);
  db.prepare(`UPDATE bookings SET status = 'en_route', enroute_at = ?, enroute_lat = ?, enroute_lng = ? WHERE id = ?`).run(Date.now(), pos.lat, pos.lng, job.id);
  h.logEvent(job.id, 'en_route', 'Professional is on the way', 'partner');
  res.redirect('/partner/jobs/' + job.code);
});

router.post('/jobs/:code/arrived', h.requireWorker, (req, res, next) => {
  const job = ownJob(req);
  if (!job || !['assigned', 'en_route'].includes(job.status)) return next();
  db.prepare(`UPDATE bookings SET status = 'arrived', arrived_at = datetime('now','localtime') WHERE id = ?`).run(job.id);
  h.logEvent(job.id, 'arrived', 'Professional has reached your address', 'partner');
  res.redirect('/partner/jobs/' + job.code);
});

router.post('/jobs/:code/start', h.requireWorker, (req, res, next) => {
  const job = ownJob(req);
  if (!job || !['assigned', 'en_route', 'arrived'].includes(job.status)) return next();
  if (String(req.body.otp || '').trim() !== job.start_otp) {
    req.flash('error', 'Wrong OTP. Ask the customer for the 4-digit code shown in their booking.');
    return res.redirect('/partner/jobs/' + job.code);
  }
  db.prepare(`UPDATE bookings SET status = 'in_progress', started_at = datetime('now','localtime') WHERE id = ?`).run(job.id);
  h.logEvent(job.id, 'in_progress', 'Work started (OTP verified)', 'partner');
  res.redirect('/partner/jobs/' + job.code);
});

router.post('/jobs/:code/complete', h.requireWorker, upload.array('photos', 4), (req, res, next) => {
  const job = ownJob(req);
  if (!job || job.status !== 'in_progress') return next();
  const pct = num('commission_pct');
  const commission = Math.round(job.item_total * pct / 100);
  const photos = (req.files || []).map(f => f.filename).join(',') || null;
  db.transaction(() => {
    db.prepare(`UPDATE bookings SET status = 'completed', completed_at = datetime('now','localtime'), commission_pct = ?, commission = ?, worker_earning = ?, photos = ? WHERE id = ?`)
      .run(pct, commission, job.item_total - commission, photos, job.id);
    db.prepare('UPDATE workers SET jobs_done = jobs_done + 1 WHERE id = ?').run(req.session.workerId);
    h.logEvent(job.id, 'completed', 'Job completed', 'partner');
  })();
  req.flash('success', `Job completed. ${h.rupees(job.item_total - commission)} added to this week's earnings.`);
  res.redirect('/partner/home');
});

router.post('/jobs/:code/drop', h.requireWorker, (req, res, next) => {
  const job = ownJob(req);
  if (!job || job.status !== 'assigned') return next();
  const name = res.locals.worker.name;
  dispatch.release(job.id, `${name} could not take the job${req.body.reason ? ': ' + req.body.reason : ''}. Finding another professional.`, 'partner');
  req.flash('warn', 'Job released. Frequent cancellations affect your rating.');
  res.redirect('/partner/home');
});

/* ---------- Earnings & profile ---------- */

router.get('/earnings', h.requireWorker, (req, res) => {
  const wid = req.session.workerId;
  const unpaid = db.prepare(`SELECT b.code, b.completed_at, b.item_total, b.commission, b.worker_earning,
    (SELECT GROUP_CONCAT(name, ', ') FROM booking_items WHERE booking_id = b.id) items
    FROM bookings b WHERE worker_id = ? AND status = 'completed' AND payout_id IS NULL ORDER BY completed_at DESC`).all(wid);
  const payouts = db.prepare('SELECT * FROM payouts WHERE worker_id = ? ORDER BY id DESC').all(wid);
  const due = unpaid.reduce((s, b) => s + b.worker_earning, 0);
  res.render('partner/earnings', { title: 'Earnings', unpaid, payouts, due });
});

router.get('/profile', h.requireWorker, (req, res) => {
  res.render('partner/profile', { title: 'My profile', categories: categories(), areas: areas() });
});

const photoUpload = multer({
  storage: multer.diskStorage({
    destination: path.join(__dirname, '..', '..', 'uploads'),
    filename: (req, file, cb) => cb(null, `${Date.now()}-photo${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, /\.(jpe?g|png|webp)$/i.test(file.originalname) && /^image\//.test(file.mimetype)),
}).single('photo');

router.post('/profile/photo', h.requireWorker, (req, res) => {
  photoUpload(req, res, err => {
    if (err || !req.file) {
      req.flash('error', err && err.code === 'LIMIT_FILE_SIZE' ? 'Photo is too large. Use one under 5 MB.' : 'Please choose a JPG, PNG or WebP photo.');
      return res.redirect('/partner/profile');
    }
    db.prepare('UPDATE workers SET photo = ? WHERE id = ?').run(req.file.filename, req.session.workerId);
    req.flash('success', 'Profile photo updated.');
    res.redirect('/partner/profile');
  });
});

router.post('/profile', h.requireWorker, (req, res) => {
  const pins = [].concat(req.body.pincodes || []);
  if (!pins.length) { req.flash('error', 'Keep at least one work area.'); return res.redirect('/partner/profile'); }
  db.prepare('UPDATE workers SET pincodes = ?, languages = ?, email = ? WHERE id = ?').run(pins.join(','), req.body.languages || null, req.body.email || null, req.session.workerId);
  req.flash('success', 'Profile updated.');
  res.redirect('/partner/profile');
});

module.exports = router;
