-- 003: content, reviews, wishlist, routines, loyalty, referrals, consent, notifications, samples, analytics.

CREATE TABLE coupon_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coupon_id uuid NOT NULL REFERENCES coupons(id),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  email_lower text NOT NULL,
  amount_paise int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  reversed_at timestamptz,
  UNIQUE (coupon_id, order_id)
);

-- ── Reviews / wishlist / routines ──────────────────────────
CREATE TABLE reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_item_id uuid NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,   -- proves a verified purchase
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  title text,
  body text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  moderated_by uuid REFERENCES users(id),
  moderated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, order_item_id)
);
CREATE TABLE review_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  reporter_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE wishlist_items (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_id)
);
CREATE TABLE saved_routines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  variant_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE replenishment_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  variant_id uuid NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
  interval_days int NOT NULL CHECK (interval_days BETWEEN 14 AND 365),
  next_due_at timestamptz NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, variant_id)
);

CREATE TABLE routines (                           -- curated routines (admin-managed)
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  description text,
  skin_types text[] NOT NULL DEFAULT '{}',
  complexity int NOT NULL DEFAULT 3 CHECK (complexity BETWEEN 1 AND 10),   -- number of steps
  is_active boolean NOT NULL DEFAULT true,
  position int NOT NULL DEFAULT 0
);
CREATE TABLE routine_steps (
  routine_id uuid NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  step_order int NOT NULL,
  label text NOT NULL,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  PRIMARY KEY (routine_id, step_order)
);

CREATE TABLE looks (                              -- Shop the Look: editorial media → real products
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  title text NOT NULL,
  description text,
  media_id uuid REFERENCES media(id) ON DELETE SET NULL,
  is_active boolean NOT NULL DEFAULT true,
  position int NOT NULL DEFAULT 0
);
CREATE TABLE look_items (
  look_id uuid NOT NULL REFERENCES looks(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  variant_id uuid REFERENCES variants(id) ON DELETE SET NULL,
  note text,
  position int NOT NULL DEFAULT 0,
  PRIMARY KEY (look_id, product_id)
);

-- ── Site content ───────────────────────────────────────────
CREATE TABLE home_sections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('hero','categories','routines','new_arrivals','bestsellers','shop_the_look','ingredients','brand_story','testimonials','banner')),
  title text,
  subtitle text,
  config jsonb NOT NULL DEFAULT '{}',
  position int NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true
);
CREATE TABLE nav_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label text NOT NULL,
  href text NOT NULL,
  position int NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true
);
CREATE TABLE pages (
  slug text PRIMARY KEY,
  title text NOT NULL,
  body text NOT NULL,                             -- plain text/markdown-ish; rendered as escaped text paragraphs
  is_published boolean NOT NULL DEFAULT true,
  is_placeholder boolean NOT NULL DEFAULT true,   -- true until the owner replaces the template text
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE testimonials (                       -- shown only when approved=true; none are invented
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quote text NOT NULL,
  author text NOT NULL,
  source text,
  approved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ingredient_guides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  summary text NOT NULL,
  is_published boolean NOT NULL DEFAULT false,
  is_dev_sample boolean NOT NULL DEFAULT false
);

-- ── Loyalty & referrals ────────────────────────────────────
CREATE TABLE loyalty_ledger (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('earn','redeem','reverse_earn','reverse_redeem','referral_reward','adjust','expire')),
  points int NOT NULL CHECK (points <> 0),
  order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
  idempotency_key text NOT NULL UNIQUE,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX loyalty_ledger_user_idx ON loyalty_ledger(user_id, id);
CREATE TRIGGER loyalty_ledger_immutable BEFORE UPDATE OR DELETE ON loyalty_ledger FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE referrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  referee_email_lower text NOT NULL,
  referee_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  code text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','qualified','rewarded','rejected')),
  qualifying_order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
  reject_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (referee_email_lower)                    -- a given customer can be referred only once
);

-- ── Consent, suppression, notifications ────────────────────
CREATE TABLE consent_records (                    -- append-only; latest row per (subject, channel, purpose) wins
  id bigserial PRIMARY KEY,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  subject text NOT NULL,                          -- lower-cased email (or phone for sms/whatsapp)
  channel text NOT NULL CHECK (channel IN ('email','sms','whatsapp')),
  purpose text NOT NULL CHECK (purpose IN ('marketing','abandoned_checkout','back_in_stock','replenishment','birthday')),
  status text NOT NULL CHECK (status IN ('granted','withdrawn')),
  source text,
  text_version text,
  ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX consent_lookup_idx ON consent_records(subject, channel, purpose, id DESC);
CREATE TRIGGER consent_records_immutable BEFORE UPDATE OR DELETE ON consent_records FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE suppression_list (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL CHECK (channel IN ('email','sms','whatsapp')),
  address_lower text NOT NULL,
  reason text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel, address_lower)
);

CREATE TABLE notification_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL CHECK (channel IN ('email','sms','whatsapp')),
  purpose text NOT NULL CHECK (purpose IN ('transactional','marketing','abandoned_checkout','back_in_stock','replenishment','birthday')),
  recipient text NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  template text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  -- 'queued' means ONLY queued. 'handed_to_provider' means the provider accepted it; delivery is never claimed.
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','blocked_no_consent','blocked_suppressed','blocked_frequency','held_no_provider','handed_to_provider','failed','cancelled')),
  provider_message_id text,
  dedupe_key text UNIQUE,
  scheduled_for timestamptz NOT NULL DEFAULT now(),
  attempts int NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE INDEX notification_jobs_due_idx ON notification_jobs(scheduled_for) WHERE status = 'queued';

CREATE TABLE back_in_stock_signups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id uuid NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
  email_lower text NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','notified','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  notified_at timestamptz
);
CREATE UNIQUE INDEX back_in_stock_active_uq ON back_in_stock_signups(variant_id, email_lower) WHERE status = 'active';

-- ── Samples ────────────────────────────────────────────────
CREATE TABLE sample_credits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  email_lower text NOT NULL,
  order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
  sample_product_id uuid NOT NULL REFERENCES products(id),
  full_size_product_id uuid NOT NULL REFERENCES products(id),
  credit_paise int NOT NULL CHECK (credit_paise > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','available','redeemed','expired','void')),
  expires_at timestamptz,
  redeemed_order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Analytics (first-party, no personal data) ──────────────
CREATE TABLE analytics_events (
  id bigserial PRIMARY KEY,
  name text NOT NULL,
  props jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX analytics_events_name_idx ON analytics_events(name, created_at DESC);
