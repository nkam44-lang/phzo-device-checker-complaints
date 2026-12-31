// Express app: JSON API under /api plus the single-page front end from web/index.html.
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const cookieSession = require('cookie-session');
const bcrypt = require('bcryptjs');
const { q, tx } = require('./db');
const L = require('./lookups');
const { init } = require('./init');

const TZ = 'Africa/Lagos';
// Staff get in with the shared office passcode and pick their name; developers sign in
// with email and password. ACCESS_MODE=open turns all of that off: people only pick
// their name, and every screen, the dashboard included, is open to anyone with the link.
const OPEN = process.env.ACCESS_MODE === 'open';
// ACCESS_MODE=names (the default): staff pick their name with no passcode; the
// developer still signs in with email and password. ACCESS_MODE=passcode adds the
// shared office passcode in front of the name list.
const NAMES = !OPEN && process.env.ACCESS_MODE !== 'passcode';
const ACTIVE = ['open', 'in_progress', 'escalated'];
const DONE = ['resolved', 'closed'];
const FIELDS = ['received_at', 'channel', 'inbox_email', 'sender_email', 'complainant_name', 'msisdn', 'alt_phone', 'state', 'operator', 'device_make', 'device_model', 'imei1', 'imei2', 'notice_date', 'category', 'description', 'priority', 'status', 'assigned_to', 'resolution_code', 'resolution_notes', 'reply_sent'];
const ENUMS = {
  channel: L.channels, operator: L.operators.map(x => x[0]), state: L.states, category: L.categories.map(x => x[0]),
  priority: L.priorities, status: L.statuses, resolution_code: L.resolutions.map(x => x[0])
};

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Cache-Control': 'no-store' });
  next();
});
app.use(express.json({ limit: '200kb' }));
app.use((req, res, next) => { if (!req.body || typeof req.body !== 'object') req.body = {}; next(); });
// Liveness check; answers before the database is touched.
app.get('/api/health', (req, res) => res.json({ ok: true, database: !!(process.env.DATABASE_URL || process.env.POSTGRES_URL) }));

app.use('/api', (req, res, next) => {
  if (!(process.env.DATABASE_URL || process.env.POSTGRES_URL)) return res.status(503).json({ error: 'The app is not connected to its database yet. Add the database in the hosting settings.' });
  next();
});

let ready = null;
app.use('/api', (req, res, next) => { (ready ||= init().catch(e => { ready = null; throw e; })).then(() => next(), next); });

// Sign-in cookies are signed with SESSION_SECRET if set; otherwise with a random
// key the app makes once and keeps in the database, so no one has to create it.
let sessionMw = null;
async function sessionMiddleware() {
  if (sessionMw) return sessionMw;
  let key = process.env.SESSION_SECRET;
  if (!key) {
    await q("INSERT INTO settings (key,value) VALUES ('session_secret',$1) ON CONFLICT (key) DO NOTHING", [crypto.randomBytes(32).toString('hex')]);
    key = (await q("SELECT value FROM settings WHERE key='session_secret'")).rows[0].value;
  }
  sessionMw = cookieSession({ name: 'dcc', keys: [key], httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', maxAge: 10 * 3600 * 1000 });
  return sessionMw;
}
app.use('/api', (req, res, next) => { sessionMiddleware().then(mw => mw(req, res, next), next); });

// State-changing requests must be JSON (with sameSite cookies this blocks cross-site form posts).
app.use('/api', (req, res, next) => {
  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) && req.path !== '/logout' && !req.is('application/json'))
    return res.status(415).json({ error: 'Send JSON.' });
  next();
});

/* ---------- helpers ---------- */
const lagosDay = d => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
const minute = d => d ? new Date(d).toISOString().slice(0, 16) : '';
const normPhone = v => { let d = String(v || '').replace(/\D/g, ''); if (d.startsWith('234') && d.length === 13) d = '0' + d.slice(3); return d; };
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const audit = (c, staff_id, action, complaint_id, changes, note) =>
  c.query('INSERT INTO audit_log (staff_id,action,complaint_id,changes,note) VALUES ($1,$2,$3,$4,$5)', [staff_id, action, complaint_id || null, changes ? JSON.stringify(changes) : null, note || null]);

