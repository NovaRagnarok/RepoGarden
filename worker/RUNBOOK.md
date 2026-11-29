# Shared garden operations

Run these commands from the repository root with the pinned pnpm. The Worker reads
`GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `PROOF_SECRET` and `OPERATOR_TOKEN`.
Use independent random secrets for signing and administration. Keep local values
in the ignored `worker/.env.rehearsal` file. Leave request logging and invocation
logs disabled on the Worker and any proxy in front of it.

## Rehearse on local D1

The named rehearsal environment binds a local database. Its migration starts the
garden closed. Use the same persistence directory for every command and for
`wrangler dev`. Replace the sample identifiers below with those of your drill.

```bash
WORLD_STATE="$(mktemp -d)"
world_flags=(--env rehearsal --config worker/wrangler.jsonc --local --persist-to "$WORLD_STATE")
world_sql() { pnpm exec wrangler d1 execute DB "${world_flags[@]}" --command "$1"; }
pnpm exec wrangler d1 migrations apply DB "${world_flags[@]}"
world_sql 'SELECT mode,manifest_day FROM settings WHERE id=1'
```

Invite and remove admission eligibility by numeric GitHub account ID. Removing
an invite leaves an existing owner able to sign in and withdraw.

```bash
github_id='<numeric-GitHub-ID>'
[[ "$github_id" =~ ^[1-9][0-9]*$ ]] && world_sql "INSERT OR IGNORE INTO invites VALUES($github_id)"
world_sql "UPDATE settings SET mode='open' WHERE id=1"
[[ "$github_id" =~ ^[1-9][0-9]*$ ]] && world_sql "DELETE FROM invites WHERE github_id=$github_id"
```

## Month away

Pause before leaving. Check the public meadow in an anonymous window. From an
owner session, confirm that adding a creature or sending a wave returns
`503 read_only`, then withdraw a drill creature and verify its public link
and meadow slot disappear. Reports, blocks, withdrawal and revocation remain
available. The pause persists until the operator changes the mode.

```bash
world_sql "UPDATE settings SET mode='read_only' WHERE id=1"
world_sql 'SELECT mode FROM settings'
```

## Hide and investigate a report

Identify the target from the moderation queue. Hiding immediately withdraws
its frozen slots and warm pairs. The garden can be unhidden after review.

```bash
world_sql 'SELECT id,target,reason,created_at FROM reports ORDER BY id DESC LIMIT 20'
garden_id='<32-lowercase-hex-garden-ID>'
[[ "$garden_id" =~ ^[0-9a-f]{32}$ ]] && world_sql "UPDATE gardens SET hidden=1 WHERE id='$garden_id'"
[[ "$garden_id" =~ ^[0-9a-f]{32}$ ]] && world_sql "SELECT hidden FROM gardens WHERE id='$garden_id'"
```

## Privacy incident and rollback

1. Close immediately. Open the previous meadow page, garden page, public link
   and asset URL in an anonymous window. Each should return 503. Bring an
   already-open tab to the foreground and confirm the scene clears on revalidation.
2. Hide the affected garden using the commands above. Existing owners can sign
   in at `/owner`, inspect the confirmed snapshot, withdraw and revoke.
   Verify the withdrawn record and its dependent rows are absent. Visitors may
   retain copies they already saved.
3. Keep D1 in place. For a local rollback drill, stop Wrangler, start a
   reviewed compatible Worker and its matching built assets from the prior
   checkout, and pass the same absolute persistence directory. Check closed
   mode again, including old public URLs and revoked credentials. Repair the
   schema forward if needed. Restoring a whole database backup could revive
   withdrawn records or credentials.
4. Before reopening, run the failing privacy fixture and repeat publication,
   link removal and withdrawal with a consenting drill owner. Reopen explicitly.
   Unhiding makes surviving public creatures eligible for tomorrow's freeze.

```bash
world_sql "UPDATE settings SET mode='closed' WHERE id=1"
world_sql 'SELECT mode FROM settings WHERE id=1'
# Stop the current local Wrangler process before switching releases.
rollback_checkout='<absolute-path-to-reviewed-checkout-with-matching-built-assets>'
(cd "$rollback_checkout" && pnpm exec wrangler dev "${world_flags[@]}" --port 8787)
# In the original shell after stopping the rollback rehearsal
world_sql "SELECT mode FROM settings WHERE id=1"
[[ "$garden_id" =~ ^[0-9a-f]{32}$ ]] && world_sql "SELECT count(*) AS frozen_slots FROM manifest_members WHERE garden_id='$garden_id'"
# After the fix and removal drill, if the garden is cleared for public viewing
[[ "$garden_id" =~ ^[0-9a-f]{32}$ ]] && world_sql "UPDATE gardens SET hidden=0 WHERE id='$garden_id'"
world_sql "UPDATE settings SET mode='open' WHERE id=1"
```

At release, the owner binds the assigned beta D1 ID and provisions the four
environment values. For a deployed incident, use the beta operator API to
close and hide, then roll back the reviewed Worker version and matching assets
while closed. Preserve the live D1 binding across versions. Inspect previous
URLs on the assigned HTTPS origin before reopening. Local rehearsal commands
above affect only their isolated database.


## Operating limits

Browser sessions expire after seven days, CLI credentials after thirty days,
and pairings, OAuth state and link proofs after five minutes. Per IP and
five-minute window the Worker allows 15 new pairings, 20 OAuth starts,
40 callbacks and 120 redemption attempts. Each owner has 50 explicit link
checks per hour and 10 report attempts per UTC day. Repeated reports for the
same garden and reason share a moderation record.

An owner can make 10 additive publish changes in a UTC hour and wave to 20
other gardens per UTC day. An identical snapshot and a withdrawal spend no
publish quota. Before increasing admissions, measure the midnight rollover at
the proposed roster size against the beta Worker's query and CPU budgets.
