ALTER TABLE settings ADD COLUMN manifest_bucket_count INTEGER CHECK(manifest_bucket_count >= 0);

-- Preserve any existing active manifest. Subsequent rollovers capture the full topology.
UPDATE settings SET manifest_bucket_count=(
  SELECT COALESCE(MAX(bucket)+1,0) FROM manifest_members WHERE day=settings.manifest_day
) WHERE manifest_day IS NOT NULL;
