-- A dedicated Machine Key identifies one operator-approved, lifetime budget.
-- Keep the budget and financial receipts after the key expires or is revoked.
CREATE TABLE source_purchase_batch (
  id uuid PRIMARY KEY,
  provider text NOT NULL REFERENCES source_provider_budget(provider),
  limit_usd numeric(20,6) NOT NULL CHECK (limit_usd > 0)
);

ALTER TABLE source_collection_job ADD COLUMN purchase_batch_id uuid REFERENCES source_purchase_batch(id);
ALTER TABLE source_purchase_receipt ADD COLUMN purchase_batch_id uuid REFERENCES source_purchase_batch(id);
CREATE INDEX source_purchase_receipt_batch ON source_purchase_receipt(purchase_batch_id) WHERE purchase_batch_id IS NOT NULL;

-- Portion of fixed_upper reserved for platform fees outside the Actor charge cap.
ALTER TABLE source_billing_price ADD COLUMN platform_overhead_upper numeric(20,6)
  CHECK (platform_overhead_upper BETWEEN 0 AND fixed_upper);
