-- Separate, reversible gate only. No native table or existing receipt is changed.
-- Apply explicitly in an authorized migration window before enabling this candidate.
BEGIN;
SET LOCAL lock_timeout='1000ms';
SET LOCAL statement_timeout='5000ms';
CREATE TABLE IF NOT EXISTS stray_dot_photo_v1.facility_refresh (
    facility_id text PRIMARY KEY CHECK (facility_id = 'KING_COUNTY_PET_ADOPTION_CENTER'),
    run_id uuid NOT NULL,
    state text NOT NULL CHECK (state IN ('CHECKING','COMPLETE','UNAVAILABLE')),
    started_at timestamptz NOT NULL
);
COMMIT;
