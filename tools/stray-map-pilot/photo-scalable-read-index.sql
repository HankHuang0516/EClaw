-- REVIEW / PRODUCTION WINDOW REQUIRED. Do not run inside a transaction.
-- The API remains correct without this index; it is required before claiming
-- the bounded ordered read is suitable for a larger production table.
CREATE INDEX CONCURRENTLY IF NOT EXISTS stray_photo_cards_order_idx
    ON stray_dot_photo_v1.tips (submitted_at DESC, id DESC)
    WHERE withdrawn_at IS NULL;
