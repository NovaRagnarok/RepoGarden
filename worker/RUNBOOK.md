# Shared garden operations

## Owner release checklist

1. Register a personal GitHub App with Metadata read-only, OAuth during installation, the callback `$PUBLIC_ORIGIN/auth/github/callback` and the webhook `$PUBLIC_ORIGIN/webhooks/github`. Subscribe to Repository events. Enable the webhook secret and leave device flow disabled.
2. Store these bindings in `$APP_ROOT/shared/.env`, readable only by the service account (0600). Use Node env-file format. Convert a GitHub PKCS#1 key once with `openssl pkcs8 -topk8 -nocrypt -in "$APP_KEY_FILE" -out "$PKCS8_FILE"` under umask 077. Put the entire PKCS#8 PEM in a double-quoted env value with literal `\n` between lines.

| Binding | Value |
| --- | --- |
| GITHUB_APP_ID | Numeric GitHub App ID |
| GITHUB_APP_SLUG | App installation URL slug |
| GITHUB_CLIENT_ID | GitHub App OAuth client ID |
| GITHUB_CLIENT_SECRET | GitHub App OAuth client secret |
| GITHUB_APP_PRIVATE_KEY | PKCS#8 PEM for RS256 |
| GITHUB_WEBHOOK_SECRET | Random secret configured on the webhook |
| CREATURE_SEED_SECRET | Independent random secret. Preserve it across releases to retain creature identity. |
| OPERATOR_TOKEN | Independent random operator credential |

3. Route the public HTTPS origin through Cloudflare and nginx to the loopback service. Trust real IP headers only from Cloudflare ranges and overwrite CF-Connecting-IP with the verified address. Disable caching, body transformations and request logging, including query strings and webhook bodies. Forward the GitHub event, delivery and signature headers unchanged. Allow GitHub webhook payloads up to 25 MB.
4. Set the world closed using the operator API. Deploy the exact reviewed SHA using the host wrapper. The deploy script backs up state and applies migrations before switching the service. Check that the edge returns 503 and World-Mode closed for `/v1/meadow`. Redeliver a signed ping through the proxy and check 204.
5. Before opening, review gardens whose invites were removed and use account blocks for any intended exclusions. A missing invite alone cannot identify someone who never owned a garden. Open for the drill. Continue with GitHub, choose one public and one private repository, and check both names on `/owner`. Open the original garden URL in a signed-out profile. Verify both creatures, the public link, and the generated name for the private repository. Check that both join the meadow before midnight. Hide, deselect and disconnect while checking the visitor roster, meadow, link and wave targets after poll and restart. Check the next midnight reshuffle.
6. On failure, close the world and retain D1. Repair forward or switch to a tested compatible commit. Keep the world closed during rollback to a release with the retired writer. Restoring a database backup could revive withdrawals.

## Operator API

Use the public HTTPS origin and send the operator credential as an
`Authorization: Bearer` header. Keep it out of URLs and command-line arguments.

| Operation | Request |
| --- | --- |
| Inspect mode | `GET /v1/admin/mode` |
| Set mode | `PUT /v1/admin/mode` with JSON `{"mode":"closed"}`, `{"mode":"read_only"}` or `{"mode":"open"}` |
| Inspect the total garden cap | `GET /v1/admin/garden-cap` |
| Set the cap | `PUT /v1/admin/garden-cap` with JSON `{"gardenCap":50}` |
| Block a GitHub account | `PUT /v1/admin/account-blocks/<numeric-github-id>` |
| Restore an account's eligibility | `DELETE /v1/admin/account-blocks/<numeric-github-id>` |
| Hide or clear a reported garden | `PUT /v1/admin/gardens/<garden-id>/visibility` with JSON `{"hidden":true}` or `{"hidden":false}` |

Every stored garden uses one place, including empty, disconnected and hidden
gardens. Withdrawal frees a place. Lowering the cap pauses new sign-ups once
the cap is reached. Incumbent sign-in continues in every mode.

An account block hides and disconnects the garden. The owner can still sign in
and withdraw. Withdrawal retains the account block. After unblocking, clear
the garden hide explicitly and have the owner reconnect. The old invite
endpoints return 404. Keep admission closed if rolling back to a release that
predates account blocks.

