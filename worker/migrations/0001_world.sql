CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  mode TEXT NOT NULL CHECK(mode IN ('closed','read_only','open')),
  manifest_day TEXT
);
INSERT INTO settings VALUES(1,'closed',NULL);
CREATE TABLE invites(github_id INTEGER PRIMARY KEY);

CREATE TABLE gardens (
  id TEXT NOT NULL PRIMARY KEY,
  github_id INTEGER NOT NULL UNIQUE,
  revision INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0 CHECK(hidden IN(0,1))
);

CREATE TABLE creatures (
  seed TEXT NOT NULL PRIMARY KEY,
  garden_id TEXT NOT NULL REFERENCES gardens ON DELETE CASCADE,
  mood TEXT NOT NULL CHECK(mood IN('unknown','active','resting')),
  public_repo_id INTEGER
);
CREATE INDEX creatures_owner ON creatures(garden_id,seed);
CREATE UNIQUE INDEX creatures_link ON creatures(garden_id,public_repo_id) WHERE public_repo_id IS NOT NULL;

CREATE TABLE credentials (
  digest TEXT NOT NULL PRIMARY KEY,
  garden_id TEXT NOT NULL REFERENCES gardens ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN('session','cli')),
  expires_at INTEGER NOT NULL
);
CREATE INDEX credential_owner ON credentials(garden_id,kind);
CREATE INDEX credential_expiry ON credentials(expires_at);

CREATE TABLE oauth_states (
  state_digest TEXT NOT NULL PRIMARY KEY,
  browser_digest TEXT NOT NULL,
  pkce_verifier TEXT NOT NULL,
  pair_id TEXT,
  expires_at INTEGER NOT NULL
);
CREATE INDEX state_expiry ON oauth_states(expires_at);

CREATE TABLE pairings (
  id TEXT NOT NULL PRIMARY KEY,
  challenge TEXT NOT NULL,
  approved_garden_id TEXT REFERENCES gardens ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX pair_expiry ON pairings(expires_at);

CREATE TABLE limits (
  subject_digest TEXT NOT NULL,
  action TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY(subject_digest,action,window_start)
);
CREATE INDEX limit_expiry ON limits(window_start);

CREATE TABLE manifest_members (
  day TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  slot INTEGER NOT NULL,
  garden_id TEXT NOT NULL REFERENCES gardens ON DELETE CASCADE,
  seed TEXT NOT NULL REFERENCES creatures ON DELETE CASCADE,
  mood TEXT NOT NULL CHECK(mood IN('unknown','active','resting')),
  PRIMARY KEY(day,bucket,slot),
  UNIQUE(day,seed)
);
CREATE INDEX member_owner ON manifest_members(garden_id,day);

CREATE TABLE manifest_warm (
  day TEXT NOT NULL,
  seed_lo TEXT NOT NULL REFERENCES creatures ON DELETE CASCADE,
  seed_hi TEXT NOT NULL REFERENCES creatures ON DELETE CASCADE,
  PRIMARY KEY(day,seed_lo,seed_hi)
);
CREATE INDEX warm_high ON manifest_warm(day,seed_hi);

CREATE TABLE waves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  from_garden TEXT NOT NULL REFERENCES gardens ON DELETE CASCADE,
  to_garden TEXT NOT NULL REFERENCES gardens ON DELETE CASCADE,
  from_seed TEXT NOT NULL REFERENCES creatures ON DELETE CASCADE,
  to_seed TEXT NOT NULL REFERENCES creatures ON DELETE CASCADE,
  UNIQUE(from_garden,to_garden,day)
);
CREATE INDEX wave_inbox ON waves(to_garden,id);
CREATE INDEX wave_day ON waves(day,from_garden,to_garden);

CREATE TABLE blocks (
  blocker TEXT NOT NULL REFERENCES gardens ON DELETE CASCADE,
  blocked TEXT NOT NULL REFERENCES gardens ON DELETE CASCADE,
  PRIMARY KEY(blocker,blocked)
);
CREATE INDEX block_reverse ON blocks(blocked,blocker);

CREATE TABLE reports (
  id INTEGER PRIMARY KEY,
  reporter TEXT NOT NULL REFERENCES gardens ON DELETE CASCADE,
  target TEXT NOT NULL REFERENCES gardens ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK(reason IN('privacy','abuse','impersonation')),
  created_at INTEGER NOT NULL,
  UNIQUE(reporter,target,reason)
);
CREATE INDEX report_target ON reports(target,created_at);
CREATE TRIGGER withdraw_hidden AFTER UPDATE OF hidden ON gardens WHEN NEW.hidden=1 BEGIN
 DELETE FROM manifest_warm WHERE seed_lo IN(SELECT seed FROM creatures WHERE garden_id=NEW.id) OR seed_hi IN(SELECT seed FROM creatures WHERE garden_id=NEW.id);
 DELETE FROM manifest_members WHERE garden_id=NEW.id;
END;
CREATE TRIGGER withdraw_mood AFTER UPDATE OF mood ON creatures WHEN NEW.mood='unknown' BEGIN
 UPDATE manifest_members SET mood='unknown' WHERE seed=NEW.seed;
END;
