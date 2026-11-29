# Shared garden operations

## Owner release checklist

1. Point the Cloudflare-proxied hostname `repogarden.clevercat.app` at the host.
   Configure TLS to nginx and restrict origin ingress to Cloudflare's edge.
   Set `real_ip_header CF-Connecting-IP` and add a `set_real_ip_from` directive
   for each trusted Cloudflare IPv4 and IPv6 range. Proxy every path to
   `127.0.0.1:3071` with `proxy_set_header CF-Connecting-IP $remote_addr`.
   This overwrite ensures the Worker rate-limits by the client address nginx
   derives from a verified Cloudflare peer.
   Forward the public Host and `X-Forwarded-Proto: https`. Disable proxy caching
   and request logging, including query strings in error logs. The host dispatches
   to the Worker at the fixed public HTTPS origin. The midnight UTC timer runs
   in the same process.
2. Prepare an unprivileged service user with Node 24, pnpm 10.32.1, Git, curl,
   flock and pm2. Set up pm2 startup recovery for that user. Provide a writable
   application root and a source clone at `$APP_ROOT/repo`. Protect the shared
   state, logs and backups so only the service user can read them.
3. Register a GitHub OAuth App with homepage `https://repogarden.clevercat.app`
   and callback `https://repogarden.clevercat.app/auth/github/callback`. Leave
   device flow disabled. Create `$APP_ROOT/shared/.env` with mode 0600 in Node
   env-file format. Set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`,
   `PROOF_SECRET` and `OPERATOR_TOKEN`. Generate independent random values for
   the last two. Keep secrets out of shell history and logs.
4. Run the host's exact-commit deploy wrapper with a reviewed full commit SHA.
   The wrapper sets `APP_ROOT` and `REPO_DIR` and invokes
   `bash ops/deploy-exact-sha.sh "$sha"` **from that commit**. The script locks
   deployments, builds or reuses the release, stops the service, backs up state,
   and applies local D1 migrations. It switches the current release, starts or
   restarts the service, saves pm2 state and checks the meadow on loopback.
   The newest ten complete backups are retained. Check the public
   `/v1/meadow` as well. A fresh database returns 503 with `World-Mode: closed`.
5. Invite a consenting drill owner through the operator API and open briefly.
   Pair the CLI, publish, switch to read-only, withdraw and revoke. Close the
   garden and complete the rollback and removal drill below. Reopen and admit
   the two consenting demo owners only after the drill passes.
6. From the reviewed release checkout, pack once and publish the tested
   tarball to the beta tag using the authorized npm account.

   ```bash
   release_dir="$(mktemp -d)"
   pnpm pack --pack-destination "$release_dir"
   tarball="$release_dir/outsideheaven-repogarden-0.10.0-beta.0.tgz"
   WORLD_TEST_TARBALL="$tarball" pnpm world:test:pack
   npm publish "$tarball" --access public --tag beta
   npm install --prefix "$release_dir/fresh" @outsideheaven/repogarden@beta
   "$release_dir/fresh/node_modules/.bin/repogarden" --help
   ```

   Run the installed binary in an isolated home and repeat pairing, publication
   and withdrawal. The CLI defaults to the public beta origin. Promotion to
   `latest` requires a separate release decision.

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
month away, set read-only. Verify browsing still works, new publications and
waves receive 503, and owners can withdraw, revoke, block and report.

## Privacy incident and rollback

1. Close immediately. Check old meadow, garden, asset and link URLs anonymously
   for 503. Bring an already-open tab forward and verify the scene clears.
2. Identify the target from the local reports table and hide the affected
   garden through the operator API. Owners can sign in through `/owner` to
   withdraw and revoke. Check that withdrawn creatures, slots and warm pairs
   disappear and revoked credentials fail. Visitors may retain saved copies.
3. Redeploy a reviewed compatible commit with the exact-commit wrapper.
   The bundle and assets roll back together. After a failed migration, switch,
   restart or health check the script attempts to restart the previous release.
   A first deployment has no prior release to recover. Keep the service closed
   during forward repair. Migrations are additive and forward-only. Restoring
   a database backup could revive withdrawn publications or revoked credentials.
4. Repeat the failing privacy fixture and live removal drill before reopening.
   Unhiding makes remaining public creatures eligible for the next daily freeze.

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
the proposed roster size against available host CPU, memory and disk capacity.

## Rollover measurement

The local admission rehearsal used 50 gardens at the 10-creature cap and
20 outgoing waves per garden on the previous UTC day. The first meadow read
included the atomic rollover of 500 residents and 1,000 wave receipts into
11 buckets. Two independent local workerd/D1 runs gave the following
end-to-end times. Each warm-read figure is the median of five HTTP reads.

| Run | First meadow, including rollover | Meadow bucket | 20-item inbox |
| --- | --- | --- | --- |
| 1 | 216 ms | 39 ms | 27 ms |
| 2 | 114 ms | 45 ms | 88 ms |

The `rollover measurement` integration test
prints the timings and checks row and bucket counts on each run.

Start with two invited demo owners. Use 50 owners as the tested ceiling;
review host CPU, disk growth, memory and midnight latency before expanding
admission. These local wall-clock measurements include HTTP and storage time.
