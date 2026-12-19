-- Paid collection multi-provider tariff, faster X pacing, and per-user watchlist read state.
    BEGIN;

    INSERT INTO source_billing_price (provider, account, fixed_upper, resource_upper, platform_overhead_upper, batch_only)
    SELECT 'red_crawler', 'apify', 0.500000, 0.000000, 0.100000, true
    WHERE EXISTS (SELECT 1 FROM source_billing_account WHERE account = 'apify')
      AND EXISTS (SELECT 1 FROM source_provider_budget WHERE provider = 'red_crawler')
    ON CONFLICT (provider) DO NOTHING;

    UPDATE source_provider_budget
    SET minimum_interval_ms = 1200, revision = revision + 1
    WHERE provider = 'twitterapis' AND minimum_interval_ms > 1200;

    CREATE TABLE IF NOT EXISTS intel_monitor_read_state (
      user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
      monitor_id uuid NOT NULL REFERENCES intel_monitor(id) ON DELETE CASCADE,
      last_read_at timestamptz NOT NULL DEFAULT now(),
      last_read_data_version text,
      PRIMARY KEY (user_id, monitor_id)
    );

    CREATE INDEX IF NOT EXISTS idx_intel_monitor_read_state_monitor ON intel_monitor_read_state(monitor_id);

    COMMIT;
    