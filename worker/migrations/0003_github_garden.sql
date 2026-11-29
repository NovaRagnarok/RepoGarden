CREATE TABLE installations (
  garden_id TEXT PRIMARY KEY REFERENCES gardens ON DELETE CASCADE,
  installation_id INTEGER UNIQUE NOT NULL,
  generation INTEGER NOT NULL DEFAULT 0,
  suspended INTEGER NOT NULL DEFAULT 0,
  due_at INTEGER NOT NULL DEFAULT 0,
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE install_intents (
  state_digest TEXT PRIMARY KEY,
  browser_digest TEXT NOT NULL,
  garden_id TEXT REFERENCES gardens ON DELETE CASCADE,
  session_digest TEXT REFERENCES credentials ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  pkce_verifier TEXT,
  CHECK(pkce_verifier IS NOT NULL OR (garden_id IS NOT NULL AND session_digest IS NOT NULL))
);
CREATE TABLE deliveries (id TEXT PRIMARY KEY);
CREATE TABLE tracked_repos (
  garden_id TEXT NOT NULL REFERENCES installations(garden_id) ON DELETE CASCADE,
  repo_id INTEGER NOT NULL,
  seed TEXT NOT NULL UNIQUE,
  public INTEGER NOT NULL,
  selected INTEGER NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  ordinal INTEGER NOT NULL,
  mood TEXT NOT NULL CHECK(mood IN ('unknown','active','resting')),
  PRIMARY KEY(garden_id,repo_id)
);
CREATE TRIGGER disconnect_creatures AFTER DELETE ON installations BEGIN
  DELETE FROM creatures WHERE garden_id=OLD.garden_id;
END;
DELETE FROM credentials WHERE kind='cli';
DELETE FROM oauth_states;
ALTER TABLE settings ADD COLUMN authorization_generation INTEGER NOT NULL DEFAULT 0;
CREATE TABLE removed_repos (
  garden_id TEXT NOT NULL REFERENCES installations(garden_id) ON DELETE CASCADE,
  repo_id INTEGER NOT NULL,
  PRIMARY KEY(garden_id, repo_id)
);