function clean(input) {
  const o = {};
  for (const k of FIELDS) {
    if (!(k in input)) continue;
    let v = input[k];
    if (k === 'reply_sent') { o[k] = v === true || v === 'true'; continue; }
    if (k === 'assigned_to') { o[k] = v === '' || v == null ? null : parseInt(v, 10) || null; continue; }
    v = v == null ? '' : String(v).trim().slice(0, k === 'description' || k === 'resolution_notes' ? 5000 : 200);
    if (k === 'msisdn' || k === 'alt_phone') v = normPhone(v);
    if (k === 'imei1' || k === 'imei2') v = v.replace(/\D/g, '');
    if (k === 'sender_email') v = v.toLowerCase();
    o[k] = v === '' ? null : v;
  }
  if (o.received_at) { const d = new Date(o.received_at); o.received_at = isNaN(d) ? 'bad' : d.toISOString(); }
  return o;
}
function validate(c, isNew) {
  const e = [];
  if (!c.received_at || c.received_at === 'bad') e.push('Enter the date and time the complaint came in.');
  else if (new Date(c.received_at) > new Date(Date.now() + 10 * 6e4)) e.push('The date received cannot be in the future.');
  if (!c.complainant_name) e.push('Enter the complainant’s name.');
  if (!/^0[789][01]\d{8}$/.test(c.msisdn || '')) e.push('Enter the phone number as 11 digits, like 08035550142.');
  if (c.alt_phone && !/^0[789][01]\d{8}$/.test(c.alt_phone)) e.push('The other phone number should be 11 digits.');
  for (const k of ['imei1', 'imei2']) if (c[k] && !/^\d{15}$/.test(c[k])) e.push((k === 'imei1' ? 'IMEI 1' : 'IMEI 2') + ' should be 15 digits.');
  if (!c.category) e.push('Pick the complaint type.');
  if (!c.description) e.push('Describe what the complainant says.');
  if (c.sender_email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.sender_email)) e.push('The complainant email looks incomplete.');
  if (c.notice_date && !/^\d{4}-\d{2}-\d{2}$/.test(c.notice_date)) e.push('The notice date is not a date.');
  for (const [k, list] of Object.entries(ENUMS)) if (c[k] && !list.includes(c[k])) e.push(`Unknown value for ${k}.`);
  if (!isNew && DONE.includes(c.status) && !c.resolution_code) e.push('Pick how it was resolved before marking it resolved.');
  return e;
}
const SELECT = `SELECT c.*, a.full_name AS assigned_name, cb.full_name AS created_name, rb.full_name AS resolved_name
  FROM complaints c LEFT JOIN staff a ON a.id=c.assigned_to LEFT JOIN staff cb ON cb.id=c.created_by LEFT JOIN staff rb ON rb.id=c.resolved_by`;
const out = c => { if (!c) return c; for (const k of Object.keys(c)) if (c[k] === null && k !== 'assigned_to' && k !== 'resolved_at' && k !== 'resolved_by') c[k] = ''; return c; };

/* ---------- auth ---------- */
const tries = new Map();
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);
function limited(key) {
  const now = Date.now(), t = (tries.get(key) || []).filter(x => now - x < 15 * 6e4);
  tries.set(key, t);
  return t.length >= 8;
}
async function auth(req, res, next) {
  const id = req.session && req.session.uid;
  if (!id) return bad(res, 'Please sign in.', 401);
  const { rows } = await q('SELECT id,staff_no,full_name,email,unit,role,active,sessions_reset_at FROM staff WHERE id=$1', [id]);
  const r = rows[0];
  const stale = r && r.sessions_reset_at && +r.sessions_reset_at > (req.session.at || 0);
  const viaOffice = req.session.via === 'office';
  const o = viaOffice ? await officeState() : null;
  const passcodeChanged = viaOffice && !OPEN && !NAMES && (!o.set || +o.at > (req.session.office_at || 0));
  if (!r || !r.active || stale || passcodeChanged || (viaOffice && !OPEN && !NAMES && r.role !== 'staff')) { req.session = null; return bad(res, 'Please sign in again.', 401); }
  delete r.sessions_reset_at;
  // A supervisor who picked their name on the Staff tab works with the staff screens only.
  if (req.session.as_staff) r.role = 'staff';
  req.user = r;
  next();
}
async function officeState() {
  const { rows } = await q("SELECT value, updated_at FROM settings WHERE key='office_passcode'");
  return rows[0] ? { set: true, hash: rows[0].value, at: rows[0].updated_at } : { set: false };
}
const officeOpen = async req => {
  if (OPEN || NAMES) return true;
  const o = await officeState();
  return o.set && req.session && req.session.office_at && +o.at <= req.session.office_at && Date.now() - req.session.office_at < 12 * 3600 * 1000;
};
const developer = (req, res, next) => OPEN || req.user.role === 'developer' ? next() : bad(res, 'Only the supervisor account can open this.', 403);
const pubStaff = s => ({ id: s.id, staff_no: s.staff_no || '', full_name: s.full_name, email: s.email || '', unit: s.unit || '', role: s.role, active: s.active, has_password: !!s.password_hash, created_at: s.created_at, last_login_at: s.last_login_at });

