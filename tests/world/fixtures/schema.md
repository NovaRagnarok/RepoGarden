# Shared garden v1 D1 schema

Migration 0003 adds personal installation bindings, single-use browser intents, webhook delivery receipts, per-owner authorization changes and an ordered inventory. Repository names, URLs, descriptions and raw timestamps stay out of D1. The creatures table contains the current public projection. The pairing schema remains for migration compatibility.

Migration 0004 fills available meadow slots as creatures enter the public projection. It backfills missing residents into the active day without moving existing slots and applies the 50-slot cap to stored selections while the world is open. The midnight rollover still builds a fresh manifest.

| Table | Columns and keys | Secondary indexes / purpose |
|---|---|---|
| `settings` | singleton `id PK`, `mode`, `manifest_day?`, `manifest_bucket_count?`, `garden_cap` | Transactional mode, rollover and admission barrier |
| `invites` | `github_id PK` | Retained for compatibility with previous releases |
| `account_blocks` | `github_id PK` | Operator account exclusions retained after withdrawal |
| `gardens` | `id PK`, `github_id UNIQUE`, `revision`, `hidden` | One owner, existing IDs retain their public URLs |
| `creatures` | `seed PK`, `garden_id FK`, `mood`, `public_repo_id?` | `(garden_id,seed)`, unique `(garden_id,public_repo_id)` for linked records. Reject another garden claiming an occupied seed. |
| `credentials` | `digest PK`, `garden_id FK`, `kind`, `expires_at` | `(garden_id,kind)`, expiry. Delete to revoke. |
| `oauth_states` | `state_digest PK`, `browser_digest`, `pkce_verifier`, `pair_id?`, `expires_at` | Retired OAuth flow. |
| `pairings` | `id PK`, `challenge`, `approved_garden_id? FK`, `expires_at` | Retired. |
| `install_intents` | state and browser digests, optional garden/session, verifier, expiry and generation | Single-use login or install return |
| `installations` | garden PK, installation ID UNIQUE, generation, suspension state, lease, due time, failures, enrichment due time and inventory marker | Per-owner synchronization |
| `tracked_repos` | garden and repository IDs, seed, ordinal, visibility, selection, hide state, mood, current/highest/seen stages, stage reached time, enrichment attempt and due time | Durable slot order, preferences and stages |
| `authorization_changes` | generation, GitHub user ID, expiry | Reject older intents for the affected owner |
| `deliveries` | delivery ID PK | Deduplicate events in the same transaction as their effects |
| `limits` | `subject_digest`, `action`, `window_start`, `count`, composite PK on first three | Expire old windows. Use owner keys for authenticated quotas so renewing credentials cannot reset them. |
| `manifest_members` | `day`, `bucket`, `slot`, `garden_id FK`, `seed FK`, `mood`, PK `(day,bucket,slot)`, unique `(day,seed)` | `(garden_id,day)`; frozen membership and mood |
| `manifest_warm` | `day`, `seed_lo`, `seed_hi`, composite PK; both seeds reference creatures | `(day,seed_hi)`; only pairs within one bucket |
| `waves` | `id INTEGER PK`, `day`, `from_garden FK`, `to_garden FK`, `from_seed FK`, `to_seed FK`, unique `(from_garden,to_garden,day)` | `(to_garden,id)`, `(day,from_garden,to_garden)`; wave receipt doubles as inbox item |
| `blocks` | `blocker FK`, `blocked FK`, composite PK | Reverse `(blocked,blocker)` |
| `reports` | `id INTEGER PK`, `reporter FK`, `target FK`, `reason`, `created_at` | `(target,created_at)`, unique `(reporter,target,reason)` |

Deleting a creature cascades its active manifest and wave references. Update retained creatures in place during replacement. Hiding a garden immediately withdraws its active slots and warm pairs. Unhiding or republishing does not resurrect withdrawn slots that day. Resetting mood to `unknown` also scrubs any frozen disclosure. Blocks filter both directions on signed-in garden, link, meadow and inbox reads and suppress interactions. Anonymous browsing remains public. Previously saved visitor copies cannot be recalled.
