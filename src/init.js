// Runs once per start: creates tables, fills the drop-down lists, makes the
// developer account, and (only if asked) loads made-up sample data.
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { tx } = require('./db');
const L = require('./lookups');

const schema = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');

async function init() {
  await tx(async c => {
    await c.query('SELECT pg_advisory_xact_lock(7342019)');
    await c.query(schema);
    const up = async (table, list) => {
      for (const [i, [code, label]] of list.entries())
        await c.query(`INSERT INTO ${table} (code,label,sort) VALUES ($1,$2,$3) ON CONFLICT (code) DO UPDATE SET label=EXCLUDED.label, sort=EXCLUDED.sort`, [code, label, i]);
    };
    await up('complaint_categories', L.categories);
    await up('resolution_codes', L.resolutions);
    await up('operators', L.operators);

    const { rows } = await c.query("SELECT count(*)::int AS n FROM staff WHERE role='developer'");
    if (!rows[0].n) {
      const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
      // Without ADMIN_PASSWORD the developer signs in with the office passcode.
      const pw = process.env.ADMIN_PASSWORD || process.env.OFFICE_PASSCODE || '';
      if (email && pw.length >= (process.env.ADMIN_PASSWORD ? 8 : 6)) {
        const name = process.env.ADMIN_NAME || 'App Supervisor', hash = await bcrypt.hash(pw, 10);
        // If the developer is already on the staff list by name, turn that row into the developer.
        const same = (await c.query('SELECT id FROM staff WHERE lower(full_name)=lower($1) AND email IS NULL ORDER BY id LIMIT 1', [name])).rows[0];
        if (same) await c.query("UPDATE staff SET email=$2, role='developer', password_hash=$3, active=TRUE WHERE id=$1", [same.id, email, hash]);
        else await c.query(`INSERT INTO staff (staff_no,full_name,email,unit,role,password_hash) VALUES (NULL,$1,$2,'Supervisor','developer',$3)
                       ON CONFLICT (email) DO UPDATE SET role='developer', active=TRUE`, [name, email, hash]);
        console.log('Developer account created for', email);
      } else {
        console.warn('No developer account yet: set ADMIN_EMAIL and either ADMIN_PASSWORD (8+ characters) or OFFICE_PASSCODE, and restart.');
      }
    }

    // OFFICE_PASSCODE in the hosting settings sets the shared staff passcode (stored hashed).
    const code = process.env.OFFICE_PASSCODE || '';
    if (code.length >= 6) {
      const cur = (await c.query("SELECT value FROM settings WHERE key='office_passcode'")).rows[0];
      if (!cur || !(await bcrypt.compare(code, cur.value)))
        await c.query("INSERT INTO settings (key,value,updated_at) VALUES ('office_passcode',$1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at", [await bcrypt.hash(code, 10), new Date()]);
    } else if (code) console.warn('OFFICE_PASSCODE must be at least 6 characters; ignored.');

    // When the developer uses the office passcode, keep their password in step with it.
    const devEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    if (!process.env.ADMIN_PASSWORD && devEmail && code.length >= 6) {
      const dev = (await c.query("SELECT id, password_hash FROM staff WHERE lower(email)=$1 AND role='developer'", [devEmail])).rows[0];
      if (dev && !(dev.password_hash && await bcrypt.compare(code, dev.password_hash)))
        await c.query('UPDATE staff SET password_hash=$2, sessions_reset_at=$3 WHERE id=$1', [dev.id, await bcrypt.hash(code, 10), new Date()]);
    }

    for (const name of require('./staff-list'))
      await c.query(`INSERT INTO staff (full_name, role) SELECT $1, 'staff' WHERE NOT EXISTS (SELECT 1 FROM staff WHERE lower(full_name)=lower($1))`, [name]);

    // Name sign-in (the default): with no supervisor yet, ADMIN_NAME's row becomes the supervisor,
    // who then opens the Supervisor tab by picking their name, with no password.
    const namesMode = process.env.ACCESS_MODE !== 'open' && process.env.ACCESS_MODE !== 'passcode';
    const supName = (process.env.ADMIN_NAME || '').trim();
    if (namesMode && supName && !(await c.query("SELECT 1 FROM staff WHERE role='developer' AND active")).rows.length) {
      const em = (process.env.ADMIN_EMAIL || '').trim().toLowerCase() || null;
      const taken = em && (await c.query('SELECT 1 FROM staff WHERE lower(email)=$1', [em])).rows.length;
      const row = (await c.query('SELECT id FROM staff WHERE lower(full_name)=lower($1) ORDER BY id LIMIT 1', [supName])).rows[0];
      if (row) await c.query("UPDATE staff SET role='developer', active=TRUE, email=COALESCE(email,$2) WHERE id=$1", [row.id, taken ? null : em]);
      else await c.query("INSERT INTO staff (full_name,email,unit,role) VALUES ($1,$2,'Supervisor','developer')", [supName, taken ? null : em]);
      console.log('Supervisor set to', supName);
    }

    if (process.env.SEED_SAMPLE_DATA === 'true') {
      const n = (await c.query('SELECT count(*)::int AS n FROM complaints')).rows[0].n;
      if (!n) await seedSample(c);
    }
  });
}

