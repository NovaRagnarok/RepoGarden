#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HARNESS="$ROOT_DIR/scripts/tui-observe.sh"

cleanup() {
  if [[ -n "${blocked_folder:-}" && -d "$blocked_folder" ]]; then
    chmod u+rwx "$blocked_folder"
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
  local label="$1"
  shift
  local attempts="${REPOGARDEN_OBSERVE_READY_ATTEMPTS:-40}"
  local interval_ms="${REPOGARDEN_OBSERVE_READY_INTERVAL_MS:-250}"
  local capture=""
  local attempt pattern
  local -a missing=()

  for ((attempt = 1; attempt <= attempts; attempt += 1)); do
    capture="$("$HARNESS" capture)"
    missing=()
    for pattern in "$@"; do
      if ! grep -Eq "$pattern" <<< "$capture"; then
        missing+=("$pattern")
      fi
    done
    if (( ${#missing[@]} == 0 )); then
      # Save the frame we matched before the canvas can animate again.
      printf '%s\n' "$capture" > "$capture_dir/$label.txt"
      printf '%s\n' "$capture"
      return 0
    fi
    if [[ "$attempt" -lt "$attempts" ]]; then
      "$HARNESS" wait "$interval_ms" >/dev/null
    fi
  done

  printf 'tui-smoke: %s still missing %s\n' "$label" "${missing[*]}" >&2
  printf '%s\n' "$capture"
  return 1
}

require_capture() {
  local label="$1"
  shift
  local capture
  if ! capture="$(capture_when_visible "$label" "$@")"; then
    fail_capture "$label did not reach the expected screen" "$capture"
  fi
  printf '%s\n' "$capture"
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

garden_ready=(
  '↵ resume'
  '^[[:space:]]+! cedar[[:space:]]+branch fix ·'
  '┃.*[^[:alnum:]_-]cedar([^[:alnum:]_-]|$)'
  '┃.*[^[:alnum:]_-]birch([^[:alnum:]_-]|$)'
)
masked_garden_ready=(
  '↵ resume'
  '\[◐ mask\]'
  '^[[:space:]]+! .+[[:space:]]+branch ▓{3} ·'
  '! 1 awake[[:space:]]+z 1 sleepy'
  '┃.*[[:alpha:]][[:alnum:]-]{2,}'
)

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

  require_capture "ci-$size-configure" \
    "FIRST RUN|choose where your repos live|give at least one folder path" >/dev/null

  "$HARNESS" send 'text:~/repos/garden' Enter
  # The count toast can arrive before the Garden entrance and expire independently.
  scan_capture="$(require_capture "ci-$size-scan-result" 'found 2 creatures')"
  garden_capture="$(require_capture "ci-$size-garden" "${garden_ready[@]}")"
  grep -F 'found 2 creatures' <<< "$scan_capture"
  grep -E 'cedar|birch' <<< "$garden_capture"

  restored_garden_ready=("${garden_ready[@]}")
  if [[ "$check_permissions" == 1 ]]; then
    warning="1 folder couldn't be read · ? for details"
    if [[ "$(grep -Fc "$warning" <<< "$garden_capture")" != 1 ]] ||
      grep -Fq 'unreadable-fixture' <<< "$garden_capture"; then
      fail_capture "$size garden did not show one path-free read warning" "$garden_capture"
    fi
    "$HARNESS" send '?'
    require_capture "ci-$size-help-unmasked" 'unreadable-fixture' >/dev/null
    "$HARNESS" send Escape
    require_capture "ci-$size-garden-return" "${garden_ready[@]}" >/dev/null
    "$HARNESS" send m
    masked_garden_capture="$(require_capture "ci-$size-garden-mask" "${masked_garden_ready[@]}")"
    if grep -Eq '(^|[^[:alnum:]_-])(cedar|birch)([^[:alnum:]_-]|$)' <<< "$masked_garden_capture"; then
      fail_capture "$size masked garden exposed a real creature name" "$masked_garden_capture"
    fi
    restored_garden_ready=("${masked_garden_ready[@]}")
  fi

  "$HARNESS" send '?'
  help_pattern='keyboard shortcuts'
  if [[ "$check_permissions" == 1 ]]; then
    help_pattern="Folders that couldn't be read"
  fi
  help_capture="$(require_capture "ci-$size-help" "$help_pattern")"
  if [[ "$check_permissions" == 1 ]]; then
    require_visible '~/▓{6}' "$size Help lacked the masked path" "$help_capture"
    if grep -Fq 'unreadable-fixture' <<< "$help_capture"; then
      fail_capture "$size Help exposed the unreadable path while masked" "$help_capture"
    fi
    grep -E "Folders that couldn't be read|~/▓{6}" <<< "$help_capture"
  fi
  "$HARNESS" send Escape
  require_capture "ci-$size-garden-restored-focus" "${restored_garden_ready[@]}" >/dev/null
  if [[ "$check_permissions" == 1 ]]; then
    "$HARNESS" send m
    require_capture "ci-$size-garden-unmask" "${garden_ready[@]}" >/dev/null
  fi
  "$HARNESS" send Enter
  cue_capture="$(require_capture "ci-$size-workbench" 'next move [—·] cedar-fix ·')"
  if [[ "$(grep -Ec 'next move [—·]' <<< "$cue_capture")" != 1 ]]; then
    fail_capture "$size workbench did not show exactly one next move" "$cue_capture"
  fi
  require_visible 'handoff — o open folder · p copy path' "$size workbench lacked the direct handoff" "$cue_capture"
  grep -E 'next move|switch checkout|handoff' <<< "$cue_capture"

  "$HARNESS" send p
  require_capture "ci-$size-handoff" 'path copied' >/dev/null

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
