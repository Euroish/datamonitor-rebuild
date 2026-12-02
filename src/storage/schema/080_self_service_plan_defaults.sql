BEGIN;

-- Upgrade only untouched, closed seed policies. Operator-managed policies and
-- personal overrides retain their meaning, including explicit zero/disabled limits.
-- Provider/global budgets, existing schedules and pending paid jobs are not changed.
UPDATE plan_collection_policy p
SET manual_collect_enabled = TRUE,
    allowed_providers = ARRAY['kaix', 'red_crawler', 'twitterapis', 'scrapebadger', 'bluesky_appview', 'newsnow', 'feed'],
    daily_requests = defaults.daily_requests,
    daily_resources = defaults.daily_resources,
    max_comments_per_post = defaults.max_comments_per_post,
    max_projects = defaults.max_projects,
    max_lookback_days = defaults.max_lookback_days,
    allow_provider_choice = TRUE,
    allow_auto_schedule = TRUE,
    max_scheduled_tasks = defaults.max_scheduled_tasks,
    min_schedule_interval_hours = defaults.min_schedule_interval_hours,
    updated_at = NOW(),
    revision = p.revision + 1
FROM (VALUES
    ('free', 20, 5000, 2000, 50, 10, 30, 2, 24, 3, 7, FALSE),
    ('pro', 100, 10000, 5000, 200, 50, 180, 10, 6, 20, 30, TRUE)
) AS defaults(plan_tier, daily_requests, daily_resources, max_batch_limit,
    max_comments_per_post, max_projects, max_lookback_days, max_scheduled_tasks,
    min_schedule_interval_hours, previous_max_projects, previous_max_lookback_days,
    previous_allow_provider_choice)
WHERE p.plan_tier = defaults.plan_tier
  AND p.updated_by IS NULL
  AND NOT p.manual_collect_enabled
  AND p.allowed_providers = '{}'::text[]
  AND p.allowed_source_ids IS NULL
  AND p.daily_requests = 0 AND p.daily_resources = 0
  AND p.max_batch_limit = defaults.max_batch_limit
  AND p.max_comments_per_post = 0
  AND p.max_projects = defaults.previous_max_projects
  AND p.max_lookback_days = defaults.previous_max_lookback_days
  AND p.allow_provider_choice = defaults.previous_allow_provider_choice
  AND p.export_enabled
  AND NOT p.allow_auto_schedule
  AND p.max_scheduled_tasks = 0
  AND p.min_schedule_interval_hours = 24;

COMMIT;
