-- Opt-in free listing. Operator selects vetted communities before enabling it.
INSERT INTO source_provider_budget(provider,enabled,daily_requests,monthly_requests,daily_resources,monthly_resources,minimum_interval_ms)
VALUES ('reddit_rss',false,0,0,0,0,1500);
