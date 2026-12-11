// Loads starter data the first time the app runs (or when you run `npm run reset`).
const { db } = require('./db');

function seed() {
  const has = db.prepare('SELECT COUNT(*) n FROM categories').get().n;
  if (has) return false;

  const tx = db.transaction(() => {
    const cat = db.prepare('INSERT INTO categories (slug, name, tagline, icon, sort) VALUES (?, ?, ?, ?, ?)');
    const svc = db.prepare(`INSERT INTO services (category_id, slug, name, description, duration_min, includes, excludes, rating, rating_count, bookings_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const variant = db.prepare('INSERT INTO variants (service_id, label, price) VALUES (?, ?, ?)');

    const catalogue = [
      {
        slug: 'home-cleaning', name: 'Home Cleaning', tagline: 'Deep cleaning by trained teams', icon: 'home',
        services: [
          ['full-home-deep-cleaning', 'Full Home Deep Cleaning', 'Top-to-bottom cleaning of every room, kitchen and bathrooms, done with machines and safe chemicals.', 240,
            'Floor scrubbing and mopping|Dusting of fans, lights and furniture|Kitchen and bathroom deep clean|Window and grill cleaning (inside)',
            'Wall washing|Shifting heavy furniture|Outside window glass', 4.8, 1840, 5200,
            [['1 BHK', 2499], ['2 BHK', 3299], ['3 BHK', 4199], ['4 BHK', 5199]]],
          ['bathroom-cleaning', 'Bathroom Cleaning', 'Hard-water stain removal, tiles, fittings and floor scrubbed clean.', 60,
            'Tiles and grout scrubbing|Taps, shower and fittings descaling|Toilet and basin disinfection|Mirror and cabinet wipe',
            'Ceiling cleaning|Seepage and leak repair', 4.7, 2410, 7300,
            [['1 bathroom', 499], ['2 bathrooms', 899], ['3 bathrooms', 1299]]],
          ['sofa-carpet-cleaning', 'Sofa & Carpet Cleaning', 'Dry vacuum plus wet shampooing to remove dust, stains and odour.', 90,
            'Vacuuming|Foam shampoo|Stain treatment|Fabric-safe drying',
            'Leather sofas|Permanent stain guarantee', 4.6, 980, 2600,
            [['3 seats', 599], ['5 seats', 899], ['7 seats', 1199]]],
          ['balcony-window-cleaning', 'Balcony & Window Cleaning', 'Glass, grills, tracks and balcony floor cleaned and washed.', 75,
            'Glass cleaning (inside)|Grill and track cleaning|Balcony floor wash',
            'Outside glass on high floors', 4.5, 410, 1100,
            [['Up to 4 windows', 449], ['Up to 8 windows', 799]]],
        ],
      },
      {
        slug: 'kitchen-dishes', name: 'Kitchen & Dishwashing', tagline: 'Spotless kitchen, clean utensils', icon: 'kitchen',
        services: [
          ['kitchen-deep-cleaning', 'Kitchen Deep Cleaning', 'Grease removal from slab, tiles, chimney exterior, cabinets and sink.', 180,
            'Slab and wall tiles degreasing|Cabinet exterior and interior wipe|Sink and tap descaling|Chimney and stove exterior',
            'Chimney motor service|Appliance repair', 4.7, 1320, 3900,
            [['Standard kitchen', 1299], ['Large kitchen', 1699]]],
          ['dishwashing', 'Dishwashing', 'Utensils washed, dried and stacked. Book once or for the whole week.', 60,
            'Washing all used utensils|Drying and stacking|Sink wipe after work',
            'Cooking|Floor mopping', 4.6, 2150, 8800,
            [['1 visit', 249], ['5 visits', 1099], ['10 visits', 1999]]],
          ['fridge-cleaning', 'Fridge Cleaning', 'Shelves, trays and seals cleaned, inside and out.', 45,
            'Shelves and trays washed|Rubber seal cleaning|Outside wipe',
            'Gas refill|Repair', 4.5, 520, 1400,
            [['Single door', 349], ['Double door', 499]]],
        ],
      },
      {
        slug: 'household-help', name: 'Household Help', tagline: 'Everyday chores, handled', icon: 'help',
        services: [
          ['home-help-4-hours', 'Home Help (4 hours)', 'A trained helper for sweeping, mopping, dusting, dishes and folding clothes.', 240,
            'Sweeping and mopping|Dusting|Dishwashing|Folding clothes',
            'Cooking|Childcare|Elder care', 4.6, 1720, 6100,
            [['4 hours', 699], ['8 hours', 1299]]],
          ['laundry-ironing', 'Laundry & Ironing', 'Clothes washed in your machine, dried and ironed at home.', 120,
            'Machine wash|Drying|Ironing and folding',
            'Dry cleaning|Hand wash of delicate fabric', 4.5, 640, 2000,
            [['Up to 15 clothes', 199], ['Up to 30 clothes', 349]]],
          ['move-in-cleaning', 'Move-in / Move-out Cleaning', 'Empty-home cleaning before you move in or after you move out.', 300,
            'All rooms, kitchen and bathrooms|Cabinets inside and out|Doors, windows and switchboards',
            'Painting touch-ups|Pest control', 4.8, 300, 800,
            [['1 BHK', 2999], ['2 BHK', 3899], ['3 BHK', 4799]]],
        ],
      },
    ];

    catalogue.forEach((c, i) => {
      const catId = cat.run(c.slug, c.name, c.tagline, c.icon, i).lastInsertRowid;
      for (const [slug, name, desc, dur, inc, exc, rating, rc, bc, vars] of c.services) {
        const sid = svc.run(catId, slug, name, desc, dur, inc, exc, rating, rc, bc).lastInsertRowid;
        for (const [label, price] of vars) variant.run(sid, label, price);
      }
    });

    const coupon = db.prepare('INSERT INTO coupons (code, kind, value, max_discount, min_order, max_uses, description) VALUES (?, ?, ?, ?, ?, ?, ?)');
    coupon.run('FIRST100', 'flat', 100, null, 499, null, 'Rs 100 off on your first booking');
    db.prepare(`UPDATE coupons SET first_only = 1 WHERE code = 'FIRST100'`).run();
    coupon.run('CLEAN15', 'pct', 15, 400, 999, 500, '15% off up to Rs 400 on orders above Rs 999');
  });

  tx();
  return true;
}

// Service areas and starter professionals. Added on every start if missing,
// so older databases pick up new cities too.
const AREAS = [
  ['380015', 'Satellite', 'Ahmedabad', 23.0300, 72.5170],
  ['380054', 'Bodakdev', 'Ahmedabad', 23.0400, 72.5070],
  ['380059', 'Thaltej', 'Ahmedabad', 23.0500, 72.5000],
  ['380009', 'Navrangpura', 'Ahmedabad', 23.0370, 72.5600],
  ['380006', 'Paldi', 'Ahmedabad', 23.0120, 72.5650],
  ['380013', 'Naranpura', 'Ahmedabad', 23.0620, 72.5550],
  ['201301', 'Sector 18', 'Noida', 28.5708, 77.3260],
  ['201309', 'Sector 62', 'Noida', 28.6270, 77.3720],
  ['201303', 'Sector 50', 'Noida', 28.5700, 77.3600],
  ['201305', 'Sector 137', 'Noida', 28.5115, 77.4080],
  ['110017', 'Malviya Nagar', 'Delhi', 28.5355, 77.2100],
  ['110024', 'Lajpat Nagar', 'Delhi', 28.5677, 77.2433],
  ['122002', 'DLF Phase 1', 'Gurugram', 28.4710, 77.0950],
  ['122018', 'Sohna Road', 'Gurugram', 28.4100, 77.0400],
  ['560034', 'Koramangala', 'Bengaluru', 12.9352, 77.6245],
  ['560038', 'Indiranagar', 'Bengaluru', 12.9784, 77.6408],
  ['560102', 'HSR Layout', 'Bengaluru', 12.9116, 77.6474],
  ['400053', 'Andheri West', 'Mumbai', 19.1364, 72.8296],
  ['400076', 'Powai', 'Mumbai', 19.1176, 72.9060],
];

const ALL = 'home-cleaning,kitchen-dishes,household-help';
// name, phone, gender, home pincode, skills, pincodes, years, languages, aadhaar last 4, PAN, bank, account last 4, IFSC, status, online, rating, ratings, jobs
const WORKERS = [
  ['Meena Parmar', '9825000001', 'Female', '380015', 'home-cleaning,kitchen-dishes', '380015,380054,380059', 6, 'Gujarati, Hindi', '4821', 'ABCPP1234K', 'State Bank of India', '3391', 'SBIN0001234', 'approved', 1, 4.8, 212, 640],
  ['Ravi Solanki', '9825000002', 'Male', '380054', 'home-cleaning', '380054,380015,380059', 4, 'Gujarati, Hindi', '7712', 'BCDPS2345L', 'HDFC Bank', '1180', 'HDFC0000456', 'approved', 1, 4.7, 158, 410],
  ['Kavita Rathod', '9825000003', 'Female', '380009', 'kitchen-dishes,household-help', '380009,380006,380013', 3, 'Gujarati, Hindi', '5520', 'CDEPR3456M', 'Bank of Baroda', '9043', 'BARB0NAVRAN', 'approved', 1, 4.6, 97, 260],
  ['Imran Shaikh', '9825000004', 'Male', '380006', 'home-cleaning,household-help', '380006,380009,380015', 5, 'Hindi, Gujarati', '1298', 'DEFPS4567N', 'ICICI Bank', '6620', 'ICIC0000789', 'approved', 1, 4.7, 176, 455],
  ['Sonal Vaghela', '9825000005', 'Female', '380013', 'household-help,kitchen-dishes', '380013,380009,380059', 2, 'Gujarati', '6634', 'EFGPV5678P', 'Axis Bank', '2275', 'UTIB0000321', 'approved', 0, 4.5, 61, 140],
  ['Deepak Chauhan', '9825000006', 'Male', '380059', 'home-cleaning', '380059,380054', 1, 'Gujarati, Hindi', '8890', 'FGHPC6789Q', 'Kotak Mahindra Bank', '5512', 'KKBK0000654', 'pending', 0, 0, 0, 0],
  ['Sunita Yadav', '9811000101', 'Female', '201309', ALL, '201309,201301,201303', 5, 'Hindi', '3107', 'GHIPY7890R', 'Punjab National Bank', '4410', 'PUNB0123400', 'approved', 1, 4.8, 190, 520],
  ['Rakesh Kumar', '9811000102', 'Male', '201301', 'home-cleaning,household-help', '201301,201303,201309', 4, 'Hindi', '6672', 'HIJPK8901S', 'State Bank of India', '7781', 'SBIN0004567', 'approved', 1, 4.7, 143, 380],
  ['Pooja Sharma', '9811000103', 'Female', '201305', 'kitchen-dishes,household-help', '201305,201303', 3, 'Hindi, English', '2290', 'IJKPS9012T', 'HDFC Bank', '9020', 'HDFC0001122', 'approved', 1, 4.6, 88, 230],
  ['Anil Verma', '9811000104', 'Male', '110017', ALL, '110017,110024', 6, 'Hindi', '5530', 'JKLPV0123U', 'Canara Bank', '6634', 'CNRB0001234', 'approved', 1, 4.7, 201, 590],
  ['Rekha Devi', '9811000105', 'Female', '110024', 'kitchen-dishes,household-help', '110024,110017', 4, 'Hindi', '8812', 'KLMPD1234V', 'ICICI Bank', '1204', 'ICIC0001456', 'approved', 1, 4.6, 120, 330],
  ['Manoj Singh', '9811000106', 'Male', '122002', ALL, '122002,122018', 5, 'Hindi', '4416', 'LMNPS2345W', 'Axis Bank', '3398', 'UTIB0001789', 'approved', 1, 4.7, 167, 470],
  ['Lakshmi Gowda', '9845000107', 'Female', '560034', ALL, '560034,560102,560038', 7, 'Kannada, Hindi', '7703', 'MNOPG3456X', 'Canara Bank', '5561', 'CNRB0002345', 'approved', 1, 4.8, 230, 700],
  ['Suresh Naik', '9845000108', 'Male', '560038', 'home-cleaning,household-help', '560038,560034', 4, 'Kannada, English', '1186', 'NOPPN4567Y', 'Karnataka Bank', '8802', 'KARB0000123', 'approved', 1, 4.6, 110, 300],
  ['Asha Patil', '9820000109', 'Female', '400053', ALL, '400053,400076', 5, 'Marathi, Hindi', '9024', 'OPQPP5678Z', 'Bank of Maharashtra', '2219', 'MAHB0000456', 'approved', 1, 4.7, 156, 420],
  ['Vinod Jadhav', '9820000110', 'Male', '400076', 'home-cleaning,kitchen-dishes', '400076,400053', 3, 'Marathi, Hindi', '3345', 'PQRPJ6789A', 'State Bank of India', '6677', 'SBIN0007890', 'approved', 1, 4.6, 92, 250],
];

function topUp() {
  const addArea = db.prepare('INSERT OR IGNORE INTO areas (pincode, locality, city, lat, lng) VALUES (?, ?, ?, ?, ?)');
  const loc = db.prepare('SELECT lat, lng FROM areas WHERE pincode = ?');
  const hasWorker = db.prepare('SELECT 1 FROM workers WHERE phone = ?');
  const addWorker = db.prepare(`INSERT INTO workers (name, phone, gender, home_pincode, skills, pincodes, experience_years, languages,
    aadhaar_last4, pan, bank_name, account_last4, ifsc, status, online, rating, rating_count, jobs_done, lat, lng, approved_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 'approved' THEN datetime('now','localtime') END)`);
  let added = 0;
  db.transaction(() => {
    for (const a of AREAS) added += Number(addArea.run(...a).changes);
    for (const w of WORKERS) {
      if (hasWorker.get(w[1])) continue;
      const l = loc.get(w[3]);
      addWorker.run(...w, l.lat, l.lng, w[13]);
      added++;
    }
  })();
  // One-time fixes for databases made by earlier versions.
  const { setting, setSetting } = require('./db');
  if (setting('m_first100') !== '1') {
    db.prepare(`UPDATE coupons SET first_only = 1 WHERE code = 'FIRST100'`).run();
    setSetting('m_first100', '1');
  }
  return added;
}

module.exports = { seed, topUp };

if (require.main === module) {
  const fresh = seed();
  topUp();
  console.log(fresh ? 'Starter data loaded.' : 'Data already present; added any missing areas and professionals.');
}
