-- Allow opening a provider tariff only for explicitly budgeted collection batches.
ALTER TABLE source_billing_price ADD COLUMN batch_only boolean NOT NULL DEFAULT false;
