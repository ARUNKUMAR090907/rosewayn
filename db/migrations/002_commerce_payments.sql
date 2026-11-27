-- 002: carts, promotions, orders, payments (direct UPI + manual verification), fulfilment, returns, refunds.

CREATE TABLE carts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  token_hash text UNIQUE,                       -- guest cart cookie (hashed); cart contents live server-side only
  coupon_code text,
  email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX carts_user_idx ON carts(user_id);

-- ── Promotions ──────────────────────────────────────────────
CREATE TABLE coupons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  description text,
  kind text NOT NULL CHECK (kind IN ('percent','fixed','free_shipping')),
  value int NOT NULL DEFAULT 0 CHECK (value >= 0),   -- percent: basis points (1000 = 10%); fixed: paise
  min_subtotal_paise int NOT NULL DEFAULT 0,
  max_discount_paise int,
  starts_at timestamptz,
  ends_at timestamptz,
  usage_limit int,
  per_customer_limit int,
  used_count int NOT NULL DEFAULT 0,
  eligible_product_ids uuid[] NOT NULL DEFAULT '{}',   -- empty => all products
  eligible_category_ids uuid[] NOT NULL DEFAULT '{}',
  excluded_product_ids uuid[] NOT NULL DEFAULT '{}',
  first_order_only boolean NOT NULL DEFAULT false,
  requires_birthday_month boolean NOT NULL DEFAULT false,
  stackable_with_promotions boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX coupons_code_uq ON coupons (upper(code));

CREATE TABLE promotions (                         -- automatic scheduled discounts
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('percent_off','fixed_off')),
  value int NOT NULL CHECK (value >= 0),
  eligible_product_ids uuid[] NOT NULL DEFAULT '{}',
  eligible_category_ids uuid[] NOT NULL DEFAULT '{}',
  starts_at timestamptz,
  ends_at timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE bundles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  description text,
  kind text NOT NULL CHECK (kind IN ('fixed_set','build_kit')),
  discount_kind text NOT NULL CHECK (discount_kind IN ('percent','fixed')),
  discount_value int NOT NULL CHECK (discount_value >= 0),   -- percent: bps; fixed: paise per complete set / per kit
  min_items int NOT NULL DEFAULT 2 CHECK (min_items >= 1),
  max_items int,
  starts_at timestamptz,
  ends_at timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE bundle_products (
  bundle_id uuid NOT NULL REFERENCES bundles(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  variant_id uuid REFERENCES variants(id) ON DELETE CASCADE,   -- fixed_set: exact variant required
  qty int NOT NULL DEFAULT 1 CHECK (qty >= 1),
  PRIMARY KEY (bundle_id, product_id)
);

CREATE TABLE cart_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cart_id uuid NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  variant_id uuid NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
  qty int NOT NULL CHECK (qty BETWEEN 1 AND 20),
  bundle_id uuid REFERENCES bundles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX cart_items_plain_uq ON cart_items(cart_id, variant_id) WHERE bundle_id IS NULL;
CREATE UNIQUE INDEX cart_items_bundle_uq ON cart_items(cart_id, variant_id, bundle_id) WHERE bundle_id IS NOT NULL;

CREATE TABLE shipping_zones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  pincode_prefixes text[] NOT NULL DEFAULT '{}',   -- e.g. {'6','60','600'}; longest prefix wins
  flat_rate_paise int NOT NULL DEFAULT 0 CHECK (flat_rate_paise >= 0),
  free_threshold_paise int CHECK (free_threshold_paise IS NULL OR free_threshold_paise >= 0),
  est_days_min int NOT NULL DEFAULT 3,
  est_days_max int NOT NULL DEFAULT 7,
  is_default boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX shipping_zones_one_default ON shipping_zones(is_default) WHERE is_default;

-- ── Orders ──────────────────────────────────────────────────
CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number text NOT NULL UNIQUE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  email text NOT NULL,
  phone text NOT NULL,
  customer_name text NOT NULL,
  access_token_hash text NOT NULL,              -- guest/secure tracking token (hashed)
  checkout_key text UNIQUE,                     -- client idempotency key for order creation
  shipping_address jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending_payment' CHECK (status IN ('pending_payment','confirmed','completed','cancelled','expired')),
  payment_status text NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','awaiting_verification','paid','failed','disputed','needs_reconciliation','partially_refunded','refunded')),
  fulfillment_status text NOT NULL DEFAULT 'unfulfilled' CHECK (fulfillment_status IN ('unfulfilled','processing','packed','shipped','delivered','returned','cancelled')),
  refund_status text NOT NULL DEFAULT 'none' CHECK (refund_status IN ('none','pending','partial','full')),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  subtotal_paise int NOT NULL CHECK (subtotal_paise >= 0),
  promo_discount_paise int NOT NULL DEFAULT 0,
  bundle_discount_paise int NOT NULL DEFAULT 0,
  coupon_discount_paise int NOT NULL DEFAULT 0,
  loyalty_discount_paise int NOT NULL DEFAULT 0,
  sample_credit_paise int NOT NULL DEFAULT 0,
  discount_paise int NOT NULL DEFAULT 0,
  shipping_paise int NOT NULL DEFAULT 0 CHECK (shipping_paise >= 0),
  tax_paise int NOT NULL DEFAULT 0,
  tax_inclusive boolean NOT NULL DEFAULT true,
  total_paise int NOT NULL CHECK (total_paise >= 0),
  coupon_id uuid REFERENCES coupons(id),
  coupon_code text,
  loyalty_points_redeemed int NOT NULL DEFAULT 0,
  sample_credit_id uuid,
  referral_code_used text,
  pricing_snapshot jsonb NOT NULL DEFAULT '{}',
  expires_at timestamptz,
  confirmed_at timestamptz,
  delivered_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orders_discount_sum CHECK (discount_paise = promo_discount_paise + bundle_discount_paise + coupon_discount_paise + loyalty_discount_paise + sample_credit_paise),
  CONSTRAINT orders_total_arith CHECK (total_paise = subtotal_paise - discount_paise + shipping_paise + CASE WHEN tax_inclusive THEN 0 ELSE tax_paise END)
);
CREATE INDEX orders_user_idx ON orders(user_id);
CREATE INDEX orders_email_idx ON orders(lower(email));
CREATE INDEX orders_status_idx ON orders(status, payment_status);
CREATE INDEX orders_created_idx ON orders(created_at DESC);

