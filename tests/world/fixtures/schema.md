# Shared garden v1 D1 schema

`TEXT` for opaque IDs, digests, ISO days, enums and canonical URLs, `INTEGER` for account/repo IDs, revisions, flags, counters and Unix-second expiries. Required fields are non-null unless marked `?`. Garden FKs cascade on deletion. Enforce enums and uniqueness in SQL. Keep current creature rows as the authoritative snapshot and serialize them canonically on read.

| Table | Columns and keys | Secondary indexes / purpose |
|---|---|---|
| `settings` | singleton `id PK`, `mode`, `manifest_day?`, `manifest_bucket_count?` | One transactional mode and rollover barrier |
| `invites` | `github_id PK` | Admission |
| `gardens` | `id PK`, `github_id UNIQUE`, `revision`, `hidden` | One owner, monotonic revision while garden exists |
| `creatures` | `seed PK`, `garden_id FK`, `mood`, `public_repo_id?` | `(garden_id,seed)`, unique `(garden_id,public_repo_id)` for linked records. Reject another garden claiming an occupied seed. |
| `credentials` | `digest PK`, `garden_id FK`, `kind`, `expires_at` | `(garden_id,kind)`, expiry. Delete to revoke. |
| `oauth_states` | `state_digest PK`, `browser_digest`, `pkce_verifier`, `pair_id?`, `expires_at` | Expiry. Protect the transient verifier as a service secret and consume state once. |
| `pairings` | `id PK`, `challenge`, `approved_garden_id? FK`, `expires_at` | Expiry. Atomic consume on redemption. |
| `limits` | `subject_digest`, `action`, `window_start`, `count`, composite PK on first three | Expire old windows. Use owner keys for authenticated quotas so renewing credentials cannot reset them. |
| `manifest_members` | `day`, `bucket`, `slot`, `garden_id FK`, `seed FK`, `mood`, PK `(day,bucket,slot)`, unique `(day,seed)` | `(garden_id,day)`; frozen membership and mood |
| `manifest_warm` | `day`, `seed_lo`, `seed_hi`, composite PK; both seeds reference creatures | `(day,seed_hi)`; only pairs within one bucket |
| `waves` | `id INTEGER PK`, `day`, `from_garden FK`, `to_garden FK`, `from_seed FK`, `to_seed FK`, unique `(from_garden,to_garden,day)` | `(to_garden,id)`, `(day,from_garden,to_garden)`; wave receipt doubles as inbox item |
| `blocks` | `blocker FK`, `blocked FK`, composite PK | Reverse `(blocked,blocker)` |
| `reports` | `id INTEGER PK`, `reporter FK`, `target FK`, `reason`, `created_at` | `(target,created_at)`, unique `(reporter,target,reason)` |

Deleting a creature cascades its active manifest and wave references. Update retained creatures in place during replacement. Hiding a garden immediately withdraws its active slots and warm pairs. Unhiding or republishing does not resurrect withdrawn slots that day. Resetting mood to `unknown` also scrubs any frozen disclosure. Blocks filter both directions on signed-in garden, link, meadow and inbox reads and suppress interactions. Anonymous browsing remains public. Previously saved visitor copies cannot be recalled.
