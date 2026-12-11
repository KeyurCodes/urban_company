// Finds a professional for each paid booking.
// One worker gets the offer at a time; if they decline or don't answer in time,
// it moves to the next best match. If nobody takes it within the search window,
// the booking is flagged for the ops team to assign by hand.
const { db, num } = require('./db');
const { distanceKm, logEvent, todayISO, workerPosition } = require('./helpers');

const ACTIVE = "('assigned','en_route','arrived','in_progress')";

function candidates(booking) {
  const cat = db.prepare('SELECT slug FROM categories WHERE id = ?').get(booking.category_id);
  const workers = db.prepare(`SELECT * FROM workers WHERE status = 'approved' AND online = 1`).all();
  const busy = db.prepare(`SELECT 1 FROM bookings WHERE worker_id = ? AND service_date = ? AND slot = ? AND status IN ${ACTIVE} LIMIT 1`);
  const alreadyOffered = db.prepare('SELECT 1 FROM offers WHERE booking_id = ? AND worker_id = ? LIMIT 1');
  const jobsToday = db.prepare(`SELECT COUNT(*) n FROM bookings WHERE worker_id = ? AND service_date = ? AND status != 'cancelled'`);
  const radius = num('match_radius_km');

  return workers
    .filter(w => w.skills.split(',').includes(cat.slug))
    .filter(w => w.pincodes.split(',').includes(booking.pincode))
    .filter(w => !busy.get(w.id, booking.service_date, booking.slot))
    .filter(w => !alreadyOffered.get(booking.id, w.id))
    .map(w => { const p = workerPosition(w); return { ...w, distance: distanceKm(p.lat, p.lng, booking.lat, booking.lng), today: jobsToday.get(w.id, booking.service_date).n }; })
    .filter(w => w.distance === null || w.distance <= radius)
    .sort((a, b) => (a.today - b.today) || ((a.distance ?? 99) - (b.distance ?? 99)) || (b.rating - a.rating));
}

function offerNext(bookingId) {
  const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId);
  if (!booking || booking.status !== 'searching') return null;

  const pending = db.prepare(`SELECT 1 FROM offers WHERE booking_id = ? AND response = 'pending'`).get(bookingId);
  if (pending) return null;

  const offered = db.prepare('SELECT COUNT(*) n FROM offers WHERE booking_id = ?').get(bookingId).n;
  const searchingFor = (Date.now() - new Date(booking.paid_at.replace(' ', 'T')).getTime()) / 60000;

  if (offered >= num('max_offers') || searchingFor >= num('search_window_min')) {
    db.prepare(`UPDATE bookings SET status = 'unassigned' WHERE id = ?`).run(bookingId);
    logEvent(bookingId, 'unassigned', `No professional accepted after ${offered} offer(s). Flagged for ops.`);
    return null;
  }

  const [best] = candidates(booking);
  if (!best) return null; // try again on the next sweep

  const now = Date.now();
  db.prepare('INSERT INTO offers (booking_id, worker_id, distance_km, sent_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(bookingId, best.id, best.distance, now, now + num('offer_timeout_sec') * 1000);
  logEvent(bookingId, 'offer_sent', `Offered to ${best.name}${best.distance !== null ? ` (${best.distance} km away)` : ''}`);
  return best;
}

function accept(offerId, workerId) {
  const offer = db.prepare(`SELECT * FROM offers WHERE id = ? AND worker_id = ?`).get(offerId, workerId);
  if (!offer || offer.response !== 'pending') return { ok: false, error: 'This job is no longer available.' };
  if (offer.expires_at < Date.now()) return { ok: false, error: 'Time ran out on this offer.' };
  const worker = db.prepare('SELECT name FROM workers WHERE id = ?').get(workerId);

  db.transaction(() => {
    db.prepare(`UPDATE offers SET response = 'accepted', responded_at = ? WHERE id = ?`).run(Date.now(), offerId);
    db.prepare(`UPDATE bookings SET status = 'assigned', worker_id = ?, assigned_at = datetime('now','localtime') WHERE id = ?`)
      .run(workerId, offer.booking_id);
    logEvent(offer.booking_id, 'assigned', `${worker.name} accepted the job`, 'partner');
  })();
  return { ok: true, bookingId: offer.booking_id };
}

function decline(offerId, workerId) {
  const offer = db.prepare(`SELECT * FROM offers WHERE id = ? AND worker_id = ? AND response = 'pending'`).get(offerId, workerId);
  if (!offer) return;
  db.prepare(`UPDATE offers SET response = 'declined', responded_at = ? WHERE id = ?`).run(Date.now(), offerId);
  logEvent(offer.booking_id, 'offer_declined', 'Professional declined, trying the next one');
  offerNext(offer.booking_id);
}

// Hand a booking back to dispatch (worker cancelled, admin released, reschedule).
function release(bookingId, reason, actor) {
  db.prepare(`UPDATE bookings SET status = 'searching', worker_id = NULL, assigned_at = NULL, paid_at = datetime('now','localtime') WHERE id = ?`).run(bookingId);
  db.prepare(`DELETE FROM offers WHERE booking_id = ?`).run(bookingId);
  logEvent(bookingId, 'searching', reason, actor);
  offerNext(bookingId);
}

function sweep() {
  const now = Date.now();
  const expired = db.prepare(`SELECT * FROM offers WHERE response = 'pending' AND expires_at < ?`).all(now);
  for (const o of expired) {
    db.prepare(`UPDATE offers SET response = 'expired', responded_at = ? WHERE id = ?`).run(now, o.id);
    logEvent(o.booking_id, 'offer_expired', 'No reply in time, trying the next professional');
  }
  const searching = db.prepare(`SELECT id FROM bookings WHERE status = 'searching'`).all();
  for (const b of searching) offerNext(b.id);
}

function start(intervalMs = 5000) {
  sweep();
  return setInterval(sweep, intervalMs);
}

function eligibleForManual(booking) {
  const cat = db.prepare('SELECT slug FROM categories WHERE id = ?').get(booking.category_id);
  const busy = db.prepare(`SELECT 1 FROM bookings WHERE worker_id = ? AND service_date = ? AND slot = ? AND status IN ${ACTIVE} AND id != ? LIMIT 1`);
  return db.prepare(`SELECT * FROM workers WHERE status = 'approved'`).all()
    .filter(w => w.skills.split(',').includes(cat.slug))
    .map(w => ({ ...w, distance: distanceKm(workerPosition(w).lat, workerPosition(w).lng, booking.lat, booking.lng), busy: Boolean(busy.get(w.id, booking.service_date, booking.slot, booking.id)), coversArea: w.pincodes.split(',').includes(booking.pincode) }))
    .filter(w => w.coversArea || (w.distance !== null && w.distance <= 25))
    .sort((a, b) => (b.coversArea - a.coversArea) || (a.busy - b.busy) || ((a.distance ?? 99) - (b.distance ?? 99)));
}

module.exports = { offerNext, accept, decline, release, sweep, start, candidates, eligibleForManual, todayISO };