CREATE TABLE order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  variant_id uuid NOT NULL REFERENCES variants(id) ON DELETE RESTRICT,   -- RESTRICT: ordered variants can only be archived, never hard-deleted
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  bundle_id uuid REFERENCES bundles(id) ON DELETE SET NULL,
  -- immutable snapshots ↓
  product_name text NOT NULL,
  variant_name text NOT NULL,
  sku text NOT NULL,
  shade_name text,
  image_url text,
  hsn_code text,
  unit_price_paise int NOT NULL CHECK (unit_price_paise >= 0),
  qty int NOT NULL CHECK (qty > 0),
  line_subtotal_paise int NOT NULL,
  discount_paise int NOT NULL DEFAULT 0,
  tax_rate_bps int NOT NULL DEFAULT 0,
  tax_paise int NOT NULL DEFAULT 0,
  line_total_paise int NOT NULL,
  discount_detail jsonb NOT NULL DEFAULT '{}',
  is_sample boolean NOT NULL DEFAULT false,
  -- mutable counters ↓
  returned_qty int NOT NULL DEFAULT 0,
  restocked_qty int NOT NULL DEFAULT 0,
  CONSTRAINT order_items_line_subtotal CHECK (line_subtotal_paise = unit_price_paise * qty)
);
CREATE INDEX order_items_order_idx ON order_items(order_id);

-- Snapshot columns are immutable; only returned_qty / restocked_qty may change.
CREATE FUNCTION order_items_guard() RETURNS trigger AS $$
BEGIN
  IF (to_jsonb(NEW) - 'returned_qty' - 'restocked_qty') IS DISTINCT FROM (to_jsonb(OLD) - 'returned_qty' - 'restocked_qty') THEN
    RAISE EXCEPTION 'order_items snapshot columns are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE TRIGGER order_items_snapshot_guard BEFORE UPDATE ON order_items FOR EACH ROW EXECUTE FUNCTION order_items_guard();

CREATE TABLE order_events (
  id bigserial PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  kind text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}',
  actor_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_events_order_idx ON order_events(order_id, id);
