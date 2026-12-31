# PHZO device checker complaints

A staff app for the NCC Port Harcourt Zonal Office to log and resolve complaints from subscribers about the device checker notices (the SMS asking them to register or verify their phone model before it is blacklisted). Most complaints arrive by email to an NCC address; staff log each one, work it, and resolve it the same or next day.

## What it does

- **Office entry.** Staff open the app, type the one shared PHZO office passcode, then pick their name from the list, so every entry still carries their name. There are no staff passwords. "Switch person" lets the next colleague pick their name on the same computer; "Lock" asks for the passcode again. The developer sets and changes the passcode under **Staff accounts**, and changing it signs every staff member out. Wrong passcodes are recorded, and eight wrong tries in 15 minutes from one address are blocked for 15 minutes.
- **Developer sign-in.** Developers sign in with their own email and password (stored as bcrypt hashes) through the "Developer sign-in" button. The office passcode never opens a developer account.
- **Today.** The daily worklist: overdue complaints (still open and received before yesterday), complaints assigned to you, unassigned ones and today's intake, with a button that copies a short day summary.
- **All complaints.** Search by reference, name, phone number, IMEI, email or device model, and filter by status, type, network and staff member.
- **Log a complaint.** Received date and time, channel, the NCC code that sent the message, complainant details, network, state, device make and model, IMEI 1 and 2 (with a check-digit test), the date the SMS notice came, complaint type, priority, assignment and a first note. Each complaint gets a reference like `PHZO-DC-2026-00042`.
- **Work and resolve.** Open any complaint to change status, reassign, record how it was resolved, tick that the reply went out and add working notes. Every change is kept in the complaint's history with who made it, when, and the old and new values.
- **Supervisor only: Dashboard, Staff accounts, Audit log.** Only supervisor accounts (role `developer` in the database) see these tabs, and the server refuses these API calls for anyone else. The dashboard shows complaints per day (per week for longer periods), busiest day, resolution rate, share resolved by the next day, median time to resolve, and breakdowns by type, network, state, weekday, channel and staff.
- **Reports.** On the dashboard, **Download Word report** and **Download PowerPoint slides** build a report for the period shown: key figures, complaints per day or week, the six breakdowns and, in Word, every complaint in the period (in the PowerPoint, the oldest that are still open). The Word report is set in Garamond 12 throughout. The files are made in the browser with the `docx` and `pptxgenjs` libraries, which the app serves at `/vendor/`.

## Open mode

Set `ACCESS_MODE=open` to run with no sign-in at all: people only pick their name, and every screen, including the dashboard, staff accounts and audit log, is open to anyone with the link. Leave it out (or set `passcode`) for the office passcode and developer sign-in.

## Database

PostgreSQL. `schema.sql` creates everything and is safe to run again; the app runs it on every start.

| Table | Holds |
|---|---|
| `staff` | People: staff number, name, unit, role (`staff` or `developer`), on or off, last entry. Email and password hash are only needed for developers |
| `settings` | The office passcode, stored as a bcrypt hash, with the time it last changed |
| `complaints` | One row per complaint: reference, received time, channel, NCC code that sent the message, complainant name, email and phone (MSISDN), state, network, device make and model, IMEI 1 and 2, notice date, type, description, priority, status, assigned staff, resolution code and notes, reply sent, resolved time and by whom, created by, timestamps |
| `audit_log` | Every sign-in, failed sign-in, sign-out, complaint change (as old and new values) and staff account change. Rows are only added, never edited |
| `complaint_categories`, `resolution_codes`, `operators` | The drop-down lists, filled from `src/lookups.js` |

Statuses: open, in progress, escalated, resolved, closed. A complaint counts as overdue when it is still open, in progress or escalated and was received before yesterday (Lagos time).

## Run it on your computer

1. Install Node 18 or newer and PostgreSQL, and create an empty database.
2. Copy `.env.example` to `.env` and fill it in (or set the same variables in your shell).
3. `npm install`, then `npm start`, and open http://localhost:3000.

With name sign-in (the default), the first start makes the person named in `ADMIN_NAME` the supervisor. Staff pick their name on the **Staff** tab; the supervisor picks theirs on the **Supervisor** tab, with no password, and gets the dashboard, staff accounts and audit log. In the other modes the first start creates the supervisor account from `ADMIN_EMAIL` and `ADMIN_PASSWORD`, who signs in on the **Supervisor** tab with them.

## Settings

| Variable | Needed | What it is |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string (`POSTGRES_URL` also works) |
| `SESSION_SECRET` | no | Long random string used to sign the sign-in cookie. If it is not set, the app makes a random one once and keeps it in the database |
| `ADMIN_NAME` | first start | With name sign-in, the staff member made supervisor |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | first start | The supervisor account in passcode or open mode (password at least 8 characters). Without `ADMIN_PASSWORD` the developer signs in with `OFFICE_PASSCODE`, kept in step at each start |
| `ADMIN_NAME` | no | Name shown for the developer account |
| `SEED_SAMPLE_DATA`, `DEMO_PASSWORD` | no | Set `SEED_SAMPLE_DATA=true` and a `DEMO_PASSWORD` once to load made-up staff and complaints for a demo (the demo password also becomes the office passcode). Leave it off for real use |
| `ACCESS_MODE` | no | Leave it out (or `names`) for staff picking their name with no passcode and the developer signing in; `passcode` adds the shared office passcode; `open` turns off all sign-in |
| `OFFICE_PASSCODE` | no | The shared staff passcode, at least 6 characters. When set it wins at every start, and the Staff accounts page shows it is set here |
| `NODE_ENV` | yes | `production` on a server (makes the cookie secure) |

## Deploy on Render

The live app runs as a free Render web service connected to a free Neon PostgreSQL database (Render allows only one free database per workspace). In the service's **Environment** settings, add `DATABASE_URL` (the Neon connection string), `SESSION_SECRET` (use Render's Generate button), `ADMIN_EMAIL`, `ADMIN_PASSWORD` and, if you like, `INBOX_EMAIL`. Saving redeploys the app; the first start creates the tables and the developer account. Until `DATABASE_URL` and `SESSION_SECRET` are set, the API answers with a message saying which setting is missing.

`render.yaml` is a Blueprint for a fresh Render workspace that still has its free database slot: **New > Blueprint** creates the service and a Render database together.

## Deploy on Vercel

Import the repository on vercel.com (or let Claude create the project), then open the project's **Storage** tab and create a Neon Postgres database connected to it; that sets `DATABASE_URL` (or `POSTGRES_URL`, which the app also reads). Add `ADMIN_EMAIL` and `ADMIN_PASSWORD` under **Settings > Environment Variables** and redeploy. `vercel.json` sends every request to the Express app in `api/index.js`.

## Files

- `web/index.html`: the whole front end. With no server it runs as a self-contained prototype with sample data; when served by the app it talks to `/api`.
- `src/app.js`: the API and sign-in rules. `src/init.js`: start-up, developer account and optional sample data. `src/db.js`: database pool. `src/lookups.js`: drop-down lists.
- `server.js`: starts the app for Render or your computer. `api/index.js` and `vercel.json`: Vercel.

## Before real use

- Personal data: complaints hold subscribers' names, phone numbers, emails and IMEIs. Keep the database in a region and service your data protection rules allow, restrict who gets accounts, and agree how long records are kept.
- Use HTTPS only (Render and Vercel do this for you).
- Emails are logged by hand for now. Reading the NCC mailbox automatically would need access granted by NCC IT.
