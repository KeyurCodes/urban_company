const express = require('express');
const { db, num } = require('../db');
const h = require('../helpers');
const dispatch = require('../dispatch');
const { razorpay } = require('../integrations');
const notify = require('../notify');
const tracking = require('../tracking');

const router = express.Router();

const getCategories = () => db.prepare('SELECT * FROM categories ORDER BY sort').all();
const fromPrice = db.prepare('SELECT MIN(price) p FROM variants WHERE service_id = ?');
const withPrice = s => ({ ...s, from: fromPrice.get(s.id).p });
const areaFor = pin => (pin ? db.prepare('SELECT * FROM areas WHERE pincode = ? AND active = 1').get(pin) : null);
const areasByCity = () => {
  const out = {};
  for (const a of db.prepare('SELECT * FROM areas WHERE active = 1 ORDER BY city, locality').all()) (out[a.city] = out[a.city] || []).push(a);
  return out;
};
const activeCoupons = () => db.prepare('SELECT * FROM coupons WHERE active = 1 AND (max_uses IS NULL OR uses < max_uses) ORDER BY value DESC').all();

function cart(req) {
  if (!req.session.cart) req.session.cart = { items: [], coupon: null, categoryId: null };
  return req.session.cart;
}

/* ---------- Browse ---------- */

router.get('/', (req, res) => {
  const popular = db.prepare('SELECT s.*, c.slug cat_slug FROM services s JOIN categories c ON c.id = s.category_id WHERE s.active = 1 ORDER BY s.bookings_count DESC LIMIT 6').all().map(withPrice);
  const area = areaFor(req.session.pincode);
  const near = area ? tracking.nearby(area.lat, area.lng) : null;
  res.render('customer/home', { title: 'Home services at your doorstep', categories: getCategories(), popular, cities: areasByCity(), area, near, coupons: activeCoupons(), needsMap: Boolean(area) });
});

router.post('/location', (req, res) => {
  let pin = String(req.body.pincode || '').replace(/\D/g, '').slice(0, 6);
  if (!pin && req.body.lat && req.body.lng) {
    const near = tracking.nearestArea(Number(req.body.lat), Number(req.body.lng));
    if (near) pin = near.pincode;
    else { req.flash('error', "We don't serve your current location yet. Pick the nearest area from the list."); return res.redirect('/'); }
  }
  const area = areaFor(pin);
  if (!area) {
    req.flash('error', `We don't serve ${pin || 'that pincode'} yet. We're expanding soon.`);
  } else {
    req.session.pincode = pin;
    req.flash('success', `Showing services for ${area.locality}, ${area.city}.`);
  }
  res.redirect('/');
});

router.get('/c/:slug', (req, res, next) => {
  const category = db.prepare('SELECT * FROM categories WHERE slug = ?').get(req.params.slug);
  if (!category) return next();
  const services = db.prepare('SELECT * FROM services WHERE category_id = ? AND active = 1 ORDER BY bookings_count DESC').all(category.id).map(withPrice);
  res.render('customer/category', { title: category.name, category, services, categories: getCategories(), area: areaFor(req.session.pincode) });
});

router.get('/s/:slug', (req, res, next) => {
  const service = db.prepare('SELECT s.*, c.name cat_name, c.slug cat_slug FROM services s JOIN categories c ON c.id = s.category_id WHERE s.slug = ? AND s.active = 1').get(req.params.slug);
  if (!service) return next();
  const variants = db.prepare('SELECT * FROM variants WHERE service_id = ? ORDER BY price').all(service.id);
  const reviews = db.prepare(`SELECT b.rating, b.review, b.completed_at, c.name FROM bookings b
    JOIN booking_items i ON i.booking_id = b.id JOIN customers c ON c.id = b.customer_id
    WHERE i.service_id = ? AND b.rating IS NOT NULL ORDER BY b.completed_at DESC LIMIT 5`).all(service.id);
  const related = db.prepare('SELECT * FROM services WHERE category_id = ? AND id != ? AND active = 1 LIMIT 3').all(service.category_id, service.id).map(withPrice);
  res.render('customer/service', { title: service.name, service, variants, reviews, related, area: areaFor(req.session.pincode), coupons: activeCoupons() });
});

