-- 005: Admin code-only invitations, email verification OTPs, and high-performance indexes

CREATE TABLE IF NOT EXISTS admin_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text,                                   -- optional binding: if set, only this email can register
  code_hash text NOT NULL UNIQUE,              -- sha256 hash of the random registration invitation code
  role text NOT NULL DEFAULT 'owner' CHECK (role IN ('owner','catalog_manager','order_manager')),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,                     -- single-use enforcement
  consumed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  revoked_at timestamptz,                      -- revocation support
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_invitations_active_idx 
  ON admin_invitations (code_hash) 
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS email_otps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  otp_hash text NOT NULL,                      -- sha256 hash of the 6-digit OTP
  purpose text NOT NULL CHECK (purpose IN ('admin_registration', 'password_reset', 'customer_verification')),
  attempts_left int NOT NULL DEFAULT 5,
  expires_at timestamptz NOT NULL,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS email_otps_active_idx 
  ON email_otps (lower(email), purpose) 
  WHERE verified_at IS NULL;

-- Payment submissions UTR index for fast fraud / duplicate detection
CREATE INDEX IF NOT EXISTS payment_submissions_utr_idx 
  ON payment_submissions (upper(customer_utr)) 
  WHERE customer_utr IS NOT NULL;

-- Catalog and order query performance indexes
CREATE INDEX IF NOT EXISTS products_category_status_idx 
  ON products (category_id, status);

CREATE INDEX IF NOT EXISTS orders_payment_status_created_idx 
  ON orders (payment_status, status, created_at DESC);

CREATE INDEX IF NOT EXISTS order_items_product_id_idx 
  ON order_items (product_id);
