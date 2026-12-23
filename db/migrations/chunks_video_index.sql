-- Index chunks by video. Every video page and every ask scoped to a video or channel
-- looks chunks up by video_id; without this each one scans the whole table.
-- Idempotent, does not block reads or writes. Apply to an existing db with:
--   docker compose -f docker-compose.prod.yml exec -T postgres \
--     psql -U tubechat -d tubechat < db/migrations/chunks_video_index.sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_transcript_chunks_video ON transcript_chunks(video_id);