const api = express.Router();

api.post('/login', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), pw = String(req.body.password || '');
  const key = req.ip + '|' + email;
  if (limited(key)) return bad(res, 'Too many tries. Wait 15 minutes and try again.', 429);
  const { rows } = await q('SELECT * FROM staff WHERE lower(email)=$1', [email]);
  const s = rows[0];
  const ok = await bcrypt.compare(pw, (s && s.password_hash) || DUMMY_HASH) && !!(s && s.password_hash); // same work whether or not the email exists
  if (!ok || !s.active) {
    tries.get(key).push(Date.now());
    await audit({ query: q }, s ? s.id : null, 'sign_in_failed', null, null, email.slice(0, 80));
    return bad(res, s && ok && !s.active ? 'This account has been switched off. Ask the supervisor to switch it on.' : 'The email or password is not right.', 401);
  }
  tries.delete(key);
  req.session = { uid: s.id, at: Date.now() };
  await q('UPDATE staff SET last_login_at=now() WHERE id=$1', [s.id]);
  await audit({ query: q }, s.id, 'sign_in');
  res.json({ user: { ...pubStaff(s), via: 'password' } });
});
// Sign out. {switch:true} from an office session keeps the office unlocked so the
// next person can pick their name; otherwise the browser is locked again.
api.post('/logout', async (req, res) => {
  const keep = req.body.switch === true && req.session && req.session.via === 'office' && await officeOpen(req) ? req.session.office_at : null;
  if (req.session && req.session.uid) {
    await q('UPDATE staff SET sessions_reset_at=$2 WHERE id=$1', [req.session.uid, new Date()]);
    await audit({ query: q }, req.session.uid, 'sign_out');
  }
  req.session = keep ? { office_at: keep } : null;
  res.json({ ok: true });
});

/* ---------- shared office passcode ---------- */
api.get('/office', async (req, res) => {
  if (OPEN) return res.json({ open: true, set: true, unlocked: true, staff: (await q('SELECT id, full_name FROM staff WHERE active ORDER BY full_name')).rows });
  if (NAMES) return res.json({ names: true, set: true, unlocked: true, staff: (await q("SELECT id, full_name FROM staff WHERE active ORDER BY full_name")).rows, supervisors: (await q("SELECT id, full_name FROM staff WHERE active AND role='developer' ORDER BY full_name")).rows });
  const o = await officeState();
  const unlocked = await officeOpen(req);
  const staff = unlocked ? (await q("SELECT id, full_name FROM staff WHERE active AND role='staff' ORDER BY full_name")).rows : [];
  res.json({ set: o.set, unlocked, staff, from_env: !!process.env.OFFICE_PASSCODE });
});
api.post('/office/unlock', async (req, res) => {
  const key = 'office|' + req.ip;
  if (limited(key)) return bad(res, 'Too many tries. Wait 15 minutes and try again.', 429);
  const o = await officeState();
  if (!o.set) return bad(res, 'The supervisor has not set the office passcode yet.', 409);
  if (!(await bcrypt.compare(String(req.body.passcode || ''), o.hash))) {
    tries.get(key).push(Date.now());
    await audit({ query: q }, null, 'office_failed');
    return bad(res, 'That passcode is not right.', 401);
  }
  tries.delete(key);
  req.session = { office_at: Date.now() };
  await audit({ query: q }, null, 'office_unlock');
  const staff = (await q("SELECT id, full_name FROM staff WHERE active AND role='staff' ORDER BY full_name")).rows;
  res.json({ ok: true, staff });
});
api.post('/office/enter', async (req, res) => {
  if (!(await officeOpen(req))) return bad(res, 'Enter the office passcode first.', 401);
  const { rows } = await q(`SELECT * FROM staff WHERE id=$1 AND active ${OPEN ? '' : NAMES ? (req.body.supervisor === true ? "AND role='developer'" : '') : "AND role='staff'"}`, [parseInt(req.body.staff_id, 10) || 0]);
  const s = rows[0]; if (!s) return bad(res, 'Pick your name from the list.');
  const office_at = req.session.office_at || Date.now();
  const as_staff = NAMES && req.body.supervisor !== true && s.role !== 'staff';
  if (as_staff) s.role = 'staff';
  req.session = { uid: s.id, at: Date.now(), via: 'office', office_at, ...(as_staff ? { as_staff: true } : {}) };
  await q('UPDATE staff SET last_login_at=now() WHERE id=$1', [s.id]);
  await audit({ query: q }, s.id, 'office_enter');
  res.json({ user: { ...pubStaff(s), via: 'office', open: OPEN } });
});
api.put('/office/passcode', auth, developer, async (req, res) => {
  if (process.env.OFFICE_PASSCODE) return bad(res, 'The passcode is set by OFFICE_PASSCODE in the hosting settings. Change it there.', 409);
  const p = String(req.body.passcode || '');
  if (p.length < 6) return bad(res, 'The office passcode needs at least 6 characters.');
  await q("INSERT INTO settings (key,value,updated_at) VALUES ('office_passcode',$1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at", [await bcrypt.hash(p, 10), new Date()]);
  await audit({ query: q }, req.user.id, 'passcode_change');
  res.json({ ok: true });
});
api.get('/me', auth, (req, res) => res.json({ user: { ...req.user, via: req.session.via || 'password', open: OPEN } }));

