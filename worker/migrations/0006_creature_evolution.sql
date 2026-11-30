ALTER TABLE tracked_repos ADD COLUMN stage INTEGER
  CHECK(stage IS NULL OR stage IN (1,2,3,4));
ALTER TABLE tracked_repos ADD COLUMN highest_stage INTEGER
  CHECK(highest_stage IS NULL OR highest_stage IN (1,2,3,4));
ALTER TABLE tracked_repos ADD COLUMN stage_reached_at INTEGER;
ALTER TABLE tracked_repos ADD COLUMN seen_stage INTEGER
  CHECK(seen_stage IS NULL OR seen_stage IN (1,2,3,4));
ALTER TABLE tracked_repos ADD COLUMN enrichment_attempt TEXT;
ALTER TABLE tracked_repos ADD COLUMN enrichment_due_at INTEGER NOT NULL DEFAULT 0;

ALTER TABLE installations ADD COLUMN enrichment_due_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE installations ADD COLUMN enrichment_inventory TEXT;
