-- Accounts and prices require an operator-approved tariff. No default paid allowance.
CREATE TABLE source_billing_account (
  account text PRIMARY KEY, unit text NOT NULL CHECK(unit IN ('USD','credits')),
  daily_limit numeric(20,6) NOT NULL CHECK(daily_limit>=0),
  UNIQUE(account,unit)
);
CREATE TABLE source_billing_price (
  provider text PRIMARY KEY REFERENCES source_provider_budget(provider),
  account text NOT NULL REFERENCES source_billing_account(account),
  fixed_upper numeric(20,6) NOT NULL CHECK(fixed_upper>=0),
  resource_upper numeric(20,6) NOT NULL CHECK(resource_upper>=0),
  CHECK(fixed_upper+resource_upper>0)
);
-- Append one financial receipt per admitted upstream start, independent of job retention.
CREATE TABLE source_purchase_receipt (
  dispatch_id uuid PRIMARY KEY, job_id uuid NOT NULL, provider text NOT NULL,
  account text NOT NULL, unit text NOT NULL, day date NOT NULL,
  estimated numeric(20,6) NOT NULL, reserved numeric(20,6) NOT NULL CHECK(reserved>0),
  actual numeric(20,6) CHECK(actual>=0), settlement_reference text,
  FOREIGN KEY(account,unit) REFERENCES source_billing_account(account,unit),
  CHECK((actual IS NULL)=(settlement_reference IS NULL))
);
CREATE INDEX source_purchase_day ON source_purchase_receipt(account,day);
CREATE INDEX source_purchase_job ON source_purchase_receipt(job_id);
