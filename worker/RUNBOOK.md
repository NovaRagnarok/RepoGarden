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
5. Open for the invited drill owner. Continue with GitHub, choose one public and one private repository, and check both names on `/owner`. Open the original garden URL in a signed-out profile. Verify both creatures, the public link, and the generated name for the private repository. Check that both join the meadow before midnight. Hide, deselect and disconnect while checking the visitor roster, meadow, link and wave targets after poll and restart. Check the next midnight reshuffle.
6. On failure, close the world and retain D1. Repair forward or switch to a tested compatible commit. Keep the world closed during rollback to a release with the retired writer. Restoring a database backup could revive withdrawals.

## Operator API

Use the public HTTPS origin and send the operator credential as an
`Authorization: Bearer` header. Keep it out of URLs and command-line arguments.

| Operation | Request |
| --- | --- |
| Inspect mode | `GET /v1/admin/mode` |
| Set mode | `PUT /v1/admin/mode` with JSON `{"mode":"closed"}`, `{"mode":"read_only"}` or `{"mode":"open"}` |
| Invite an owner | `PUT /v1/admin/invites/<numeric-github-id>` |
| Remove admission eligibility | `DELETE /v1/admin/invites/<numeric-github-id>` |
| Hide or clear a reported garden | `PUT /v1/admin/gardens/<garden-id>/visibility` with JSON `{"hidden":true}` or `{"hidden":false}` |

Removing an invite preserves an existing owner's access to withdraw. For a
month away, set read-only. Verify browsing still works, the public roster cannot grow, waves receive 503 and owners can hide, disconnect, withdraw, block and report.

## Operating limits

Browser sessions last seven days. Browser-bound login and install intents expire after five minutes and can be consumed once. Installation tokens are minted per refresh. Sync runs about every four hours with jitter. The five-minute poller leases due installations, applies rate-limit resets and backs off after failures. An incomplete listing retains membership and sets mood to unknown. Signed removal events take effect immediately; the next successful poll checks the installation for suspension or deletion and reconciles missed selection changes. Grant revocation depends on delivery of the GitHub App authorization webhook.

The first 50 eligible repositories get public slots. Hiding or removing one frees a slot. New public residents join an available clearing immediately. Each clearing holds up to 48 residents. Midnight UTC reshuffles the clearings and recalculates warm pairs. Closed and read-only operation still permits withdrawal and signed cleanup.

## Rollover measurement

The local admission rehearsal used 50 gardens at the 50-creature cap and
20 outgoing waves per garden on the previous UTC day. The first meadow read
included the atomic rollover of 2,500 residents and 1,000 wave receipts into
53 buckets. Two independent local Linux workerd/D1 runs gave the following
end-to-end times. Each warm-read figure is the median of five HTTP reads.
The mid-day join measures a new owner's invitation and sign-in with fake
GitHub through the first read showing resident 2,501. Peak RSS is workerd's
Linux high-water mark (`VmHWM`) through rollover, warm reads and the join.

| Run | First meadow, including rollover | Meadow bucket | 20-item inbox | Mid-day join and read | Peak workerd RSS |
| --- | --- | --- | --- | --- | --- |
| 1 | 140 ms | 12 ms | 16 ms | 92 ms | 104.8 MiB |
| 2 | 145 ms | 11 ms | 9 ms | 78 ms | 110.5 MiB |

The `rollover measurement` integration test
prints the timings and checks row and bucket counts on each run. The local
limits are 2 seconds for the first meadow read and 512 MiB peak workerd RSS.

Start with two invited demo owners. Use 50 owners as the tested ceiling;
review host CPU, disk growth, memory and midnight latency before expanding
admission. These local wall-clock measurements include HTTP and storage time.