/* ---------- staff ---------- */
api.get('/staff', auth, async (req, res) => {
  const { rows } = await q('SELECT * FROM staff ORDER BY active DESC, full_name');
  res.json(req.user.role === 'developer' ? rows.map(pubStaff) : rows.map(s => ({ id: s.id, full_name: s.full_name, active: s.active })));
});
api.post('/staff', auth, developer, async (req, res) => {
  const b = req.body, s = { full_name: String(b.full_name || '').trim(), staff_no: String(b.staff_no || '').trim(), email: String(b.email || '').trim().toLowerCase(), unit: String(b.unit || '').trim(), role: b.role === 'developer' ? 'developer' : 'staff' };
  if (!s.full_name) return bad(res, 'Enter the name.');
  if (s.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s.email)) return bad(res, 'That email looks incomplete.');
  const pw = String(b.password || '');
  if (s.role === 'developer' && !NAMES && (!s.email || pw.length < 8)) return bad(res, 'A supervisor needs an email and a password of at least 8 characters.');
  if (pw && pw.length < 8) return bad(res, 'The password needs at least 8 characters.');
  try {
    const { rows } = await q('INSERT INTO staff (staff_no,full_name,email,unit,role,password_hash) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [s.staff_no || null, s.full_name, s.email || null, s.unit, s.role, pw ? await bcrypt.hash(pw, 10) : null]);
    await audit({ query: q }, req.user.id, 'staff_create', null, { staff: ['', s.full_name] });
    res.json(pubStaff(rows[0]));
  } catch (e) { if (e.code === '23505') return bad(res, 'Someone already uses that email or staff number.', 409); throw e; }
});
api.patch('/staff/:id', auth, developer, async (req, res) => {
  const id = parseInt(req.params.id, 10), b = req.body;
  const { rows } = await q('SELECT * FROM staff WHERE id=$1', [id]);
  const s = rows[0]; if (!s) return bad(res, 'Staff account not found.', 404);
  if (s.id === req.user.id && (b.active === false || (b.role && b.role !== 'developer'))) return bad(res, 'You cannot switch off or demote your own supervisor account.');
  const ch = {}, sets = [], vals = [];
  if (typeof b.active === 'boolean' && b.active !== s.active) { ch.active = [s.active, b.active]; vals.push(b.active); sets.push(`active=$${vals.length}`); }
  if (b.role === 'developer' && s.role !== 'developer' && !NAMES && (!s.email || !(s.password_hash || b.password))) return bad(res, 'Give this person an email and a password before making them a supervisor.');
  if (b.role && ['staff', 'developer'].includes(b.role) && b.role !== s.role) { ch.role = [s.role, b.role]; vals.push(b.role); sets.push(`role=$${vals.length}`); }
  if (b.password) { if (String(b.password).length < 8) return bad(res, 'The new password needs at least 8 characters.'); vals.push(await bcrypt.hash(String(b.password), 10)); vals.push(new Date()); sets.push(`password_hash=$${vals.length - 1}`, `sessions_reset_at=$${vals.length}`); ch.password = ['', 'reset']; }
  if (!sets.length) return res.json(pubStaff(s));
  vals.push(id);
  const r = await q(`UPDATE staff SET ${sets.join(',')} WHERE id=$${vals.length} RETURNING *`, vals);
  await audit({ query: q }, req.user.id, 'staff_update', null, ch, s.full_name);
  res.json(pubStaff(r.rows[0]));
});

