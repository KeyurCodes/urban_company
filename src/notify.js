// Every SMS and email the platform sends goes through here.
// All messages are saved in the notifications table (Admin > Messages), whether
// they went out through Brevo/MSG91 or stayed local because no key is set.
const { db, setting } = require('./db');
const { brevo, smtp, msg91 } = require('./integrations');

const BRAND = () => process.env.BRAND_NAME || 'HomeServ';
const BASE = () => process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`;
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rupees = n => 'Rs ' + Number(n || 0).toLocaleString('en-IN');

function record(channel, recipient, subject, body, bookingId, status, ref, error) {
  db.prepare(`INSERT INTO notifications (channel, recipient, subject, body, booking_id, status, provider_ref, error)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(channel, recipient, subject || null, body, bookingId || null, status, ref || null, error || null);
}

async function sms(phone, text, bookingId) {
  if (!phone) return;
  if (!brevo.smsEnabled) return record('sms', phone, null, text, bookingId, 'test');
  try {
    const ref = await brevo.sms(phone, text);
    record('sms', phone, null, text, bookingId, 'sent', ref);
  } catch (e) {
    record('sms', phone, null, text, bookingId, 'failed', null, e.message);
  }
}

function layout(title, inner) {
  return `<!doctype html><html><body style="margin:0;background:#f4f4f2;font-family:Arial,Helvetica,sans-serif;color:#1c1c1c">
  <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
  <table width="560" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:10px;overflow:hidden;max-width:100%">
  <tr><td style="background:#0e1f1c;color:#fff;padding:18px 24px;font-size:18px;font-weight:bold">${BRAND()}</td></tr>
  <tr><td style="padding:24px"><h2 style="margin:0 0 12px;font-size:20px">${title}</h2>${inner}</td></tr>
  <tr><td style="padding:16px 24px;background:#fafaf8;color:#777;font-size:12px">Need help? Call ${setting('support_phone')} or write to ${setting('support_email')}.</td></tr>
  </table></td></tr></table></body></html>`;
}

async function email(to, name, subject, html, bookingId) {
  if (!to) return;
  const provider = smtp.enabled ? smtp : brevo.enabled ? brevo : null;
  if (!provider) return record('email', to, subject, html, bookingId, 'test');
  try {
    const ref = await provider.email(to, name, subject, html);
    record('email', to, subject, html, bookingId, 'sent', ref);
  } catch (e) {
    record('email', to, subject, html, bookingId, 'failed', null, e.message);
  }
}

// Returns true if the OTP really went out by SMS.
async function otp(phone, code, purpose) {
  const text = `${code} is your ${BRAND()} ${purpose === 'partner' ? 'partner ' : ''}login code. It expires in 5 minutes. Do not share it with anyone.`;
  if (msg91.enabled) {
    try { await msg91.sendOtp(phone, code); record('sms', phone, 'OTP', text, null, 'sent', 'msg91'); return true; } catch (e) { /* fall through */ }
  }
  if (brevo.smsEnabled) {
    try { const ref = await brevo.sms(phone, text); record('sms', phone, 'OTP', text, null, 'sent', ref); return true; } catch (e) { record('sms', phone, 'OTP', text, null, 'failed', null, e.message); return false; }
  }
  record('sms', phone, 'OTP', text, null, 'test');
  return false;
}

function bookingInfo(id) {
  return db.prepare(`SELECT b.*, c.name customer_name, c.phone customer_phone, c.email customer_email,
    w.name worker_name, w.phone worker_phone, w.rating worker_rating,
    (SELECT GROUP_CONCAT(name || ' x' || qty, ', ') FROM booking_items WHERE booking_id = b.id) items,
    a.house, a.street, ar.locality
    FROM bookings b JOIN customers c ON c.id = b.customer_id LEFT JOIN workers w ON w.id = b.worker_id
    LEFT JOIN addresses a ON a.id = b.address_id LEFT JOIN areas ar ON ar.pincode = b.pincode WHERE b.id = ?`).get(id);
}

