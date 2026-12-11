// Live position of the professional for a booking.
// Uses the professional's phone GPS when it is fresh. When GPS is off and the
// "simulate travel" setting is on, the position moves from where they started
// towards the customer, so the tracking screen can be demonstrated on one laptop.
const { db, num, setting } = require('./db');
const { distanceKm, workerPosition } = require('./helpers');

const SPEED_KMPH = 18; // average city speed on a two-wheeler

function track(booking) {
  const home = { lat: booking.lat, lng: booking.lng };
  const out = { status: booking.status, home, worker: null, distanceKm: null, etaMin: null, live: false, simulated: false };
  if (!booking.worker_id || !['assigned', 'en_route', 'arrived', 'in_progress'].includes(booking.status)) return out;

  const w = db.prepare('SELECT id, name, lat, lng, live_lat, live_lng, live_at FROM workers WHERE id = ?').get(booking.worker_id);
  let pos = workerPosition(w);

  if (['arrived', 'in_progress'].includes(booking.status)) {
    pos = { ...home, live: pos.live };
  } else if (booking.status === 'en_route' && !(pos.live && Date.now() - pos.at < 2 * 60 * 1000) && setting('simulate_travel') === '1' && booking.enroute_at) {
    const start = { lat: booking.enroute_lat ?? w.lat, lng: booking.enroute_lng ?? w.lng };
    const t = Math.min(0.97, (Date.now() - booking.enroute_at) / (num('travel_sim_minutes') * 60000));
    pos = { lat: start.lat + (home.lat - start.lat) * t, lng: start.lng + (home.lng - start.lng) * t, live: false };
    out.simulated = true;
  }

  out.worker = { name: w.name, lat: pos.lat, lng: pos.lng };
  out.live = Boolean(pos.live);
  out.distanceKm = distanceKm(pos.lat, pos.lng, home.lat, home.lng);
  if (out.distanceKm !== null) out.etaMin = Math.max(1, Math.round((out.distanceKm * 1.3) / SPEED_KMPH * 60)); // 1.3 = road vs straight line
  return out;
}

// Online professionals near a point, with positions rounded and nudged so
// customers see roughly where help is without seeing anyone's exact location.
function nearby(lat, lng, radiusKm = num('match_radius_km')) {
  const rows = db.prepare(`SELECT id, lat, lng, live_lat, live_lng, live_at FROM workers WHERE status = 'approved' AND online = 1`).all();
  const list = rows
    .map(w => ({ id: w.id, ...workerPosition(w) }))
    .map(p => ({ ...p, d: distanceKm(lat, lng, p.lat, p.lng) }))
    .filter(p => p.d !== null && p.d <= radiusKm)
    .sort((a, b) => a.d - b.d);
  const blur = (v, seed) => Math.round((v + Math.sin(seed * 12.9898) * 0.004) * 1000) / 1000;
  return {
    count: list.length,
    nearestKm: list[0] ? list[0].d : null,
    etaMin: list[0] ? Math.max(5, Math.round((list[0].d * 1.3) / SPEED_KMPH * 60)) : null,
    pros: list.slice(0, 25).map(p => ({ lat: blur(p.lat, p.id), lng: blur(p.lng, p.id + 7) })),
  };
}

function nearestArea(lat, lng, postcode) {
  if (postcode) {
    const exact = db.prepare('SELECT * FROM areas WHERE pincode = ? AND active = 1').get(String(postcode).replace(/\D/g, ''));
    if (exact) return exact;
  }
  const best = db.prepare('SELECT * FROM areas WHERE active = 1 AND lat IS NOT NULL').all()
    .map(a => ({ ...a, d: distanceKm(lat, lng, a.lat, a.lng) }))
    .sort((a, b) => a.d - b.d)[0];
  return best && best.d <= 6 ? best : null;
}

module.exports = { track, nearby, nearestArea };
