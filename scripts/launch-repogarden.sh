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

pnpm_ready=false
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [ -s "$NVM_DIR/nvm.sh" ]; then
  # Windows-side launch uses a non-interactive shell, so load nvm explicitly.
  starting_path="$PATH"
  if ! command -v node >/dev/null 2>&1; then
    starting_path=""
  fi
  . "$NVM_DIR/nvm.sh"
  fallback_path="${starting_path:-$PATH}"
  if nvm use --silent 26.15.1 >/dev/null 2>&1 && provision_pnpm; then
    pnpm_ready=true
  elif ! nvm use --silent 24 >/dev/null 2>&1; then
    export PATH="$fallback_path"
  fi
fi

if ! command -v node >/dev/null 2>&1; then
  echo "node is required to launch RepoGarden." >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 24 ]; then
  echo "RepoGarden requires Node 24+. Current node is $(node -v)." >&2
  exit 1
fi

if [[ "$pnpm_ready" != true ]] && ! provision_pnpm; then
  echo "pnpm is required to launch RepoGarden from source. Check that 'pnpm --version' works in the project directory." >&2
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "RepoGarden dependencies are missing. Run 'pnpm install' in $ROOT_DIR first." >&2
  exit 1
fi

exec pnpm dev
