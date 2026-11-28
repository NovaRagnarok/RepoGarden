#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HARNESS="$ROOT_DIR/scripts/tui-observe.sh"

cleanup() {
  if [[ -n "${blocked_folder:-}" && -d "$blocked_folder" ]]; then
    chmod u+rwx "$blocked_folder"
  fi
  if [[ -n "${session_dir:-}" && -d "$session_dir/captures" ]]; then
    cp "$session_dir"/captures/*.txt "$capture_dir" 2>/dev/null || true
  fi
  "$HARNESS" stop >/dev/null 2>&1 || true
}

fail_capture() {
  local message="$1"
  local capture="$2"
  printf '%s\n' "$capture" >&2
  echo "tui-smoke: $message" >&2
  exit 1
}

capture_when_visible() {
  local pattern="$1"
  local label="$2"
  local attempts="${REPOGARDEN_OBSERVE_READY_ATTEMPTS:-40}"
  local interval_ms="${REPOGARDEN_OBSERVE_READY_INTERVAL_MS:-250}"
  local capture=""

  for ((attempt = 1; attempt <= attempts; attempt += 1)); do
    capture="$("$HARNESS" capture)"
    if printf '%s\n' "$capture" | grep -Eq "$pattern"; then
      "$HARNESS" capture "$label" >/dev/null
      printf '%s\n' "$capture"
      return 0
    fi
    if [[ "$attempt" -lt "$attempts" ]]; then
      "$HARNESS" wait "$interval_ms" >/dev/null
    fi
  done

  printf '%s\n' "$capture"
  return 1
}

require_visible() {
  local pattern="$1" message="$2" capture="$3"
  if ! grep -Eq "$pattern" <<< "$capture"; then
    fail_capture "$message" "$capture"
  fi
}

fixture_git() {
  GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_OPTIONAL_LOCKS=0 git "$@"
}

init_checkout() {
  local repo="$1"
  fixture_git init -q --initial-branch=main "$repo"
  printf 'Smoke fixture\n' > "$repo/README.md"
  fixture_git -C "$repo" add README.md
  GIT_AUTHOR_DATE="2020-01-01T12:00:00Z" GIT_COMMITTER_DATE="2020-01-01T12:00:00Z" \
    fixture_git -C "$repo" -c user.name="Smoke Fixture" -c user.email="fixture@example.invalid" \
      commit -qm "Start the fixture"
}

fixture_status() {
  local checkout
  for checkout in "${checkouts[@]}"; do
    printf '%s\n' "${checkout##*/}"
    fixture_git -C "$checkout" status --porcelain=v1 --untracked-files=all
  done
}

command -v tmux >/dev/null 2>&1 || {
  echo "tui-smoke: missing required command: tmux" >&2
  exit 1
}

smoke_dir="$(mktemp -d "${TMPDIR:-/tmp}/repogarden-tui-smoke.XXXXXX")"
capture_dir="$smoke_dir/captures"
mkdir "$capture_dir"
export TMPDIR="$smoke_dir"
trap cleanup EXIT

before_status="$(GIT_OPTIONAL_LOCKS=0 git -C "$ROOT_DIR" status --porcelain=v1 --untracked-files=no)"

