// Thin wrapper over Node's built-in SQLite (node:sqlite, Node 22.5+), so the
// project installs without compiling anything.
let open;

try {
  const { DatabaseSync } = require('node:sqlite');
  open = file => {
    const raw = new DatabaseSync(file);
    let depth = 0;
    return {
      exec: sql => raw.exec(sql),
      pragma: p => raw.exec(`PRAGMA ${p}`),
      prepare: sql => {
        const st = raw.prepare(sql);
        // Same rules as better-sqlite3: undefined becomes NULL, booleans become 1/0.
        const clean = a => a.map(v => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v));
        return {
          run: (...a) => st.run(...clean(a)),
          get: (...a) => st.get(...clean(a)),
          all: (...a) => st.all(...clean(a)),
        };
      },
      transaction: fn => (...args) => {
        const sp = `sp${depth++}`;
        raw.exec(depth === 1 ? 'BEGIN' : `SAVEPOINT ${sp}`);
        try {
          const out = fn(...args);
          raw.exec(depth === 1 ? 'COMMIT' : `RELEASE ${sp}`);
          return out;
        } catch (e) {
          raw.exec(depth === 1 ? 'ROLLBACK' : `ROLLBACK TO ${sp}`);
          throw e;
        } finally {
          depth--;
        }
      },
    };
  };
} catch (e) {
  try {
    const Database = require('better-sqlite3');
    open = file => new Database(file);
  } catch (e2) {
    console.error('\nThis app needs Node.js 22.13 or newer (it uses the SQLite built into Node).');
    console.error('Download the LTS version from https://nodejs.org and run npm start again.\n');
    process.exit(1);
  }
}

module.exports = { open };
