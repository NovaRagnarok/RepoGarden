-- Route new public residents and the pre-upgrade backlog through the same
-- placement. Withdrawals still cascade from creatures to both manifest tables.
CREATE VIEW meadow_arrivals AS
 SELECT c.garden_id,c.seed,c.mood FROM creatures c
 JOIN gardens g ON g.id=c.garden_id
 JOIN settings s ON s.id=1
 WHERE s.manifest_day IS NOT NULL AND g.hidden=0
 AND NOT EXISTS(SELECT 1 FROM manifest_members m WHERE m.day=s.manifest_day AND m.seed=c.seed);

CREATE TRIGGER place_meadow_arrival INSTEAD OF INSERT ON meadow_arrivals BEGIN
 INSERT INTO manifest_members(day,bucket,slot,garden_id,seed,mood)
 SELECT manifest_day,bucket,
   COALESCE((SELECT max(slot)+1 FROM manifest_members m WHERE m.day=clearing.manifest_day AND m.bucket=clearing.bucket),0),
   NEW.garden_id,NEW.seed,NEW.mood
 FROM (
   WITH RECURSIVE buckets(bucket) AS (
     VALUES(0)
     UNION ALL SELECT bucket+1 FROM buckets WHERE bucket<(SELECT manifest_bucket_count FROM settings)
   )
   SELECT s.manifest_day,b.bucket FROM buckets b JOIN settings s ON s.id=1
   LEFT JOIN manifest_members m ON m.day=s.manifest_day AND m.bucket=b.bucket
   GROUP BY b.bucket HAVING count(m.slot)<48 ORDER BY b.bucket LIMIT 1
 ) clearing;
 UPDATE settings SET manifest_bucket_count=max(COALESCE(manifest_bucket_count,0),1+(
   SELECT bucket FROM manifest_members WHERE day=settings.manifest_day AND seed=NEW.seed
 ));
END;

CREATE TRIGGER join_meadow AFTER INSERT ON creatures BEGIN
 INSERT INTO meadow_arrivals SELECT * FROM meadow_arrivals WHERE seed=NEW.seed;
END;

INSERT INTO meadow_arrivals SELECT * FROM meadow_arrivals ORDER BY seed;

-- Apply this migration's 50-slot cap to the stored selection while open.
-- Paused worlds continue to defer promotions until an open reconciliation.
WITH eligible AS (
 SELECT r.seed,r.garden_id,r.mood,CASE WHEN r.public THEN r.repo_id END public_repo_id,
   row_number() OVER (PARTITION BY r.garden_id ORDER BY r.ordinal,r.repo_id) position
 FROM tracked_repos r
 JOIN installations i USING(garden_id)
 JOIN gardens g ON g.id=r.garden_id
 JOIN invites v ON v.github_id=g.github_id
 WHERE r.selected AND NOT r.hidden AND i.suspended=0 AND (SELECT mode FROM settings)='open'
)
INSERT INTO creatures(seed,garden_id,mood,public_repo_id)
 SELECT seed,garden_id,mood,public_repo_id FROM eligible WHERE position<=50
 ORDER BY garden_id,position ON CONFLICT(seed) DO NOTHING;
