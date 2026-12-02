-- Before workspace became the sole current favorite state, feed bookmark events
-- represented favorites. Preserve event-only favorites, never overwrite an
-- existing annotation (including an explicit cancellation).
INSERT INTO content_annotation(user_id, content_id, favorite, note, created_at, updated_at)
SELECT user_id, content_id, true, '', created_at, created_at
FROM feed_user_event
WHERE event_type = 'bookmark'
ON CONFLICT (user_id, content_id) DO NOTHING;
