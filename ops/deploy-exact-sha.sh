#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${APP_ROOT:?Set APP_ROOT}" "${REPO_DIR:?Set REPO_DIR}"
sha=${1:-}
[[ $# == 1 && $sha =~ ^[0-9a-f]{40}$ && $(git -C "$REPO_DIR" rev-parse --verify "$sha^{commit}") == "$sha" ]] ||
  { echo "Expected one full commit SHA present in REPO_DIR" >&2; exit 2; }

shared=$APP_ROOT/shared
release=$APP_ROOT/releases/$sha
current=$APP_ROOT/current
mkdir -p "$shared" "$APP_ROOT/releases"
exec 9>"$shared/deploy.lock"
flock -x 9
mkdir -p "$shared"/{state,backups,logs}
[[ -f "$shared/.env" && $(stat -c %a "$shared/.env") == 600 ]] ||
  { echo "shared/.env must exist with mode 0600" >&2; exit 1; }

if [[ ! -f "$release/.built" ]]; then
  if [[ ! -d "$release" ]]; then
    git -C "$REPO_DIR" worktree add --detach "$release" "$sha"
  fi
  [[ $(git -C "$release" rev-parse HEAD) == "$sha" ]]
  (cd "$release" && pnpm install --frozen-lockfile --prod=false && pnpm world:build)
  touch "$release/.built"
fi

previous=$(readlink -f "$current" || true)
[[ -L "$current" ]] || previous=
switch_release() {
  ln -sfn "$1" "$APP_ROOT/.current.next"
  mv -Tf "$APP_ROOT/.current.next" "$current"
}
export PORT=3071 WORLD_STATE_DIR="$shared/state" WRANGLER_SEND_METRICS=false
name=repogarden-world
# Keep the supervisor and app from inheriting the deploy lock.
supervise() { pm2 "$@" 9>&-; }
start() {
  if supervise describe "$name" >/dev/null 2>&1; then
    supervise restart "$name" --update-env
  else
    supervise start "$(command -v node)" --interpreter none --cwd "$APP_ROOT" --name "$name" \
      --output "$shared/logs/world.out.log" --error "$shared/logs/world.err.log" \
      -- --env-file=shared/.env current/worker/host/serve.mjs
  fi
}
health() {
  local deadline=$((SECONDS + 30)) headers code
  while (( SECONDS < deadline )); do
    if headers=$(curl --silent --max-time 1 -D - -o /dev/null http://127.0.0.1:3071/v1/meadow); then
      code=$(awk 'NR==1 {print $2}' <<<"$headers")
      if [[ $code == 200 ]] && grep -Eiq '^world-mode: (open|read_only)[[:space:]]*$' <<<"$headers"; then return 0; fi
      if [[ $code == 503 ]] && grep -Eiq '^world-mode: closed[[:space:]]*$' <<<"$headers"; then return 0; fi
    fi
    sleep 1
  done
  return 1
}
recover() {
  local result=$?
  (( result )) || return 0
  trap - EXIT
  echo "Shared garden deployment failed. Preserving migrated state." >&2
  if [[ -n "$previous" ]]; then
    echo "Restarting the previous release." >&2
    switch_release "$previous" && start && health && supervise save ||
      echo "Previous release recovery failed; operator intervention required." >&2
  else
    if supervise describe "$name" >/dev/null 2>&1; then supervise delete "$name" && supervise save --force; fi
    [[ ! -L "$current" ]] || unlink "$current"
    echo "No previous release. Repair the deployment before admitting owners." >&2
  fi
  exit "$result"
}
trap recover EXIT
# Quiesce SQLite before copying the complete state directory (including any WAL).
if supervise describe "$name" >/dev/null 2>&1; then supervise stop "$name"; fi
backup="$shared/backups/$(date -u +%Y%m%dT%H%M%S%NZ)-${sha:0:12}"
cp -a "$WORLD_STATE_DIR" "$backup.partial"
mv "$backup.partial" "$backup"
mapfile -t backups < <(find "$shared/backups" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' |
  grep -E '^[0-9]{8}T[0-9]{15}Z-[0-9a-f]{12}$' | LC_ALL=C sort -r)
for old in "${backups[@]:10}"; do rm -r -- "$shared/backups/$old"; done

# Migrations are additive and forward-only. Never restore backups automatically.
(cd "$release" && pnpm exec wrangler d1 migrations apply DB --local \
  --config worker/wrangler.jsonc --persist-to "$WORLD_STATE_DIR")
switch_release "$release"
start
supervise save
health || { echo "Meadow failed its 30-second health check." >&2; exit 1; }
