-- 001: identity, settings, audit, media, catalog, inventory.
-- Money is ALWAYS integer paise. Timestamps are timestamptz (UTC).

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  password_hash text,                          -- null for shadow rows; scrypt format, see lib/crypto.ts
  name text,
  phone text,
  role text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','owner','catalog_manager','order_manager')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled','deleted')),
  mfa_enabled boolean NOT NULL DEFAULT false,
  mfa_secret_enc text,                         -- AES-256-GCM encrypted TOTP secret
  mfa_recovery_hashes text[] NOT NULL DEFAULT '{}',
  mfa_last_step bigint,                        -- last accepted TOTP time-step (replay protection)
  failed_logins int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  referral_code text UNIQUE,
  birth_month smallint CHECK (birth_month BETWEEN 1 AND 12),   -- month only, never a full DOB
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX users_email_lower_uq ON users (lower(email)) WHERE status <> 'deleted';

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,             -- sha256 of the opaque cookie token
  kind text NOT NULL CHECK (kind IN ('customer','admin')),
  mfa_verified boolean NOT NULL DEFAULT false,
  reauth_at timestamptz,                       -- last password(+TOTP) re-entry, for sensitive actions
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  ip text,
  user_agent text
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

CREATE TABLE addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  full_name text NOT NULL,
  phone text NOT NULL,
  line1 text NOT NULL,
  line2 text,
  landmark text,
  city text NOT NULL,
  state text NOT NULL,
  pincode text NOT NULL CHECK (pincode ~ '^[1-9][0-9]{5}$'),
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_logs (
  id bigserial PRIMARY KEY,
  actor_id uuid,
  actor_email text,
  actor_role text,
  action text NOT NULL,
  target_type text,
  target_id text,
  detail jsonb NOT NULL DEFAULT '{}',
  ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_created_idx ON audit_logs(created_at DESC);
CREATE INDEX audit_logs_action_idx ON audit_logs(action);

CREATE TABLE rate_limits (
  key text NOT NULL,
  window_start timestamptz NOT NULL,
  count int NOT NULL DEFAULT 0,
  PRIMARY KEY (key, window_start)
);

-- Append-only guard used on ledger-style tables.
CREATE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed (append-only table)', TG_OP, TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END; $$ LANGUAGE plpgsql;

CREATE TRIGGER audit_logs_immutable BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ── Media ───────────────────────────────────────────────────
CREATE TABLE media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('image','video')),
  storage_key text NOT NULL UNIQUE,
  mime text NOT NULL,
  bytes int NOT NULL,
  width int,
  height int,
  alt_text text NOT NULL DEFAULT '',
  focal_x real NOT NULL DEFAULT 0.5 CHECK (focal_x BETWEEN 0 AND 1),
  focal_y real NOT NULL DEFAULT 0.5 CHECK (focal_y BETWEEN 0 AND 1),
  original_name text,
  source text,                                 -- where the asset came from (record for licensing)
  license text,                                -- licence / usage rights note
  is_placeholder boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

-- ── Catalog ─────────────────────────────────────────────────
CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  parent_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  description text,
  sort_order int NOT NULL DEFAULT 0,
  image_media_id uuid REFERENCES media(id) ON DELETE SET NULL,
  seo_title text,
  seo_description text,
  is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  brand text,
  short_description text,
  description text,
  category_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  product_type text,                           -- e.g. lipstick, serum, moisturiser
  skin_types text[] NOT NULL DEFAULT '{}',     -- dry, oily, combination, normal, sensitive
  finishes text[] NOT NULL DEFAULT '{}',       -- matte, dewy, satin, natural
  tags text[] NOT NULL DEFAULT '{}',
  ingredients_text text,                       -- full INCI list as supplied by manufacturer
  ingredients_list text[] NOT NULL DEFAULT '{}',
  usage_instructions text,                     -- manufacturer-supplied
  warnings text,                               -- manufacturer-supplied
  manufacturer_name text,
  manufacturer_address text,
  importer_name text,
  importer_address text,
  country_of_origin text,
  net_quantity_text text,
  shelf_life_text text,                        -- ONLY if supplied; never invented
  hsn_code text,
  gst_rate_bps int CHECK (gst_rate_bps BETWEEN 0 AND 10000),  -- null => store default
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','archived')),
  manual_unavailable boolean NOT NULL DEFAULT false,
  is_sample boolean NOT NULL DEFAULT false,
  sample_for_product_id uuid REFERENCES products(id) ON DELETE SET NULL,
  video_media_id uuid REFERENCES media(id) ON DELETE SET NULL,
  seo_title text,
  seo_description text,
  search_text text NOT NULL DEFAULT '',
  is_dev_sample boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE INDEX products_status_idx ON products(status);
CREATE INDEX products_category_idx ON products(category_id);

CREATE TABLE variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  sku text NOT NULL UNIQUE,
  name text NOT NULL,
  size_text text,
  shade_name text,
  shade_family text,                           -- fair, light, medium, tan, deep, rich
  undertone text,                              -- cool, warm, neutral, olive
  shade_hex text CHECK (shade_hex IS NULL OR shade_hex ~ '^#[0-9a-fA-F]{6}$'),
  finish text,
  price_paise int NOT NULL CHECK (price_paise >= 0),
  compare_at_paise int CHECK (compare_at_paise IS NULL OR compare_at_paise >= 0),
  weight_grams int,
  barcode text,
  batch_no text,
  expiry_date date,                            -- ONLY if supplied by manufacturer/owner
  low_stock_threshold int NOT NULL DEFAULT 5 CHECK (low_stock_threshold >= 0),
  on_hand int NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  reserved int NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  is_active boolean NOT NULL DEFAULT true,
  manual_unavailable boolean NOT NULL DEFAULT false,
  position int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- The database itself refuses to reserve more than exists: last line of defence against overselling.
  CONSTRAINT variants_reserved_le_on_hand CHECK (reserved <= on_hand)
);
CREATE INDEX variants_product_idx ON variants(product_id);

CREATE TABLE product_media (
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  media_id uuid NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  variant_id uuid REFERENCES variants(id) ON DELETE CASCADE,   -- null => shown for every variant
  position int NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, media_id)
);

-- ── Inventory ───────────────────────────────────────────────
CREATE TABLE inventory_movements (
  id bigserial PRIMARY KEY,
  variant_id uuid NOT NULL REFERENCES variants(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('receipt','adjustment','reserve','release','commit','cancel_restock','return_restock','sample_issue')),
  delta_on_hand int NOT NULL DEFAULT 0,
  delta_reserved int NOT NULL DEFAULT 0,
  on_hand_after int NOT NULL,
  reserved_after int NOT NULL,
  reason text,
  ref_type text,
  ref_id text,
  idempotency_key text UNIQUE,
  actor_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX inventory_movements_variant_idx ON inventory_movements(variant_id, id DESC);
CREATE TRIGGER inventory_movements_immutable BEFORE UPDATE OR DELETE ON inventory_movements FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