function when(b) {
  const d = new Date(b.service_date + 'T' + b.slot + ':00');
  return d.toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

const row = (k, v) => `<tr><td style="padding:6px 0;color:#666">${k}</td><td style="padding:6px 0;text-align:right">${v}</td></tr>`;
const button = (href, text) => `<p style="margin:20px 0 0"><a href="${href}" style="background:#0f766e;color:#fff;padding:11px 18px;border-radius:6px;text-decoration:none;font-weight:bold">${text}</a></p>`;

async function onEvent(bookingId, status, note) {
  const b = bookingInfo(bookingId);
  if (!b) return;
  const link = `${BASE()}/bookings/${b.code}`;
  // Escaped copy for email HTML; SMS uses the plain text.
  const e = { ...b };
  for (const k of ['customer_name', 'worker_name', 'items', 'house', 'street', 'locality']) if (b[k]) e[k] = esc(b[k]);
  const hiHtml = e.customer_name ? `Hi ${e.customer_name.split(' ')[0]},` : 'Hi,';

  switch (status) {
    case 'paid':
      await sms(b.customer_phone, `${BRAND()}: Booking ${b.code} confirmed for ${when(b)}. We are assigning a professional. Track: ${link}`, b.id);
      await email(b.customer_email, b.customer_name, `Booking confirmed: ${b.code}`, layout('Your booking is confirmed', `
        <p>${hiHtml} thanks for booking with ${BRAND()}. We're assigning a verified professional and will update you shortly.</p>
        <table width="100%" style="font-size:14px;border-top:1px solid #eee;margin-top:12px">
          ${row('Booking ID', b.code)}${row('Service', b.items)}${row('When', when(b))}${row('Address', `${e.house}${e.street ? ', ' + b.street : ''}, ${e.locality}`)}${row('<b>Amount paid</b>', `<b>${rupees(b.total)}</b>`)}
        </table>${button(link, 'Track booking')}`), b.id);
      break;
    case 'assigned':
      await sms(b.customer_phone, `${BRAND()}: ${b.worker_name} (rated ${b.worker_rating}) will do your service on ${when(b)}. Share OTP ${b.start_otp} only when they arrive.`, b.id);
      await email(b.customer_email, b.customer_name, `Professional assigned for ${b.code}`, layout(`${e.worker_name} is your professional`, `
        <p>${hiHtml} ${e.worker_name} has accepted your booking for ${when(b)}.</p>
        <p style="font-size:15px">Start code (share only when they arrive): <b style="font-size:20px;letter-spacing:3px">${e.start_otp}</b></p>${button(link, 'View booking')}`), b.id);
      await sms(b.worker_phone, `${BRAND()}: Job ${b.code} confirmed. ${b.items} at ${b.locality} on ${when(b)}.`, b.id);
      break;
    case 'en_route':
      await sms(b.customer_phone, `${BRAND()}: ${b.worker_name} is on the way for booking ${b.code}. OTP to start: ${b.start_otp}.`, b.id);
      break;
    case 'arrived':
      await sms(b.customer_phone, `${BRAND()}: ${b.worker_name} has reached your address. Share OTP ${b.start_otp} to start the service.`, b.id);
      break;
    case 'in_progress':
      await sms(b.customer_phone, `${BRAND()}: Your service has started (${b.code}).`, b.id);
      break;
    case 'completed':
      await sms(b.customer_phone, `${BRAND()}: Service ${b.code} completed. How did ${b.worker_name} do? Rate here: ${link}`, b.id);
      await email(b.customer_email, b.customer_name, `Service completed: ${b.code}`, layout('Your service is complete', `
        <p>${hiHtml} ${e.worker_name} has completed your service. Your invoice is ready.</p>
        <table width="100%" style="font-size:14px;border-top:1px solid #eee;margin-top:12px">
          ${row('Service', b.items)}${row('Item total', rupees(b.item_total))}${e.discount ? row('Discount', '- ' + rupees(b.discount)) : ''}
          ${row('Taxes and fees', rupees(b.platform_fee + b.visit_fee + b.tax))}${row('<b>Total paid</b>', `<b>${rupees(b.total)}</b>`)}
        </table>${button(link, 'Rate your service')}`), b.id);
      break;
    case 'cancelled':
      await sms(b.customer_phone, `${BRAND()}: Booking ${b.code} is cancelled.${b.refund_amount ? ` Refund of ${rupees(b.refund_amount)} initiated.` : ''}`, b.id);
      await email(b.customer_email, b.customer_name, `Booking cancelled: ${b.code}`, layout('Your booking is cancelled', `
        <p>${hiHtml} your booking ${e.code} for ${when(b)} has been cancelled.</p>
        ${e.refund_amount ? `<p>A refund of <b>${rupees(b.refund_amount)}</b> has been initiated to your original payment method. It usually reaches you in 5–7 working days.</p>` : ''}`), b.id);
      if (b.worker_phone) await sms(b.worker_phone, `${BRAND()}: Job ${b.code} on ${when(b)} was cancelled by the customer.`, b.id);
      break;
    case 'rescheduled':
      await sms(b.customer_phone, `${BRAND()}: Booking ${b.code} moved to ${when(b)}.`, b.id);
      break;
    case 'offer_sent': {
      const o = db.prepare(`SELECT w.phone FROM offers o JOIN workers w ON w.id = o.worker_id WHERE o.booking_id = ? ORDER BY o.id DESC LIMIT 1`).get(b.id);
      if (o) await sms(o.phone, `${BRAND()}: New job near ${b.locality} on ${when(b)}. Open the partner app to accept within 60 seconds.`, b.id);
      break;
    }
    case 'unassigned':
      if (process.env.OPS_EMAIL) await email(process.env.OPS_EMAIL, 'Ops', `Action needed: ${b.code} has no professional`, layout('Booking needs manual assignment', `<p>${esc(note)}</p><p>${e.items}, ${e.locality}, ${when(b)}</p>`), b.id);
      break;
    default:
  }
}

async function partnerStatus(worker) {
  const map = {
    approved: `${BRAND()}: Congratulations ${worker.name.split(' ')[0]}! Your partner account is approved. Log in and go online to start getting jobs.`,
    rejected: `${BRAND()}: Your partner application could not be approved${worker.reject_reason ? ': ' + worker.reject_reason : ''}. You can re-apply with correct documents.`,
    suspended: `${BRAND()}: Your partner account is on hold. Please contact the partner support team.`,
    pending: `${BRAND()}: We received your partner application. Our team will verify your documents within 48 hours.`,
  };
  if (map[worker.status]) await sms(worker.phone, map[worker.status]);
  if (worker.email && map[worker.status]) await email(worker.email, worker.name, `Partner application: ${worker.status}`, layout('Partner application update', `<p>${esc(map[worker.status].replace(BRAND() + ': ', ''))}</p>`));
}

async function payoutPaid(p, worker) {
  await sms(worker.phone, `${BRAND()}: ${rupees(p.net)} for ${p.jobs} job(s) (${p.period_start} to ${p.period_end}) has been sent to your bank account. Ref ${p.reference}.`);
}

module.exports = { otp, onEvent, partnerStatus, payoutPaid, sms, email };
