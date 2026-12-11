require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const express = require('express');
const session = require('express-session');
const crypto = require('crypto');

const { db, setting } = require('./src/db');
const { seed, topUp } = require('./src/seed');
const dispatch = require('./src/dispatch');
const helpers = require('./src/helpers');
const { razorpay, brevo, smtp, msg91, maps } = require('./src/integrations');

if (seed()) console.log('Loaded starter data (services, prices, coupons).');
if (topUp()) console.log('Added service areas and sample professionals.');

const app = express();
const PORT = process.env.PORT || 3000;
const BRAND = process.env.BRAND_NAME || 'HomeServ';

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use('/static', express.static(path.join(__dirname, 'public')));
app.use('/static/maplibre', express.static(path.join(__dirname, 'node_modules', 'maplibre-gl', 'dist')));
app.use(session({
  secret: process.env.SESSION_SECRET || crypto.randomBytes(16).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000 * 60 * 60 * 24 * 7 },
}));

// Values every page can use.
app.use((req, res, next) => {
  res.locals.brand = BRAND;
  res.locals.h = helpers;
  res.locals.icon = require('./src/icons').icon;
  // Round profile picture, falling back to initials when there is no photo.
  res.locals.avatar = (id, name, photo, size = 48, light = false) => {
    const initials = String(name || '?').split(' ').filter(Boolean).map(x => x[0]).slice(0, 2).join('').toUpperCase();
    const style = `width:${size}px;height:${size}px;${light ? 'background:#fff;' : ''}`;
    return photo
      ? `<div class="avatar" style="${style}"><img src="/media/worker/${Number(id)}/photo?v=${encodeURIComponent(photo)}" alt="" onerror="this.remove()"><span>${initials}</span></div>`
      : `<div class="avatar" style="${style}"><span>${initials}</span></div>`;
  };
  res.locals.path = req.path;
  res.locals.flash = req.session.flash || null;
  delete req.session.flash;
  res.locals.cartCount = (req.session.cart?.items || []).reduce((s, i) => s + i.qty, 0);
  res.locals.area = req.session.pincode ? db.prepare('SELECT * FROM areas WHERE pincode = ?').get(req.session.pincode) : null;
  res.locals.customer = req.session.customerId
    ? db.prepare('SELECT * FROM customers WHERE id = ?').get(req.session.customerId) : null;
  res.locals.integrations = { razorpay: razorpay.enabled, razorpayTest: razorpay.testMode, email: smtp.enabled || brevo.enabled, sms: brevo.smsEnabled || msg91.enabled };
  res.locals.maps = { provider: maps.provider, googleKey: maps.googleKey };
  res.locals.policy = { freeHours: setting('free_cancel_hours'), cancelFee: setting('cancel_fee') };
  res.locals.support = { phone: setting('support_phone'), email: setting('support_email') };
  req.flash = (type, text, html = false) => { req.session.flash = { type, text, html }; };
  next();
});

app.use('/', require('./src/routes/customer'));
app.use('/partner', require('./src/routes/partner'));
app.use('/admin', require('./src/routes/admin'));
app.use('/uploads', helpers.requireAdmin, express.static(path.join(__dirname, 'uploads')));

// Photos of services and options uploaded in the ops panel (public).
fs.mkdirSync(path.join(__dirname, 'uploads', 'catalog'), { recursive: true });
app.use('/media/catalog', express.static(path.join(__dirname, 'uploads', 'catalog'), { maxAge: '1d', index: false }));

// A professional's profile photo. Visible to staff, to the professional,
// and to customers who have (or had) a booking with them.
app.get('/media/worker/:id/photo', (req, res) => {
  const w = db.prepare('SELECT id, photo FROM workers WHERE id = ?').get(req.params.id);
  if (!w || !w.photo) return res.status(404).end();
  const allowed = req.session.admin
    || Number(req.session.workerId) === w.id
    || (req.session.customerId && db.prepare(`SELECT 1 FROM bookings WHERE worker_id = ? AND customer_id = ? LIMIT 1`).get(w.id, req.session.customerId));
  if (!allowed) return res.status(403).end();
  res.set('Cache-Control', 'private, max-age=86400');
  res.sendFile(path.join(__dirname, 'uploads', path.basename(w.photo)));
});

app.use((req, res) => res.status(404).render('customer/message', { title: 'Page not found', heading: 'Page not found', body: 'The page you were looking for does not exist.', link: '/', linkText: 'Go to home' }));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).render('customer/message', { title: 'Something went wrong', heading: 'Something went wrong', body: 'Please try again. If it keeps happening, contact support.', link: '/', linkText: 'Go to home' });
});

dispatch.start();

app.listen(PORT, () => {
  console.log(`\n${BRAND} is running`);
  console.log(`  Customer site : http://localhost:${PORT}`);
  console.log(`  Partner app   : http://localhost:${PORT}/partner`);
  console.log(`  Admin panel   : http://localhost:${PORT}/admin`);
  console.log(`  Payments      : ${razorpay.enabled ? `Razorpay ${razorpay.testMode ? 'TEST' : 'LIVE'} keys` : 'built-in test checkout (add Razorpay test keys in .env)'}`);
  console.log(`  Email         : ${smtp.enabled ? 'SMTP (' + (process.env.SMTP_HOST || 'smtp.gmail.com') + ')' : brevo.enabled ? 'Brevo' : 'saved to Admin > Messages (add Gmail SMTP or Brevo in .env)'}`);
  console.log(`  SMS           : ${brevo.smsEnabled || msg91.enabled ? 'on' : 'saved to Admin > Messages, OTP shown on screen'}`);
  console.log(`  Maps          : ${maps.provider === 'google' ? 'Google Maps' : 'free map (OpenStreetMap data)'}\n`);
});
