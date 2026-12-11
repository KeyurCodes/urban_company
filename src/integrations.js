// Outside services. Each one uses real keys from .env when they are set,
// and falls back to a local test mode when they are not, so the app always runs.
const crypto = require('crypto');

const env = process.env;

/* Razorpay (use test keys rzp_test_... while in beta) */
const razorpay = {
  enabled: Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET),
  keyId: env.RAZORPAY_KEY_ID,
  testMode: !env.RAZORPAY_KEY_ID || env.RAZORPAY_KEY_ID.startsWith('rzp_test_'),

  auth() {
    return 'Basic ' + Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
  },

  async createOrder(amountRupees, receipt) {
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: { Authorization: this.auth(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: amountRupees * 100, currency: 'INR', receipt }),
    });
    if (!res.ok) throw new Error('Razorpay order failed: ' + (await res.text()));
    return res.json();
  },

  verifySignature(orderId, paymentId, signature) {
    const expected = crypto.createHmac('sha256', env.RAZORPAY_KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
    const given = Buffer.from(String(signature || ''));
    return given.length === expected.length && crypto.timingSafeEqual(Buffer.from(expected), given);
  },

  async refund(paymentId, amountRupees) {
    const res = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}/refund`, {
      method: 'POST',
      headers: { Authorization: this.auth(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: amountRupees * 100 }),
    });
    if (!res.ok) throw new Error('Razorpay refund failed: ' + (await res.text()));
    return res.json();
  },
};

/* Brevo (free plan: 300 emails a day) */
const brevo = {
  enabled: Boolean(env.BREVO_API_KEY && env.BREVO_SENDER_EMAIL),
  smsEnabled: Boolean(env.BREVO_API_KEY && env.BREVO_SMS_SENDER),

  async email(to, toName, subject, html) {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { email: env.BREVO_SENDER_EMAIL, name: env.BREVO_SENDER_NAME || env.BRAND_NAME || 'HomeServ' },
        to: [{ email: to, name: toName || to }],
        subject,
        htmlContent: html,
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.message || 'Brevo email failed');
    return body.messageId;
  },

  async sms(phone, text) {
    const res = await fetch('https://api.brevo.com/v3/transactionalSMS/sms', {
      method: 'POST',
      headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender: env.BREVO_SMS_SENDER, recipient: '91' + phone, content: text, type: 'transactional' }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.message || 'Brevo SMS failed');
    return String(body.messageId || body.reference || '');
  },
};

/* Email over SMTP, e.g. Gmail with an App Password (free, about 500 emails a day).
   Used instead of Brevo when SMTP_USER and SMTP_PASS are set. */
const smtp = {
  enabled: Boolean(env.SMTP_USER && env.SMTP_PASS),
  transport: null,
  get() {
    if (!this.transport) {
      const nodemailer = require('nodemailer');
      const port = Number(env.SMTP_PORT || 465);
      this.transport = nodemailer.createTransport({
        host: env.SMTP_HOST || 'smtp.gmail.com',
        port,
        secure: port === 465,
        auth: { user: env.SMTP_USER, pass: String(env.SMTP_PASS).replace(/\s+/g, '') },
      });
    }
    return this.transport;
  },
  async email(to, toName, subject, html) {
    const fromName = env.SMTP_FROM_NAME || env.BRAND_NAME || 'HomeServ';
    const info = await this.get().sendMail({ from: `"${fromName}" <${env.SMTP_USER}>`, to: toName ? `"${String(toName).replace(/"/g, '')}" <${to}>` : to, subject, html });
    return info.messageId;
  },
};

/* MSG91 for OTP SMS (optional, Indian DLT-approved template needed) */
const msg91 = {
  enabled: Boolean(env.MSG91_AUTH_KEY && env.MSG91_OTP_TEMPLATE_ID),
  async sendOtp(phone, code) {
    const url = `https://control.msg91.com/api/v5/otp?template_id=${env.MSG91_OTP_TEMPLATE_ID}&mobile=91${phone}&otp=${code}`;
    const res = await fetch(url, { method: 'POST', headers: { authkey: env.MSG91_AUTH_KEY } });
    if (!res.ok) throw new Error('MSG91 failed');
    return true;
  },
};

/* Maps: Google Maps when a key is set (free monthly allowance, billing account needed),
   otherwise OpenFreeMap (free, no key) drawn with MapLibre. */
const maps = {
  provider: env.GOOGLE_MAPS_API_KEY ? 'google' : 'osm',
  googleKey: env.GOOGLE_MAPS_API_KEY || null,
};

module.exports = { razorpay, brevo, smtp, msg91, maps };