/* ---------- complaints ---------- */
api.get('/complaints', auth, async (req, res) => {
  const f = req.query, w = [], v = [];
  const add = (sql, val) => { v.push(val); w.push(sql.replace('?', '$' + v.length)); };
  if (f.status === 'active') w.push(`c.status IN ('open','in_progress','escalated')`);
  else if (f.status === 'overdue') w.push(`c.status IN ('open','in_progress','escalated') AND (c.received_at AT TIME ZONE '${TZ}')::date < (now() AT TIME ZONE '${TZ}')::date - 1`);
  else if (f.status) add('c.status = ?', String(f.status));
  if (f.category) add('c.category = ?', String(f.category));
  if (f.operator) add('c.operator = ?', String(f.operator));
  if (f.assigned) add('c.assigned_to = ?', parseInt(f.assigned, 10) || 0);
  if (f.q) {
    v.push('%' + String(f.q).trim().toLowerCase().replace(/[\\%_]/g, m => '\\' + m) + '%');
    const p = '$' + v.length;
    w.push(`(lower(c.ref_no) LIKE ${p} OR lower(c.complainant_name) LIKE ${p} OR c.msisdn LIKE ${p} OR c.imei1 LIKE ${p} OR c.imei2 LIKE ${p} OR lower(c.sender_email) LIKE ${p} OR lower(c.device_model) LIKE ${p})`);
  }
  const { rows } = await q(`${SELECT} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY c.received_at DESC LIMIT 1000`, v);
  res.json(rows.map(out));
});
api.get('/complaints/:id', auth, async (req, res) => {
  const id = parseInt(req.params.id, 10) || 0;
  const { rows } = await q(`${SELECT} WHERE c.id=$1`, [id]);
  if (!rows[0]) return bad(res, 'That complaint was not found.', 404);
  const t = await q(`SELECT a.*, s.full_name AS staff_name FROM audit_log a LEFT JOIN staff s ON s.id=a.staff_id WHERE a.complaint_id=$1 ORDER BY a.at DESC, a.id DESC`, [id]);
  res.json({ complaint: out(rows[0]), timeline: t.rows });
});
api.post('/complaints', auth, async (req, res) => {
  const c = { channel: 'email', priority: 'normal', status: 'open', reply_sent: false, ...clean(req.body) };
  const e = validate(c, true); if (e.length) return bad(res, e.join(' '));
  const note = String(req.body.note || '').trim().slice(0, 2000);
  const row = await tx(async db => {
    const seq = (await db.query("SELECT nextval('complaint_ref_seq') AS n")).rows[0].n;
    c.ref_no = `PHZO-DC-${lagosDay(c.received_at).slice(0, 4)}-${String(seq).padStart(5, '0')}`;
    c.created_by = req.user.id;
    if (DONE.includes(c.status)) { c.resolved_at = new Date().toISOString(); c.resolved_by = req.user.id; }
    const keys = Object.keys(c).filter(k => FIELDS.includes(k) || ['ref_no', 'created_by', 'resolved_at', 'resolved_by'].includes(k));
    const r = await db.query(`INSERT INTO complaints (${keys.join(',')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING id`, keys.map(k => c[k]));
    await audit(db, req.user.id, 'create', r.rows[0].id, null, note);
    return (await db.query(`${SELECT} WHERE c.id=$1`, [r.rows[0].id])).rows[0];
  });
  res.json(out(row));
});
api.patch('/complaints/:id', auth, async (req, res) => {
  const id = parseInt(req.params.id, 10) || 0;
  const patch = clean(req.body);
  const note = String(req.body.note || '').trim().slice(0, 2000);
  const result = await tx(async db => {
    const { rows } = await db.query('SELECT * FROM complaints WHERE id=$1 FOR UPDATE', [id]);
    const old = rows[0]; if (!old) return { status: 404, error: 'That complaint was not found.' };
    const cur = {};
    for (const k of FIELDS) cur[k] = k === 'received_at' ? old[k].toISOString() : old[k];
    const next = { ...cur, ...patch };
    if (patch.received_at && minute(patch.received_at) === minute(cur.received_at)) next.received_at = cur.received_at;
    const e = validate(next, false); if (e.length) return { status: 400, error: e.join(' ') };
    const changes = {};
    for (const k of FIELDS) if (String(cur[k] ?? '') !== String(next[k] ?? '')) changes[k] = [cur[k] ?? '', next[k] ?? ''];
    if (!Object.keys(changes).length && !note) return { ok: true };
    const sets = [], vals = [];
    for (const k of Object.keys(changes)) { vals.push(next[k]); sets.push(`${k}=$${vals.length}`); }
    if (DONE.includes(next.status) && !DONE.includes(cur.status)) { vals.push(req.user.id); sets.push(`resolved_at=now(), resolved_by=$${vals.length}`); }
    if (!DONE.includes(next.status) && DONE.includes(cur.status)) sets.push('resolved_at=NULL, resolved_by=NULL');
    if (sets.length) { sets.push('updated_at=now()'); vals.push(id); await db.query(`UPDATE complaints SET ${sets.join(', ')} WHERE id=$${vals.length}`, vals); }
    await audit(db, req.user.id, Object.keys(changes).length ? 'update' : 'note', id, Object.keys(changes).length ? changes : null, note);
    return { ok: true };
  });
  if (result.error) return bad(res, result.error, result.status);
  const { rows } = await q(`${SELECT} WHERE c.id=$1`, [id]);
  res.json(out(rows[0]));
});

