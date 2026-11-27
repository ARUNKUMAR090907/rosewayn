-- 004: owner-configurable follow-up credit per sample product; one credit per (order, sample).
ALTER TABLE products ADD COLUMN sample_credit_paise int CHECK (sample_credit_paise IS NULL OR sample_credit_paise >= 0);
CREATE UNIQUE INDEX sample_credits_order_sample_uq ON sample_credits(order_id, sample_product_id);
