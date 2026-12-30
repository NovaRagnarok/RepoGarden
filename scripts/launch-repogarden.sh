#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

cd "$ROOT_DIR"

# nvm installs global tools per runtime. Give each runtime its own chance
# to provision the package manager pinned in package.json.
provision_pnpm() {
  if ! command -v pnpm >/dev/null 2>&1 && command -v corepack >/dev/null 2>&1; then
    corepack enable >/dev/null 2>&1 || true
  fi
  # A Corepack shim on PATH may still fail to resolve the project version.
  pnpm --version >/dev/null 2>&1
}

unsupported_node=""
supported_node=false
try_runtime() {
  local major
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)" || return 1
  [[ "$major" =~ ^[0-9]+$ ]] || return 1
  if (( major < 24 )); then
    unsupported_node="$(node -v)"
    return 1
  fi
  supported_node=true
  provision_pnpm
}

select_runtime() {
  local incoming="$PATH" initialized version
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [ -s "$NVM_DIR/nvm.sh" ]; then
    . "$NVM_DIR/nvm.sh"
    initialized="$PATH"
    for version in 26.15.1 24; do
      if nvm use --silent "$version" >/dev/null 2>&1 && try_runtime; then
        return 0
      fi
    done
    # An incoming Node may be too old even when nvm loaded a usable default.
    if [[ "$incoming" != "$initialized" ]]; then
      export PATH="$incoming"
      if try_runtime; then return 0; fi
    fi
    export PATH="$initialized"
    if try_runtime; then return 0; fi
    # Sourcing nvm can preserve an active version instead of loading its default.
    nvm use --silent default >/dev/null 2>&1 || return 1
  fi
  try_runtime
}

if ! select_runtime; then
  if [[ "$supported_node" == true ]]; then
    echo "pnpm is required to launch RepoGarden from source. Check that 'pnpm --version' works in the project directory." >&2
  elif [[ -n "$unsupported_node" ]]; then
    echo "RepoGarden requires Node 24+. Current node is $unsupported_node." >&2
  else
    echo "node is required to launch RepoGarden." >&2
  fi
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "RepoGarden dependencies are missing. Run 'pnpm install' in $ROOT_DIR first." >&2
  exit 1
fi

exec pnpm dev