router.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim();
  const services = q ? db.prepare(`SELECT s.*, c.slug cat_slug FROM services s JOIN categories c ON c.id = s.category_id
    WHERE s.active = 1 AND (s.name LIKE ? OR s.description LIKE ? OR c.name LIKE ?) ORDER BY s.bookings_count DESC`).all(`%${q}%`, `%${q}%`, `%${q}%`).map(withPrice) : [];
  res.render('customer/search', { title: `Search: ${q}`, q, services });
});

/* ---------- Cart ---------- */

router.post('/cart/add', (req, res) => {
  const v = db.prepare('SELECT v.*, s.name svc, s.slug, s.category_id, s.duration_min FROM variants v JOIN services s ON s.id = v.service_id WHERE v.id = ?').get(req.body.variant_id);
  if (!v) return res.redirect('back');
  const c = cart(req);
  if (c.categoryId && c.categoryId !== v.category_id && c.items.length) {
    if (req.body.replace !== '1') {
      req.session.pendingAdd = v.id;
      req.flash('warn', 'Your cart has services from another category. One booking can only cover one category. <form method="post" action="/cart/add" class="inline"><input type="hidden" name="variant_id" value="' + v.id + '"><input type="hidden" name="replace" value="1"><button class="link">Clear cart and add this</button></form>', true);
      return res.redirect('/s/' + v.slug);
    }
    c.items = []; c.coupon = null;
  }
  c.categoryId = v.category_id;
  const existing = c.items.find(i => i.variantId === v.id);
  if (existing) existing.qty = Math.min(existing.qty + 1, 5);
  else c.items.push({ variantId: v.id, serviceId: v.service_id, name: `${v.svc} (${v.label})`, slug: v.slug, price: v.price, qty: 1, duration: v.duration_min });
  req.flash('success', `${v.svc} (${v.label}) added to cart.`);
  res.redirect(req.body.go === 'cart' ? '/cart' : '/s/' + v.slug);
});

router.post('/cart/qty', (req, res) => {
  const c = cart(req);
  const item = c.items.find(i => i.variantId === Number(req.body.variant_id));
  if (item) {
    item.qty += Number(req.body.delta);
    if (item.qty <= 0) c.items = c.items.filter(i => i !== item);
    if (item.qty > 5) item.qty = 5;
  }
  if (!c.items.length) { c.categoryId = null; c.coupon = null; }
  res.redirect('/cart');
});

router.post('/cart/coupon', (req, res) => {
  const c = cart(req);
  const code = String(req.body.code || '').trim().toUpperCase();
  const back = req.body.back === 'checkout' ? '/checkout' : '/cart';
  if (req.body.remove) { c.coupon = null; return res.redirect(back); }
  const priced = h.priceCart(c.items, code, req.session.customerId);
  if (priced.couponError) req.flash('error', priced.couponError);
  else { c.coupon = code; req.flash('success', `${code} applied. You save ${h.rupees(priced.discount)}.`); }
  res.redirect(back);
});

router.get('/cart', (req, res) => {
  const c = cart(req);
  const priced = h.priceCart(c.items, c.coupon, req.session.customerId);
  if (c.coupon && priced.couponError) { req.flash('warn', priced.couponError + ' It was removed.'); c.coupon = null; return res.redirect('/cart'); }
  const coupons = activeCoupons().map(cp => ({ ...cp, short: Math.max(0, cp.min_order - priced.itemTotal) }));
  res.render('customer/cart', { title: 'Your cart', cart: c, priced, coupons });
});

/* ---------- Checkout & payment ---------- */

router.get('/checkout', h.requireCustomer, (req, res) => {
  const c = cart(req);
  if (!c.items.length) return res.redirect('/cart');
  const addresses = db.prepare('SELECT a.*, ar.locality FROM addresses a JOIN areas ar ON ar.pincode = a.pincode WHERE customer_id = ? ORDER BY a.id DESC').all(req.session.customerId);
  const cities = areasByCity();
  const pincode = addresses[0]?.pincode || req.session.pincode || Object.values(cities)[0][0].pincode;
  const priced = h.priceCart(c.items, c.coupon, req.session.customerId);
  if (c.coupon && priced.couponError) { req.flash('warn', priced.couponError + ' It was removed.'); c.coupon = null; return res.redirect('/checkout'); }
  res.render('customer/checkout', { title: 'Checkout', cart: c, priced, addresses, cities, pincode, slots: h.slotsFor(pincode), coupons: c.coupon ? [] : activeCoupons().filter(cp => cp.min_order <= priced.itemTotal) });
});

