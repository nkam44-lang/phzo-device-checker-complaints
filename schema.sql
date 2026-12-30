-- PHZO device checker complaint database (PostgreSQL 14+)
-- Safe to run more than once: every statement is idempotent.

-- PHZO staff. Staff get in with the shared office passcode and pick their name;
-- developers sign in with email and password. role 'developer' is the only role
-- that sees the dashboard, staff accounts and the audit log.
CREATE TABLE IF NOT EXISTS staff (
  id             SERIAL PRIMARY KEY,
  staff_no       TEXT UNIQUE,
  full_name      TEXT NOT NULL,
  email          TEXT UNIQUE,                       -- needed for developer sign-in only
  unit           TEXT,
  role           TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('staff','developer')),
  password_hash  TEXT,                              -- developers only; staff use the office passcode
  active         BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at  TIMESTAMPTZ,
  sessions_reset_at TIMESTAMPTZ      -- sign-ins made before this time are no longer accepted
);

ALTER TABLE staff ADD COLUMN IF NOT EXISTS sessions_reset_at TIMESTAMPTZ;
ALTER TABLE staff ALTER COLUMN email DROP NOT NULL;
ALTER TABLE staff ALTER COLUMN staff_no DROP NOT NULL;
ALTER TABLE staff ALTER COLUMN password_hash DROP NOT NULL;

-- App settings. 'office_passcode' holds the bcrypt hash of the shared office passcode.
CREATE TABLE IF NOT EXISTS settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Lookup tables keep the drop-down lists consistent and reportable.
CREATE TABLE IF NOT EXISTS complaint_categories (
  code  TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  sort  INT  NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS resolution_codes (
  code  TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  sort  INT  NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS operators (
  code  TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  sort  INT  NOT NULL DEFAULT 0
);

CREATE SEQUENCE IF NOT EXISTS complaint_ref_seq;

-- One row per complaint received (mostly by email to the NCC address).
CREATE TABLE IF NOT EXISTS complaints (
  id                SERIAL PRIMARY KEY,
  ref_no            TEXT NOT NULL UNIQUE,                 -- e.g. PHZO-DC-2026-00042
  received_at       TIMESTAMPTZ NOT NULL,
  channel           TEXT NOT NULL DEFAULT 'email'
                    CHECK (channel IN ('email','sms','walk_in','phone','letter','social')),
  inbox_email       TEXT,                                 -- NCC short code the text was received on (column name kept)
  sender_email      TEXT,                                 -- complainant's address
  complainant_name  TEXT NOT NULL,
  msisdn            TEXT NOT NULL,                        -- line that got the notice, 11 digits
  alt_phone         TEXT,
  state             TEXT,
  operator          TEXT REFERENCES operators(code),
  device_make       TEXT,
  device_model      TEXT,
  imei1             TEXT CHECK (imei1 IS NULL OR imei1 ~ '^[0-9]{15}$'),
  imei2             TEXT CHECK (imei2 IS NULL OR imei2 ~ '^[0-9]{15}$'),
  notice_date       DATE,                                 -- day the SMS notice arrived
  category          TEXT NOT NULL REFERENCES complaint_categories(code),
  description       TEXT NOT NULL,
  priority          TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high')),
  status            TEXT NOT NULL DEFAULT 'open'
                    CHECK (status IN ('open','in_progress','escalated','resolved','closed')),
  assigned_to       INT REFERENCES staff(id),
  resolution_code   TEXT REFERENCES resolution_codes(code),
  resolution_notes  TEXT,
  reply_sent        BOOLEAN NOT NULL DEFAULT FALSE,       -- reply emailed to complainant
  resolved_at       TIMESTAMPTZ,
  resolved_by       INT REFERENCES staff(id),
  created_by        INT NOT NULL REFERENCES staff(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Text messages to an NCC short code (added Dec 2026).
ALTER TABLE complaints DROP CONSTRAINT IF EXISTS complaints_channel_check;
ALTER TABLE complaints ADD CONSTRAINT complaints_channel_check CHECK (channel IN ('email','sms','walk_in','phone','letter','social'));

CREATE INDEX IF NOT EXISTS complaints_received_idx ON complaints (received_at);
CREATE INDEX IF NOT EXISTS complaints_status_idx   ON complaints (status);
CREATE INDEX IF NOT EXISTS complaints_msisdn_idx   ON complaints (msisdn);
CREATE INDEX IF NOT EXISTS complaints_imei1_idx    ON complaints (imei1);

-- Who did what and when: sign-ins, every complaint change (old and new value)
-- and staff account changes. Rows are only ever inserted.
CREATE TABLE IF NOT EXISTS audit_log (
  id            BIGSERIAL PRIMARY KEY,
  at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  staff_id      INT REFERENCES staff(id),
  action        TEXT NOT NULL,      -- office_unlock, office_failed, office_enter, sign_in, sign_in_failed, sign_out, create, update, note, staff_create, staff_update, passcode_change
  complaint_id  INT REFERENCES complaints(id),
  changes       JSONB,              -- {"status": ["open","resolved"], ...}
  note          TEXT
);
CREATE INDEX IF NOT EXISTS audit_complaint_idx ON audit_log (complaint_id);
CREATE INDEX IF NOT EXISTS audit_at_idx        ON audit_log (at);