// ---- made-up sample data, for demos only ----
async function seedSample(c) {
  const pw = process.env.DEMO_PASSWORD || '';
  if (pw.length < 8) { console.warn('SEED_SAMPLE_DATA is on but DEMO_PASSWORD is missing or short; no sample data loaded.'); return; }
  const hash = await bcrypt.hash(pw, 10);
  const demoStaff = [['PH-0412', 'Amaka Obi', 'amaka.obi@phzo.example', 'Consumer Affairs'], ['PH-0388', 'Tonye Harry', 'tonye.harry@phzo.example', 'Technical Services'], ['PH-0451', 'Emem Udoh', 'emem.udoh@phzo.example', 'Consumer Affairs']];
  const ids = [];
  for (const [no, name, email, unit] of demoStaff) {
    const r = await c.query(`INSERT INTO staff (staff_no,full_name,email,unit,role,password_hash) VALUES ($1,$2,$3,$4,'staff',$5)
      ON CONFLICT (email) DO UPDATE SET full_name=EXCLUDED.full_name RETURNING id`, [no, name, email, unit, hash]);
    ids.push(r.rows[0].id);
  }
  await c.query("INSERT INTO settings (key,value,updated_at) VALUES ('office_passcode',$1,$2) ON CONFLICT (key) DO NOTHING", [hash, new Date()]);
  let seed = 20261229;
  const r = () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const pick = a => a[Math.floor(r() * a.length)];
  const first = ['Ibinabo', 'Tamuno', 'Ekaette', 'Efe', 'Ese', 'Ofonime', 'Boma', 'Ebiere', 'Osaro', 'Nsikak', 'Ifeoma', 'Chinedu', 'Preye', 'Uduak', 'Etim', 'Ruth', 'Kelechi', 'Tari'];
  const last = ['Briggs', 'George', 'Udo', 'Okoro', 'Omoregie', 'Essien', 'Jack', 'Akpan', 'Nwosu', 'Eze', 'Bassey', 'Okon', 'Edewor', 'Amadi', 'Ebi'];
  const devices = [['Tecno', 'Spark 10'], ['Tecno', 'Camon 20'], ['Infinix', 'Hot 30'], ['itel', 'A70'], ['Samsung', 'Galaxy A14'], ['Apple', 'iPhone 12'], ['Xiaomi', 'Redmi Note 12'], ['Nokia', 'C21']];
  const cats = ['reg_how', 'reg_how', 'reg_how', 'genuine_flagged', 'genuine_flagged', 'imei_mismatch', 'dual_imei', 'imported', 'checker_error', 'blocked', 'fake_notice', 'fake_notice', 'lost_stolen', 'other'];
  const ops = ['mtn', 'mtn', 'mtn', 'airtel', 'airtel', 'glo', '9mobile'];
  const pre = { mtn: '0803', airtel: '0802', glo: '0805', '9mobile': '0809' };
  const states = ['Rivers', 'Rivers', 'Rivers', 'Delta', 'Delta', 'Akwa Ibom', 'Bayelsa', 'Cross River', 'Edo'];
  const res = { reg_how: 'advised', genuine_flagged: 'verified', imei_mismatch: 'referred_operator', dual_imei: 'referred_hq', imported: 'advised', checker_error: 'referred_hq', blocked: 'referred_operator', fake_notice: 'advised', lost_stolen: 'referred_operator', other: 'advised' };
  const luhn = s => { for (let d = 0; d < 10; d++) { const x = s + d; let sum = 0; for (let i = 0; i < 15; i++) { let n = +x[14 - i]; if (i % 2) { n *= 2; if (n > 9) n -= 9; } sum += n; } if (sum % 10 === 0) return x; } };
  const imei = () => luhn('35' + Array.from({ length: 12 }, () => Math.floor(r() * 10)).join(''));
  const now = Date.now();
  for (let back = 60; back >= 0; back--) {
    const count = Math.round((back < 20 ? 7 : 3) * (0.5 + r()));
    for (let i = 0; i < count; i++) {
      const recv = new Date(now - back * 864e5 - r() * 10 * 36e5);
      const cat = pick(cats), op = pick(ops), [make, model] = pick(devices), who = pick(ids);
      const name = pick(first) + ' ' + pick(last);
      const done = back >= 2 ? r() < .95 : r() < .4;
      const resolvedAt = done ? new Date(Math.min(+recv + (2 + r() * 30) * 36e5, now - 6e5)) : null;
      const seq = (await c.query("SELECT nextval('complaint_ref_seq') AS n")).rows[0].n;
      const year = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric' }).format(recv);
      const ins = await c.query(`INSERT INTO complaints (ref_no,received_at,channel,inbox_email,sender_email,complainant_name,msisdn,state,operator,device_make,device_model,imei1,category,description,status,assigned_to,resolution_code,resolution_notes,reply_sent,resolved_at,resolved_by,created_by,created_at,updated_at)
        VALUES ($1,$2::timestamptz,'email',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::timestamptz,$20,$15,$2::timestamptz,COALESCE($19::timestamptz,$2::timestamptz)) RETURNING id`,
        [`PHZO-DC-${year}-${String(seq).padStart(5, '0')}`, recv, process.env.INBOX_EMAIL || 'devicechecker.phzo@example.org', name.toLowerCase().replace(' ', '.') + '@example.com', name,
          pre[op] + '555' + String(Math.floor(r() * 1e4)).padStart(4, '0'), pick(states), op, make, model, imei(), cat,
          'Sample complaint about the device checker notice (made-up data).', done ? 'resolved' : pick(['open', 'in_progress']), who,
          done ? res[cat] : null, done ? 'Sample resolution note.' : null, done, resolvedAt, done ? who : null]);
      await c.query("INSERT INTO audit_log (at,staff_id,action,complaint_id,note) VALUES ($1,$2,'create',$3,'Sample data')", [recv, who, ins.rows[0].id]);
    }
  }
  console.log('Sample data loaded.');
}

module.exports = { init };