CREATE TRIGGER order_events_immutable BEFORE UPDATE OR DELETE ON order_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE order_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  author_id uuid REFERENCES users(id),
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  variant_id uuid NOT NULL REFERENCES variants(id) ON DELETE RESTRICT,
  qty int NOT NULL CHECK (qty > 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','committed','released','expired')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);
CREATE INDEX reservations_active_idx ON reservations(expires_at) WHERE status = 'active';
CREATE INDEX reservations_order_idx ON reservations(order_id);

-- ── Payments: direct UPI with manual bank verification ─────
CREATE TABLE payment_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'manual_upi',
  status text NOT NULL DEFAULT 'awaiting_customer' CHECK (status IN
    ('awaiting_customer','submitted','verified','rejected','failed','expired','disputed','duplicate','late_pending_review','superseded')),
  amount_paise int NOT NULL CHECK (amount_paise > 0),
  reference text NOT NULL UNIQUE,               -- short unique reference shown to the customer (goes in UPI note / tr)
  payee_vpa text NOT NULL,                      -- snapshot of the receiving UPI ID at creation time
  payee_name text NOT NULL,
  upi_uri text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  verified_at timestamptz
);
CREATE INDEX payment_attempts_order_idx ON payment_attempts(order_id);
CREATE INDEX payment_attempts_status_idx ON payment_attempts(status);
-- At most one open attempt per order.
CREATE UNIQUE INDEX payment_attempts_one_open ON payment_attempts(order_id) WHERE status IN ('awaiting_customer','submitted','late_pending_review');

CREATE TABLE payment_evidence (                 -- private files; never public
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  storage_key text NOT NULL UNIQUE,
  mime text NOT NULL,
  bytes int NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE payment_submissions (              -- what the CUSTOMER claims. A claim is not proof.
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL REFERENCES payment_attempts(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  customer_utr text,
  evidence_id uuid REFERENCES payment_evidence(id),
  note text,
  submitted_ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER payment_submissions_immutable BEFORE UPDATE OR DELETE ON payment_submissions FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE payment_verifications (            -- what STAFF checked against the real bank statement
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL REFERENCES payment_attempts(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  verifier_id uuid NOT NULL REFERENCES users(id),
  decision text NOT NULL CHECK (decision IN ('approved','rejected','disputed','duplicate','late_reinstated','late_refund_due','late_dismissed')),
  bank_txn_ref text,
  bank_txn_amount_paise int,
  bank_txn_at timestamptz,
  beneficiary_match boolean,
  amount_match boolean,
  reference_match boolean,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER payment_verifications_immutable BEFORE UPDATE OR DELETE ON payment_verifications FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- One real bank transaction can pay exactly one order. Enforced by the database, not just app code.
CREATE TABLE verified_bank_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bank_txn_ref text NOT NULL,                   -- normalised (upper-case, trimmed)
  order_id uuid NOT NULL REFERENCES orders(id),
  attempt_id uuid NOT NULL REFERENCES payment_attempts(id),
  amount_paise int NOT NULL,
  txn_at timestamptz,
  verified_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT verified_bank_txn_ref_uq UNIQUE (bank_txn_ref)
);

CREATE TABLE reconciliation_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  attempt_id uuid REFERENCES payment_attempts(id) ON DELETE SET NULL,
  reason text NOT NULL CHECK (reason IN ('late_payment','payment_after_release','amount_mismatch','duplicate_reference','unmatched')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  resolution text,
  notes text,
  resolved_by uuid REFERENCES users(id),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reconciliation_open_idx ON reconciliation_items(status, created_at);

CREATE TABLE payment_destination_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  changed_by uuid NOT NULL REFERENCES users(id),
  old_vpa text,
  new_vpa text,
  old_name text,
  new_name text,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Fulfilment, returns, refunds ───────────────────────────
CREATE TABLE shipments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  carrier text,
  tracking_number text,
  tracking_url text,
  status text NOT NULL DEFAULT 'shipped' CHECK (status IN ('pending','shipped','in_transit','delivered','returned')),
  shipped_at timestamptz,
  delivered_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','received','rejected','closed')),
  reason text,
  items jsonb NOT NULL DEFAULT '[]',            -- [{order_item_id, qty, restock}]
  notes text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  return_id uuid REFERENCES returns(id) ON DELETE SET NULL,
  amount_paise int NOT NULL CHECK (amount_paise > 0),
  reason text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid_recorded','cancelled')),
  external_reference text,                      -- bank/UPI ref entered by staff AFTER they send the money themselves
  recorded_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_recorded_at timestamptz,
  notes text
);
CREATE INDEX refunds_order_idx ON refunds(order_id);
