-- Admins log in with a mobile number and password, like shop staff.
-- The authenticator app (6-digit code) becomes optional: turned on from the Account page.
ALTER TABLE platform_admins
  ADD COLUMN mobile text UNIQUE CHECK (mobile IS NULL OR mobile ~ '^[6-9][0-9]{9}$'),
  ALTER COLUMN email DROP NOT NULL,
  ALTER COLUMN totp_secret DROP NOT NULL;
ALTER TABLE platform_admins ADD CONSTRAINT platform_admins_has_login CHECK (mobile IS NOT NULL OR email IS NOT NULL);
