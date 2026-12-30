#!/usr/bin/env bash
# Exercise the launcher with no access to installed Node or package managers.
set -euo pipefail
fixture="$(mktemp -d)"
trap 'rm -rf "$fixture"' EXIT
mkdir -p "$fixture"/{scripts,node_modules,24,26,bin}
cp "$(dirname "$0")/launch-repogarden.sh" "$fixture/scripts/"
ln -s "$(command -v dirname)" "$fixture/bin/dirname"
cat > "$fixture/nvm.sh" <<'NVM'
if [[ -d "$NVM_DIR/default" && ! -e "$NVM_DIR/active" ]]; then
  export PATH="$NVM_DIR/default:$PATH"
fi
nvm() {
  if [[ "$3" == default && ! -d "$NVM_DIR/default" ]]; then return 1; fi
  if [[ "$3" == 26.15.1 && -e "$NVM_DIR/no-26" ]]; then return 1; fi
  if [[ "$3" == 24 && -e "$NVM_DIR/no-24" ]]; then return 1; fi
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
# An installed shim can fail to resolve pnpm for this project.
printf '%s\n' '#!/bin/sh' 'exit 42' > "$fixture/26/pnpm"
chmod +x "$fixture/26/pnpm"
[[ "$(launch)" == "24 dev" ]]
# A failed switch to 24 must leave a working starting runtime available.
touch "$fixture/no-24"
printf '%s\n' '#!/bin/sh' 'echo 25' > "$fixture/bin/node"
printf '%s\n' '#!/bin/sh' 'echo "$(node -p process.versions.node) $1"' > "$fixture/bin/pnpm"
chmod +x "$fixture/bin/node" "$fixture/bin/pnpm"
[[ "$(launch)" == "25 dev" ]]
# With no incoming Node, preserve the default loaded by nvm itself.
mkdir "$fixture/default"
mv "$fixture/bin/node" "$fixture/bin/pnpm" "$fixture/default/"
touch "$fixture/no-26"
[[ "$(launch)" == "25 dev" ]]
# A Node on PATH can be too old or have a broken pnpm shim.
cp "$fixture/default/pnpm" "$fixture/bin/pnpm"
printf '%s\n' '#!/bin/sh' 'echo 22' > "$fixture/bin/node"
chmod +x "$fixture/bin/node"
[[ "$(launch)" == "25 dev" ]]
# Sourcing nvm can keep an active 22. Only "nvm use default" selects 25.
touch "$fixture/active"
[[ "$(launch)" == "25 dev" ]]
rm "$fixture/active"
printf '%s\n' '#!/bin/sh' 'echo 27' > "$fixture/bin/node"
[[ "$(launch)" == "27 dev" ]]
cp "$fixture/26/pnpm" "$fixture/bin/pnpm"
[[ "$(launch)" == "25 dev" ]]
rm "$fixture/bin/node" "$fixture/bin/pnpm"
# A recognized but unsupported default must retain the version diagnostic.
printf '%s\n' '#!/bin/sh' 'echo 22' > "$fixture/default/node"
if launch 2>"$fixture/error"; then exit 1; fi
grep -Fq 'RepoGarden requires Node 24+. Current node is 22.' "$fixture/error"
rm "$fixture/no-24" "$fixture/no-26" "$fixture/default/node" "$fixture/default/pnpm"
rmdir "$fixture/default"
# A working pnpm with a failing app must propagate the failure, not retry.
printf '%s\n' '#!/bin/sh' 'if [ "$1" = --version ]; then exit 0; fi' 'exit 37' > "$fixture/26/pnpm"
if launch; then exit 1; else [[ $? == 37 ]]; fi
rm "$fixture/26/pnpm"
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