/* ---------- developer only ---------- */
api.get('/dashboard', auth, developer, async (req, res) => {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const to = day.test(req.query.to || '') ? req.query.to : lagosDay(Date.now());
  const from = day.test(req.query.from || '') ? req.query.from : lagosDay(Date.now() - 29 * 864e5);
  const { rows } = await q(`SELECT c.ref_no, c.received_at, c.resolved_at, c.category, c.operator, c.state, c.channel, c.status, c.assigned_to, s.full_name AS assigned_name
    FROM complaints c LEFT JOIN staff s ON s.id=c.assigned_to
    WHERE (c.received_at AT TIME ZONE '${TZ}')::date BETWEEN $1::date AND $2::date`, [from, to]);
  res.json(rows);
});
api.get('/audit', auth, developer, async (req, res) => {
  const { rows } = await q(`SELECT a.*, s.full_name AS staff_name, c.ref_no FROM audit_log a LEFT JOIN staff s ON s.id=a.staff_id LEFT JOIN complaints c ON c.id=a.complaint_id ORDER BY a.at DESC, a.id DESC LIMIT 300`);
  res.json(rows.map(r => ({ ...r, ref_no: r.ref_no || '' })));
});

api.use((req, res) => bad(res, 'Not found.', 404));
app.use('/api', api);

/* ---------- front end ---------- */
// The Word and PowerPoint libraries the report buttons load, served from the app itself.
const VENDOR = { 'docx.js': ['docx', 'build', 'index.umd.js'], 'pptxgen.js': ['pptxgenjs', 'dist', 'pptxgen.bundle.js'] };
app.get('/vendor/:file', (req, res, next) => {
  const v = VENDOR[req.params.file]; if (!v) return next();
  res.set('Cache-Control', 'public, max-age=86400');
  res.type('application/javascript').sendFile(path.join(__dirname, '..', 'node_modules', ...v));
});
const page = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8')
  .replace('<!--APP_CONFIG-->', `<script>window.APP_CONFIG=${JSON.stringify({ mode: 'server', access: OPEN ? 'open' : NAMES ? 'names' : 'passcode', inbox: process.env.INBOX_EMAIL || '' }).replace(/</g, '\\u003c')}</script>`);
app.get(/^(?!\/api).*/, (req, res) => res.type('html').send(page));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on the server. Try again.' });
});

module.exports = app;
