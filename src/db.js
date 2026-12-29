const { Pool, types } = require('pg');

types.setTypeParser(1082, v => v); // DATE columns come back as 'YYYY-MM-DD'

const url = process.env.DATABASE_URL || process.env.POSTGRES_URL; // POSTGRES_URL is what some Vercel database integrations set
if (!url) console.warn('DATABASE_URL is not set');
const local = /@(localhost|127\.0\.0\.1)(:|\/)/.test(url || '') || process.env.PGSSL === 'off';

const pool = new Pool({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false }, max: 5 });

async function tx(fn) {
  const c = await pool.connect();
  try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
  finally { c.release(); }
}

module.exports = { pool, q: (text, params) => pool.query(text, params), tx };
