#!/usr/bin/env bash
# Exercise the launcher with no access to installed Node or package managers.
set -euo pipefail
fixture="$(mktemp -d)"
trap 'rm -rf "$fixture"' EXIT
mkdir -p "$fixture"/{scripts,node_modules,24,26,bin}
cp "$(dirname "$0")/launch-repogarden.sh" "$fixture/scripts/"
ln -s "$(command -v dirname)" "$fixture/bin/dirname"
cat > "$fixture/nvm.sh" <<'NVM'
nvm() {
  export VERSION="${3%%.*}"
  export PATH="$NVM_DIR/$VERSION:$NVM_DIR/bin"
}
NVM
for major in 24 26; do
  printf '#!/bin/sh\necho %s\n' "$major" > "$fixture/$major/node"
  chmod +x "$fixture/$major/node"
done
printf '%s\n' '#!/bin/sh' 'echo "$VERSION $1"' > "$fixture/shim"
chmod +x "$fixture/shim"
launch() {
  NVM_DIR="$fixture" PATH="$fixture/bin" "$BASH" "$fixture/scripts/launch-repogarden.sh"
}
cp "$fixture/shim" "$fixture/24/pnpm"
[[ "$(launch)" == "24 dev" ]]
# A working Corepack can provision the preferred runtime before fallback.
printf '%s\n' '#!/bin/sh' 'test "$1" = enable && /bin/cp "$NVM_DIR/shim" "$NVM_DIR/$VERSION/pnpm"' > "$fixture/26/corepack"
chmod +x "$fixture/26/corepack"
[[ "$(launch)" == "26 dev" ]]
rm "$fixture/26/pnpm" "$fixture/24/pnpm"
mv "$fixture/26/corepack" "$fixture/24/corepack"
[[ "$(launch)" == "24 dev" ]]
rm "$fixture/24/pnpm" "$fixture/24/corepack"
if launch 2>"$fixture/error"; then exit 1; fi
grep -q 'pnpm is required' "$fixture/error"
