// Deletes all bookings, customers and uploads and loads the starter data again.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
for (const f of ['homeserv.db', 'homeserv.db-wal', 'homeserv.db-shm']) fs.rmSync(path.join(root, 'data', f), { force: true });
for (const f of fs.readdirSync(path.join(root, 'uploads'))) if (f !== '.gitkeep') fs.rmSync(path.join(root, 'uploads', f), { recursive: true, force: true });
fs.mkdirSync(path.join(root, 'uploads', 'catalog'), { recursive: true });
const { seed, topUp } = require('../src/seed');
seed();
topUp();
console.log('Database reset. Starter data loaded.');
