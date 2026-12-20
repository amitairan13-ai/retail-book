-- Platform admin console (the SaaS owner, not shop staff).
-- Admins live in their own tables with their own sessions: a shop login can never become an admin.

-- Shop plan and status.
ALTER TABLE orgs
  ADD COLUMN plan text NOT NULL DEFAULT 'starter' CHECK (plan IN ('starter', 'growth', 'chain')),
  ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  ADD COLUMN suspended_reason text NOT NULL DEFAULT '',
  ADD COLUMN suspended_at timestamptz;
CREATE INDEX orgs_created_idx ON orgs(created_at DESC);

ALTER TABLE users
  ADD COLUMN last_login_at timestamptz,
  ADD COLUMN must_change_password boolean NOT NULL DEFAULT false;

CREATE TABLE platform_admins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  password_hash text NOT NULL,
  totp_secret text NOT NULL,
  -- Last 30-second step a code was accepted for, so a code can't be used twice.
  totp_last_step bigint NOT NULL DEFAULT 0,
  failed_logins integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  active boolean NOT NULL DEFAULT true,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE admin_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  admin_id uuid NOT NULL REFERENCES platform_admins(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  ip text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX admin_sessions_admin_idx ON admin_sessions(admin_id);

-- Every admin action, kept forever.
CREATE TABLE admin_audit_log (
  id bigserial PRIMARY KEY,
  admin_id uuid REFERENCES platform_admins(id),
  action text NOT NULL,
  org_id uuid REFERENCES orgs(id),
  details jsonb NOT NULL DEFAULT '{}',
  ip text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX admin_audit_created_idx ON admin_audit_log(created_at DESC);
CREATE INDEX admin_audit_org_idx ON admin_audit_log(org_id, created_at DESC);

-- Server errors (HTTP 500s), for the system health page. Old rows are pruned automatically.
CREATE TABLE error_events (
  id bigserial PRIMARY KEY,
  request_id text NOT NULL DEFAULT '',
  method text NOT NULL DEFAULT '',
  route text NOT NULL DEFAULT '',
  message text NOT NULL DEFAULT '',
  org_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX error_events_created_idx ON error_events(created_at DESC);
