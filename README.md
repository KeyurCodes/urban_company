# Urban Company — Home Services Platform (Beta)

A complete home services marketplace for cleaning, dishwashing and household help, in three parts:

| Part | URL | Who uses it |
| --- | --- | --- |
| Customer website | http://localhost:3000 | Customers book and pay for services |
| Partner app | http://localhost:3000/partner | Professionals register, accept jobs and track earnings (built for phones) |
| Ops panel | http://localhost:3000/admin | Your team runs bookings, approvals, prices and payouts |

## Run it

1. Install **Node.js 22 (LTS) or newer** from https://nodejs.org. Nothing else is needed: the database is built into Node.
2. Open a terminal in this folder and run:

```bash
npm install
npm start
```

3. Open http://localhost:3000

The first start creates the database and loads starter data: 3 categories, 10 services, 19 areas across Noida, Delhi, Gurugram, Bengaluru, Mumbai and Ahmedabad, 16 professionals and 2 coupons.

To wipe everything and start fresh: `npm run reset`

## Logins for the demo

- **Customer:** any 10-digit mobile number. Until SMS is connected, the 4-digit code is shown on the screen.
- **Partners (approved and online unless noted):**

| City | Name and phone |
| --- | --- |
| Noida | Sunita Yadav 9811000101 (Sector 62), Rakesh Kumar 9811000102 (Sector 18), Pooja Sharma 9811000103 (Sector 137) |
| Delhi | Anil Verma 9811000104, Rekha Devi 9811000105 |
| Gurugram | Manoj Singh 9811000106 |
| Bengaluru | Lakshmi Gowda 9845000107, Suresh Naik 9845000108 |
| Mumbai | Asha Patil 9820000109, Vinod Jadhav 9820000110 |
| Ahmedabad | Meena Parmar 9825000001, Ravi Solanki 9825000002, Kavita Rathod 9825000003, Imran Shaikh 9825000004, Sonal Vaghela 9825000005 (offline), Deepak Chauhan 9825000006 (waiting for approval) |
- **Ops panel:** admin@homeserv.in / admin123 (change these in `.env`)

## Try the full flow

1. In one browser window, choose Sector 62, Noida, book a service and pay. On checkout, tap the map to pick your address; it asks "Use this address?" and fills the form.
2. In a second window (a private/incognito window works), log in as Sunita (9811000101). The job pops up with a 60-second timer. Accept it.
3. Tap "I'm on my way". The customer's booking page now shows Sunita moving towards the house with distance and minutes left. Tap "I've arrived", enter the customer's start code, then mark the job complete.
4. Back as the customer, rate the service and download the invoice.
5. In the ops panel, see it on the dashboard, create the payout statement and mark it paid.

## Connecting real services

Copy `.env.example` to `.env`, fill in the keys you have, and restart. Anything left empty keeps working in test mode.

| Service | What it does | Without keys |
| --- | --- | --- |
| **Razorpay** (use Test Mode keys `rzp_test_...`) | Real Razorpay checkout with UPI, cards, net banking; refunds on cancellation | Built-in test checkout |
| **Gmail (SMTP)** | Booking emails from your Gmail using an App Password; easiest to set up | Emails saved in Ops > Messages |
| **Brevo** (free plan) | Booking emails: confirmation, professional assigned, completed with invoice, cancellation | Emails saved in Ops > Messages |
| **Brevo SMS / MSG91** | OTP and booking SMS | OTP shown on screen; SMS saved in Ops > Messages |
| **Google Maps** | Google map, Google address search | Free OpenFreeMap map (OpenStreetMap data, no key, no limits) with OpenStreetMap address search |

Razorpay test payments: UPI `success@razorpay`, or card `4111 1111 1111 1111` with any future expiry and CVV.

Ops > Settings shows which services are connected.

## Maps and live location

- Customers see how many professionals are online near them, as dots on the map (positions are blurred for the professionals' privacy).
- At checkout, customers tap the map or drag the pin; the app looks up the address, asks "Use this address?", and fills the street and pincode.
- The partner app shares the phone's GPS every 15 seconds while the partner is online. Matching uses this live location when it's fresher than 15 minutes, otherwise the partner's home area.
- Customers track the professional live on their booking page, with distance and minutes left, until "Arrived".
- **Demo mode:** on a single laptop there's no real GPS movement, so when a partner taps "I'm on my way" without live GPS, the app moves them towards the customer over 3 minutes. Turn this off in Ops > Settings before going live.
- Browsers only share GPS on `https://` sites or `localhost`. To test the partner app on a phone, put the app online with HTTPS (any normal hosting gives you this).

## How matching works

When a payment succeeds, the system looks for professionals who:

- are approved and online,
- have the right skill,
- work in the booking's pincode,
- are free at that time and within 8 km.

It offers the job to one person at a time: the one with the fewest jobs that day, then the closest, then the highest rated. If they decline or don't answer in 60 seconds, the next person gets it. After 5 offers or 10 minutes, the booking is flagged in the ops panel for manual assignment. All of these numbers can be changed in Ops > Settings.

## Business rules (editable in Ops > Settings)

- Commission 20% of the service value. The professional keeps the rest.
- Platform fee Rs 49 plus 18% GST on fees.
- Visit fee Rs 79 on orders below Rs 499.
- Free cancellation until 3 hours before the slot, Rs 99 fee after that.
- 6 slots a day, 4 bookings per slot per pincode, bookable 7 days ahead.

## Project layout

```
server.js            App setup and startup
src/db.js            Database tables and settings (SQLite built into Node)
src/seed.js          Starter data
src/dispatch.js      Matching professionals to bookings
src/notify.js        SMS and email for every booking step
src/integrations.js  Razorpay, Brevo, MSG91
src/routes/          customer.js, partner.js, admin.js
views/               Page templates (EJS)
public/              CSS and browser scripts
data/                Database file (created on first run)
uploads/             Partner documents and job photos
```

Tech: Node.js, Express, EJS, SQLite (built into Node), MapLibre with OpenFreeMap (or Google Maps).