In read-only mode, visitors can browse and owners can hide, disconnect,
withdraw, block and report. New public creatures and waves are paused.

## Operating limits

Browser sessions last seven days. Browser-bound login and install intents expire after five minutes and can be consumed once. Installation tokens are minted per refresh. Sync runs about every four hours with jitter. The five-minute poller leases due installations, applies rate-limit resets and backs off after failures. An incomplete listing retains membership and sets mood to unknown. Signed removal events take effect immediately; the next successful poll checks the installation for suspension or deletion and reconciles missed selection changes. Grant revocation depends on delivery of the GitHub App authorization webhook.

The first 50 eligible repositories get public slots. Hiding or removing one frees a slot. New public residents join an available clearing immediately. Each clearing holds up to 48 residents. Midnight UTC reshuffles the clearings and recalculates warm pairs. Closed and read-only operation still permits withdrawal and signed cleanup.

## Creature stages

Migration 0006 adds nullable stage state to the retained inventory and persists
enrichment cooldowns. It keeps the previous release's reads and named-column
writes compatible. Keep migrated D1 when rolling back. Ship the Worker and
matching browser assets in the same release. An already-open tab using the other
response shape needs a reload in either direction.

After committing a complete inventory, sync uses the same Metadata-read token
to check contributor stats and the first page of tags. The initial pass checks
up to four eligible repositories in oldest-attempt order, starting with
repositories that have never been checked. Hidden and waiting selections can
grow. Each claim reserves both requests until 24 hours after its dispatch
deadline. A rate-limit response also delays enrichment across the installation.
Failed or incomplete readings preserve stage and mood. Names, URLs, tag strings,
contributor identities, raw maturity inputs and scores stay out of storage and
logs.

The first complete reading is already seen. Later advances expose an unseen
stage to the owner. The acknowledge-stage endpoint reports whether that exact
stage was claimed, so concurrent sessions display it once. The meadow reads
the live stage alongside its existing daily placement and mood snapshot.

## Generated creature presentation

Release the browser assets and banner Worker from the same reviewed SHA.
The browser generates both poses from the public seed and the Worker
draws the resting pose into the 640×96 README PNG. The release no longer
needs a creature atlas at runtime. The owner introduction is stored in
browser local storage for each garden. Stage acknowledgement stays in D1
and is shared by all sessions.

On the release candidate, check the owner scene and lineage, a signed-out
garden, a same-day meadow resident and the PNG for the same seed and stage.
Revalidate the PNG with its old ETag after a stage change. Expect 200 and
a new validator, then 304 for that validator. Hide the garden and verify
that the same URL returns the neutral PNG with its own validator.

For rollback, switch both browser and Worker to the previously rehearsed
release SHA. Keep the migrated D1 and its stage and acknowledgement data.
Reload open tabs if the rolled-back release uses the earlier HTTP shapes.
Use the earlier release's own compiled assets, including its atlas.

## Rollover measurement

The local admission rehearsal used 50 gardens at the 50-creature cap and
20 outgoing waves per garden on the previous UTC day. The first meadow read
included the atomic rollover of 2,500 residents and 1,000 wave receipts into
53 buckets. Two independent local Linux workerd/D1 runs gave the following
end-to-end times. Each warm-read figure is the median of five HTTP reads.
The historical mid-day join included the invite step and fake GitHub sign-in
through the first read showing resident 2,501. Peak RSS is workerd's Linux
high-water mark (`VmHWM`) through rollover, warm reads and the join.

| Run | First meadow, including rollover | Meadow bucket | 20-item inbox | Mid-day join and read | Peak workerd RSS |
| --- | --- | --- | --- | --- | --- |
| 1 | 140 ms | 12 ms | 16 ms | 92 ms | 104.8 MiB |
| 2 | 145 ms | 11 ms | 9 ms | 78 ms | 110.5 MiB |

The `rollover measurement` integration test raises the fixture cap to 51
before timing the join. It prints the timings and checks row and bucket
counts on each run. The local limits are 2 seconds for the first meadow read
and 512 MiB peak workerd RSS.

Use 50 gardens as the tested ceiling. These local wall-clock measurements
include HTTP and storage time.

Before raising the cap:

- Check peak host memory during rollover and leave room for the other services.
- Measure database and backup disk growth at the current population.
- Time the first meadow read across midnight UTC at the proposed population.
