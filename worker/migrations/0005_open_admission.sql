ALTER TABLE settings ADD COLUMN garden_cap INTEGER NOT NULL DEFAULT 50
  CHECK(typeof(garden_cap)='integer' AND garden_cap>0);

CREATE TABLE account_blocks (
  github_id INTEGER PRIMARY KEY CHECK(github_id>0)
);