for dimensions in "80 24" "100 32"; do
  read -r columns rows <<< "$dimensions"
  size="${columns}x${rows}"

  REPOGARDEN_OBSERVE_COLUMNS="$columns" \
  REPOGARDEN_OBSERVE_ROWS="$rows" \
  REPOGARDEN_OBSERVE_AUTO_CONFIGURE=0 \
  REPOGARDEN_OBSERVE_BOOT_WAIT_MS="${REPOGARDEN_OBSERVE_BOOT_WAIT_MS:-2500}" \
    "$HARNESS" start "$smoke_dir"

  session_dir="$(cat "$TMPDIR/repogarden-tui-observe/current-session")"
  # A shared tmux server can resize a detached window to its default size.
  window="=$(cat "$session_dir/session-name"):0"
  tmux resize-window -t "$window" -x "$columns" -y "$rows"
  actual_size="$(tmux display-message -p -t "$window.0" '#{pane_width}x#{pane_height}')"
  if [[ "$actual_size" != "$size" ]]; then
    echo "tui-smoke: expected $size pane, got $actual_size" >&2
    exit 1
  fi

  fixture_root="$(cat "$session_dir/home-dir")/repos/garden"
  home_checkout="$fixture_root/cedar-home"
  active_checkout="$fixture_root/_worktrees/cedar-fix"
  clone_checkout="$fixture_root/cedar-clone"
  other_checkout="$fixture_root/birch"
  mkdir -p "$fixture_root/_worktrees"
  init_checkout "$home_checkout"
  init_checkout "$other_checkout"
  fixture_git -C "$home_checkout" remote add origin "https://example.invalid/fixture/cedar.git"
  fixture_git clone -q --no-hardlinks "$home_checkout" "$clone_checkout"
  fixture_git -C "$clone_checkout" remote set-url origin "ssh://git@example.invalid/fixture/cedar"
  fixture_git -C "$home_checkout" worktree add -q -b fix "$active_checkout"
  fixture_git -C "$home_checkout" worktree add -q -b review "$fixture_root/_worktrees/cedar-review"
  fixture_git -C "$home_checkout" worktree add -q -b docs "$fixture_root/_worktrees/cedar-docs"
  fixture_git -C "$active_checkout" -c user.name="Smoke Fixture" -c user.email="fixture@example.invalid" \
    commit -qm "Wake the fix checkout" --allow-empty
  printf 'Local fix in progress\n' >> "$active_checkout/README.md"
  checkouts=("$home_checkout" "$active_checkout" "$fixture_root/_worktrees/cedar-review"
    "$fixture_root/_worktrees/cedar-docs" "$clone_checkout" "$other_checkout")
  fixture_before="$(fixture_status)"

  blocked_folder="$fixture_root/unreadable-fixture"
  mkdir "$blocked_folder"
  chmod 000 "$blocked_folder"
  check_permissions=0
  if [[ "$(id -u)" != 0 ]] && ! ls -A "$blocked_folder" >/dev/null 2>&1; then
    check_permissions=1
  else
    echo "tui-smoke: $size skipped unreadable subtree (chmod 000 did not deny a non-root read)"
  fi

  if ! configure_capture="$(capture_when_visible \
    "FIRST RUN|choose where your repos live|give at least one folder path" \
    "ci-${columns}x${rows}-configure")"; then
    fail_capture "${columns}x${rows} did not show the configure step" "$configure_capture"
  fi

  "$HARNESS" send 'text:~/repos/garden' Enter
  if ! garden_capture="$(capture_when_visible \
    "found 2 creatures" \
    "ci-$size-garden")"; then
    fail_capture "$size garden did not group six checkouts into two creatures" "$garden_capture"
  fi
  require_visible '↵ resume' "$size garden did not expose the resume path" "$garden_capture"
  for project in cedar birch; do
    require_visible "(^|[^[:alnum:]_-])${project}([^[:alnum:]_-]|$)" \
      "$size garden did not label $project" "$garden_capture"
  done
  grep -E 'found 2 creatures|cedar|birch' <<< "$garden_capture"

  if [[ "$check_permissions" == 1 ]]; then
    warning="1 folder couldn't be read · ? for details"
    if [[ "$(grep -Fc "$warning" <<< "$garden_capture")" != 1 ]] ||
      grep -Fq 'unreadable-fixture' <<< "$garden_capture"; then
      fail_capture "$size garden did not show one path-free read warning" "$garden_capture"
    fi
    "$HARNESS" send '?'
    if ! help_capture="$(capture_when_visible 'unreadable-fixture' "ci-$size-help-unmasked")"; then
      fail_capture "$size Help did not show the unreadable path" "$help_capture"
    fi
    "$HARNESS" send Escape
    capture_when_visible '↵ resume' "ci-$size-garden-return" >/dev/null
    "$HARNESS" send m
    capture_when_visible 'mask' "ci-$size-garden-mask" >/dev/null
  fi

  "$HARNESS" send '?'
  help_pattern='keyboard shortcuts'
  if [[ "$check_permissions" == 1 ]]; then
    help_pattern="Folders that couldn't be read"
  fi
  if ! help_capture="$(capture_when_visible "$help_pattern" "ci-$size-help")"; then
    fail_capture "$size Help did not show its expected details" "$help_capture"
  fi
  if [[ "$check_permissions" == 1 ]]; then
    require_visible '~/▓{6}' "$size Help lacked the masked path" "$help_capture"
    if grep -Fq 'unreadable-fixture' <<< "$help_capture"; then
      fail_capture "$size Help exposed the unreadable path while masked" "$help_capture"
    fi
    grep -E "Folders that couldn't be read|~/▓{6}" <<< "$help_capture"
  fi
  "$HARNESS" send Escape
  capture_when_visible '↵ resume' "ci-$size-garden-restored-focus" >/dev/null
  if [[ "$check_permissions" == 1 ]]; then
    "$HARNESS" send m
    capture_when_visible 'cedar' "ci-$size-garden-unmask" >/dev/null
  fi
  "$HARNESS" send Enter
  if ! cue_capture="$(capture_when_visible \
    "next move [—·] cedar-fix ·" \
    "ci-$size-workbench")"; then
    fail_capture "$size workbench did not resume the awake checkout" "$cue_capture"
  fi
  if [[ "$(grep -Ec 'next move [—·]' <<< "$cue_capture")" != 1 ]]; then
    fail_capture "$size workbench did not show exactly one next move" "$cue_capture"
  fi
  require_visible 'handoff — o open folder · p copy path' "$size workbench lacked the direct handoff" "$cue_capture"
  grep -E 'next move|switch checkout|handoff' <<< "$cue_capture"

  "$HARNESS" send p
  if ! handoff_capture="$(capture_when_visible \
    "path copied" \
    "ci-$size-handoff")"; then
    fail_capture "$size copy-path handoff did not confirm success" "$handoff_capture"
  fi

  fixture_after="$(fixture_status)"
  if [[ "$fixture_after" != "$fixture_before" ]]; then
    echo "tui-smoke: $size fixture changed during resume smoke" >&2
    diff <(printf '%s\n' "$fixture_before") <(printf '%s\n' "$fixture_after") >&2 || true
    exit 1
  fi
  cleanup
  session_dir=""
  blocked_folder=""
done

after_status="$(GIT_OPTIONAL_LOCKS=0 git -C "$ROOT_DIR" status --porcelain=v1 --untracked-files=no)"
if [[ "$after_status" != "$before_status" ]]; then
  echo "tui-smoke: scanned repository changed during resume smoke" >&2
  diff <(printf '%s\n' "$before_status") <(printf '%s\n' "$after_status") >&2 || true
  exit 1
fi

echo "tui-smoke: configure → Garden → Help → selected checkout → handoff passed at 80x24 and 100x32"
echo "tui-smoke: captures saved in $capture_dir"