router.get('/api/nearby', (req, res) => {
  const lat = Number(req.query.lat), lng = Number(req.query.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return res.status(400).json({});
  res.json(tracking.nearby(lat, lng));
});

router.get('/api/nearest-area', (req, res) => {
  const a = tracking.nearestArea(Number(req.query.lat), Number(req.query.lng), req.query.postcode);
  res.json(a ? { ok: true, pincode: a.pincode, locality: a.locality, city: a.city } : { ok: false, error: "We don't serve this location yet." });
});

router.get('/api/slots', (req, res) => {
  if (!areaFor(req.query.pincode)) return res.json({ ok: false, error: 'We do not serve this pincode yet.' });
  res.json({ ok: true, days: h.slotsFor(req.query.pincode) });
});

router.post('/checkout', h.requireCustomer, (req, res) => {
  const c = cart(req);
  if (!c.items.length) return res.redirect('/cart');
  const cid = req.session.customerId;
  const b = req.body;

  if (!b.name || !b.name.trim()) { req.flash('error', 'Please enter your name.'); return res.redirect('/checkout'); }
  db.prepare('UPDATE customers SET name = ?, email = COALESCE(NULLIF(?, \'\'), email) WHERE id = ?').run(b.name.trim(), (b.email || '').trim(), cid);

  let address;
  if (b.address_id && b.address_id !== 'new') {
    address = db.prepare('SELECT * FROM addresses WHERE id = ? AND customer_id = ?').get(b.address_id, cid);
  } else {
    const area = areaFor(b.pincode);
    if (!area || !b.house) { req.flash('error', 'Please enter a complete address in an area we serve.'); return res.redirect('/checkout'); }
    const lat = b.lat ? Number(b.lat) : area.lat;
    const lng = b.lng ? Number(b.lng) : area.lng;
    const id = db.prepare('INSERT INTO addresses (customer_id, house, street, landmark, pincode, lat, lng) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(cid, b.house.trim(), (b.street || '').trim(), (b.landmark || '').trim(), b.pincode, lat, lng).lastInsertRowid;
    address = db.prepare('SELECT * FROM addresses WHERE id = ?').get(id);
  }
  if (!address) { req.flash('error', 'Please choose an address.'); return res.redirect('/checkout'); }

  const day = h.slotsFor(address.pincode).find(d => d.date === b.date);
  const slot = day && day.slots.find(s => s.time === b.slot);
  if (!slot || !slot.available) { req.flash('error', 'That time slot is no longer available. Please pick another.'); return res.redirect('/checkout'); }

  const priced = h.priceCart(c.items, c.coupon, cid);
  if (c.coupon && priced.couponError) { c.coupon = null; req.flash('warn', priced.couponError + ' It was removed, please check the new total.'); return res.redirect('/checkout'); }
  const duration = c.items.reduce((s, i) => s + i.duration * i.qty, 0);
  const code = h.bookingCode();

  const bookingId = db.transaction(() => {
    const id = db.prepare(`INSERT INTO bookings (code, customer_id, category_id, address_id, pincode, lat, lng, service_date, slot, duration_min, notes,
      item_total, discount, coupon, visit_fee, platform_fee, tax, total, status, start_otp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_payment', ?)`)
      .run(code, cid, c.categoryId, address.id, address.pincode, address.lat, address.lng, b.date, b.slot, duration, (b.notes || '').trim(),
        priced.itemTotal, priced.discount, priced.coupon?.code || null, priced.visitFee, priced.platformFee, priced.tax, priced.total, h.otp(4)).lastInsertRowid;
    const item = db.prepare('INSERT INTO booking_items (booking_id, service_id, variant_id, name, qty, unit_price) VALUES (?, ?, ?, ?, ?, ?)');
    for (const i of c.items) item.run(id, i.serviceId, i.variantId, i.name, i.qty, i.price);
    h.logEvent(id, 'created', 'Booking created, waiting for payment', 'customer');
    return id;
  })();

  req.session.lastBooking = bookingId;
  res.redirect('/pay/' + code);
});

function ownBooking(req) {
  return db.prepare('SELECT * FROM bookings WHERE code = ? AND customer_id = ?').get(req.params.code, req.session.customerId);
}

function markPaid(booking, ref, req) {
  db.transaction(() => {
    db.prepare(`UPDATE bookings SET status = 'searching', payment_status = 'paid', payment_ref = ?, paid_at = datetime('now','localtime') WHERE id = ?`).run(ref, booking.id);
    if (booking.coupon) db.prepare('UPDATE coupons SET uses = uses + 1 WHERE code = ?').run(booking.coupon);
    db.prepare('UPDATE services SET bookings_count = bookings_count + 1 WHERE id IN (SELECT service_id FROM booking_items WHERE booking_id = ?)').run(booking.id);
    h.logEvent(booking.id, 'paid', `Payment received (${ref})`, 'customer');
  })();
  req.session.cart = null;
  dispatch.offerNext(booking.id);
}

router.get('/pay/:code', h.requireCustomer, async (req, res, next) => {
  try {
    const booking = ownBooking(req);
    if (!booking) return next();
    if (booking.payment_status === 'paid') return res.redirect('/bookings/' + booking.code);
    let order = null;
    if (razorpay.enabled) {
      order = await razorpay.createOrder(booking.total, booking.code);
      db.prepare('UPDATE bookings SET gateway_order_id = ? WHERE id = ?').run(order.id, booking.id);
    }
    const items = db.prepare('SELECT * FROM booking_items WHERE booking_id = ?').all(booking.id);
    res.render('customer/pay', { title: 'Payment', booking, items, order, razorpayKey: razorpay.keyId });
  } catch (e) { next(e); }
});

router.post('/pay/:code/verify', h.requireCustomer, (req, res, next) => {
  const booking = ownBooking(req);
  if (!booking) return next();
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
  if (!razorpay.enabled || razorpay_order_id !== booking.gateway_order_id || !razorpay.verifySignature(razorpay_order_id, razorpay_payment_id, razorpay_signature)) {
    req.flash('error', 'We could not verify this payment. If money was deducted, it will be refunded automatically.');
    return res.redirect('/pay/' + booking.code);
  }
  markPaid(booking, razorpay_payment_id, req);
  res.redirect('/bookings/' + booking.code + '?new=1');
});

router.post('/pay/:code/test', h.requireCustomer, (req, res, next) => {
  if (razorpay.enabled) return next();
  const booking = ownBooking(req);
  if (!booking || booking.payment_status === 'paid') return next();
  if (req.body.result === 'fail') {
    h.logEvent(booking.id, 'payment_failed', 'Test payment failed', 'customer');
    req.flash('error', 'Payment failed. No money was deducted. Please try again.');
    return res.redirect('/pay/' + booking.code);
  }
  markPaid(booking, 'TEST-' + req.body.method.toUpperCase() + '-' + Date.now().toString().slice(-8), req);
  res.redirect('/bookings/' + booking.code + '?new=1');
});

/* ---------- My bookings ---------- */

const bookingView = code => db.prepare(`SELECT b.*, c.name cat_name, w.name worker_name, w.phone worker_phone, w.rating worker_rating, w.jobs_done worker_jobs,
  w.photo worker_photo, a.house, a.street, a.landmark, ar.locality, ar.city
  FROM bookings b JOIN categories c ON c.id = b.category_id LEFT JOIN workers w ON w.id = b.worker_id
  LEFT JOIN addresses a ON a.id = b.address_id LEFT JOIN areas ar ON ar.pincode = b.pincode WHERE b.code = ?`).get(code);

router.get('/bookings', h.requireCustomer, (req, res) => {
  const all = db.prepare(`SELECT b.*, (SELECT GROUP_CONCAT(name, ', ') FROM booking_items WHERE booking_id = b.id) items
    FROM bookings b WHERE customer_id = ? AND status != 'pending_payment' ORDER BY service_date DESC, slot DESC`).all(req.session.customerId);
  const upcoming = all.filter(b => !['completed', 'cancelled'].includes(b.status));
  const past = all.filter(b => ['completed', 'cancelled'].includes(b.status));
  res.render('customer/bookings', { title: 'My bookings', upcoming, past });
});

router.get('/bookings/:code', h.requireCustomer, (req, res, next) => {
  const own = ownBooking(req);
  if (!own) return next();
  const booking = bookingView(req.params.code);
  const items = db.prepare('SELECT * FROM booking_items WHERE booking_id = ?').all(booking.id);
  const events = db.prepare(`SELECT * FROM booking_events WHERE booking_id = ? AND status NOT IN ('offer_sent','offer_declined','offer_expired') ORDER BY id`).all(booking.id);
  res.render('customer/booking', { title: 'Booking ' + booking.code, booking, items, events, refund: h.refundFor(booking), isNew: req.query.new });
});

router.get('/api/bookings/:code/track', h.requireCustomer, (req, res) => {
  const b = ownBooking(req);
  if (!b) return res.status(404).json({});
  res.json(tracking.track(b));
});

router.get('/api/bookings/:code/status', h.requireCustomer, (req, res) => {
  const b = ownBooking(req);
  if (!b) return res.status(404).json({});
  res.json({ status: b.status, updated: db.prepare(`SELECT MAX(id) m FROM booking_events WHERE booking_id = ? AND status NOT LIKE 'offer_%'`).get(b.id).m });
});

router.post('/bookings/:code/cancel', h.requireCustomer, async (req, res, next) => {
  try {
    const b = ownBooking(req);
    if (!b || ['completed', 'in_progress', 'cancelled'].includes(b.status)) return next();
    const refund = h.refundFor(b);
    if (refund > 0 && razorpay.enabled && b.payment_ref && !b.payment_ref.startsWith('TEST')) await razorpay.refund(b.payment_ref, refund);
    db.prepare(`UPDATE bookings SET status = 'cancelled', cancelled_at = datetime('now','localtime'), cancel_reason = ?, refund_amount = ?,
      payment_status = CASE WHEN ? > 0 THEN 'refunded' ELSE payment_status END WHERE id = ?`).run(req.body.reason || 'Cancelled by customer', refund, refund, b.id);
    db.prepare(`UPDATE offers SET response = 'withdrawn' WHERE booking_id = ? AND response = 'pending'`).run(b.id);
    h.logEvent(b.id, 'cancelled', `Cancelled by customer. Refund ${h.rupees(refund)}${req.body.reason ? ' — ' + req.body.reason : ''}`, 'customer');
    req.flash('success', refund ? `Booking cancelled. ${h.rupees(refund)} will be refunded to your original payment method in 5–7 working days.` : 'Booking cancelled.');
    res.redirect('/bookings/' + b.code);
  } catch (e) { next(e); }
});

router.get('/bookings/:code/reschedule', h.requireCustomer, (req, res, next) => {
  const b = ownBooking(req);
  if (!b || b.rescheduled || !['searching', 'assigned', 'unassigned'].includes(b.status)) return next();
  res.render('customer/reschedule', { title: 'Reschedule', booking: b, slots: h.slotsFor(b.pincode) });
});

router.post('/bookings/:code/reschedule', h.requireCustomer, (req, res, next) => {
  const b = ownBooking(req);
  if (!b || b.rescheduled || !['searching', 'assigned', 'unassigned'].includes(b.status)) return next();
  const [date, time] = String(req.body.slot_pick || '').split('|');
  req.body.date = date; req.body.slot = time;
  const day = h.slotsFor(b.pincode).find(d => d.date === date);
  const slot = day && day.slots.find(s => s.time === time);
  if (!slot || !slot.available) { req.flash('error', 'That slot is not available.'); return res.redirect(`/bookings/${b.code}/reschedule`); }
  db.prepare('UPDATE bookings SET service_date = ?, slot = ?, rescheduled = 1 WHERE id = ?').run(req.body.date, req.body.slot, b.id);
  h.logEvent(b.id, 'rescheduled', `Moved to ${h.prettyDate(req.body.date)}, ${h.prettySlot(req.body.slot)}`, 'customer');
  dispatch.release(b.id, 'Rescheduled, finding a professional for the new time', 'customer');
  req.flash('success', 'Booking rescheduled. We are assigning a professional for the new time.');
  res.redirect('/bookings/' + b.code);
});

router.post('/bookings/:code/rate', h.requireCustomer, (req, res, next) => {
  const b = ownBooking(req);
  const rating = Math.min(5, Math.max(1, Number(req.body.rating)));
  if (!b || b.status !== 'completed' || b.rating || !rating) return next();
  db.transaction(() => {
    db.prepare('UPDATE bookings SET rating = ?, review = ? WHERE id = ?').run(rating, (req.body.review || '').trim() || null, b.id);
    db.prepare('UPDATE workers SET rating = ROUND((rating * rating_count + ?) / (rating_count + 1), 2), rating_count = rating_count + 1 WHERE id = ?').run(rating, b.worker_id);
    db.prepare(`UPDATE services SET rating = ROUND((rating * rating_count + ?) / (rating_count + 1), 2), rating_count = rating_count + 1
      WHERE id IN (SELECT service_id FROM booking_items WHERE booking_id = ?)`).run(rating, b.id);
    h.logEvent(b.id, 'rated', `Rated ${rating}/5`, 'customer');
  })();
  req.flash('success', 'Thanks for your feedback!');
  res.redirect('/bookings/' + b.code);
});

router.get('/bookings/:code/invoice', h.requireCustomer, (req, res, next) => {
  const own = ownBooking(req);
  if (!own || own.payment_status === 'pending') return next();
  const booking = bookingView(req.params.code);
  const items = db.prepare('SELECT * FROM booking_items WHERE booking_id = ?').all(booking.id);
  res.render('customer/invoice', { title: 'Invoice ' + booking.code, booking, items, customerRow: res.locals.customer });
});

/* ---------- Login (phone + OTP) ---------- */

router.get('/login', (req, res) => {
  if (req.session.customerId) return res.redirect(req.query.next || '/');
  res.render('customer/login', { title: 'Log in', step: 'phone', next: req.query.next || '/', phone: '', testOtp: null });
});

router.post('/login', async (req, res) => {
  const phone = String(req.body.phone || '').replace(/\D/g, '').slice(-10);
  const next = req.body.next || '/';
  if (req.body.code === undefined) {
    if (phone.length !== 10) return res.render('customer/login', { title: 'Log in', step: 'phone', next, phone, testOtp: null, error: 'Enter a valid 10-digit mobile number.' });
    const code = h.otp(4);
    db.prepare(`INSERT INTO otps (phone, purpose, code, expires_at) VALUES (?, 'customer', ?, ?)
      ON CONFLICT(phone, purpose) DO UPDATE SET code = excluded.code, expires_at = excluded.expires_at`).run(phone, code, Date.now() + 5 * 60000);
    const sent = await notify.otp(phone, code, 'customer');
    return res.render('customer/login', { title: 'Log in', step: 'code', next, phone, testOtp: sent ? null : code });
  }
  const row = db.prepare(`SELECT * FROM otps WHERE phone = ? AND purpose = 'customer'`).get(phone);
  if (!row || row.code !== String(req.body.code).trim() || row.expires_at < Date.now()) {
    return res.render('customer/login', { title: 'Log in', step: 'code', next, phone, testOtp: null, error: 'That code is wrong or has expired.' });
  }
  db.prepare(`DELETE FROM otps WHERE phone = ? AND purpose = 'customer'`).run(phone);
  let cust = db.prepare('SELECT * FROM customers WHERE phone = ?').get(phone);
  if (!cust) cust = { id: db.prepare('INSERT INTO customers (phone) VALUES (?)').run(phone).lastInsertRowid };
  req.session.customerId = cust.id;
  res.redirect(/^\/(?!\/)/.test(next) ? next : '/');
});

router.get('/logout', (req, res) => {
  delete req.session.customerId;
  res.redirect('/');
});

router.get('/account', h.requireCustomer, (req, res) => {
  const addresses = db.prepare('SELECT a.*, ar.locality FROM addresses a JOIN areas ar ON ar.pincode = a.pincode WHERE customer_id = ?').all(req.session.customerId);
  res.render('customer/account', { title: 'My account', addresses });
});

router.post('/account', h.requireCustomer, (req, res) => {
  db.prepare('UPDATE customers SET name = ?, email = ? WHERE id = ?').run((req.body.name || '').trim(), (req.body.email || '').trim(), req.session.customerId);
  req.flash('success', 'Profile saved.');
  res.redirect('/account');
});

router.post('/account/address/:id/delete', h.requireCustomer, (req, res) => {
  const used = db.prepare('SELECT 1 FROM bookings WHERE address_id = ? LIMIT 1').get(req.params.id);
  if (used) req.flash('warn', 'This address is linked to a booking, so it was kept.');
  else db.prepare('DELETE FROM addresses WHERE id = ? AND customer_id = ?').run(req.params.id, req.session.customerId);
  res.redirect('/account');
});

/* ---------- Info pages ---------- */

const pages = {
  about: 'About us', help: 'Help & FAQ', terms: 'Terms of service', privacy: 'Privacy policy', 'refund-policy': 'Cancellation & refund policy',
};
for (const [slug, title] of Object.entries(pages)) {
  router.get('/' + slug, (req, res) => res.render('customer/page-' + slug, { title, s: { freeHours: num('free_cancel_hours'), cancelFee: num('cancel_fee'), commission: num('commission_pct') } }));
}
router.get('/join', (req, res) => res.redirect('/partner/register'));

module.exports = router;
