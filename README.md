# RepoGarden

RepoGarden turns Git repositories into pixel creatures you can browse in your terminal.

On the website, you can turn repositories from your personal GitHub account into creatures and share your garden. [Visit the meadow](https://repogarden.clevercat.app).

[![My RepoGarden](https://repogarden.clevercat.app/g/9a12b0fbce1181744fbd6d00d34483b9/banner.png)](https://repogarden.clevercat.app/g/9a12b0fbce1181744fbd6d00d34483b9)

Pick a creature in your terminal garden to review recent commits and project notes in the Workbench.

## The published terminal app

The npm install below runs the published 0.9 app. To run the code in this repository, see Quick start (from source).

RepoGarden:

- scans only the roots you configure
- stores app state under `~/.repogarden`
- leaves your Git repositories unchanged when it scans them
- can run `git pull` when you choose that action in the 0.9 Workbench
- reads branch names, commit subjects and changed files for the terminal views
- can be reset with `rm -rf ~/.repogarden`

The Claude and Codex usage bar is off by default. If you turn it on in Settings, it uses your local CLI credentials to fetch usage from each provider. Read the [security notes](SECURITY.md) for details.

## Install the terminal app

```bash
npm install -g @outsideheaven/repogarden
repogarden
```

## Preview

![Earlier RepoGarden terminal demo showing setup, sample creatures in the Garden, Shelf and Journal](docs/images/demo.gif)

Creatures reflect recent commits, unpushed changes and work in progress. Select one and press `Enter` to open its Workbench. To remake the recording, run `vhs tape/demo.tape` and see [`tape/README.md`](tape/README.md) for the setup.

<details>
<summary>Static preview</summary>

![An earlier RepoGarden terminal view with a list of creatures and a card for the selected repository](docs/images/preview.png)

</details>

## First 5 minutes

After `npm install -g @outsideheaven/repogarden`:

1. Run `repogarden`.
2. When asked, enter a folder that contains Git repositories, such as `~/repos` or `~/code`. Separate multiple paths with commas.
3. Use `↑` and `↓` to move between creatures in the Garden.
4. Press `g` to cycle through Garden, Rooms and Journal.
5. Use `o` in the Garden to open the selected repository folder. Press `Enter` to open its Workbench, where `p` copies the path.
6. Press `?` for the full keymap, `s` for settings, `q` to quit.

Resetting with `rm -rf ~/.repogarden` deletes your local settings, notes and history. To run once with the usage bar off, use `REPOGARDEN_DISABLE_USAGE=1 repogarden`.

## Requirements

- Node 22+
- `git` on `PATH`
- a terminal at least 80×24

To run from source, use the **pnpm** version in `package.json`. The steps below use [Corepack](https://nodejs.org/api/corepack.html) to pick that version.

## Quick start (from source)

```bash
git clone https://github.com/NovaRagnarok/RepoGarden.git
cd RepoGarden
corepack enable
pnpm install
pnpm dev
```

`pnpm dev` opens the terminal app from source. `pnpm install` also builds `dist/`, so you can run `node dist/cli.js` after installing.

## Working with multiple checkouts

- The source build groups checkouts for the same project into one creature.
- In the Workbench, press `[` or `]` to choose a checkout.
- Notes and blockers stay with the project when you switch checkouts.

## Privacy

The terminal app keeps repository contents on your computer.

The published 0.9 app checks npm for updates. The source build has no automatic update check.

RepoGarden stores local app data under `~/.repogarden`, including configured roots, project notes, blockers, event logs, repo paths, commit subjects, and branch/vibe snapshots.

During normal operation the app reads repo paths, branch names, commit subjects and authors, dirty file names, and small diff previews for display in the habitat.

In the source build, GitHub discovery is off by default. If enabled in Settings, RepoGarden uses your existing `gh` CLI login to fetch repository metadata directly from `api.github.com`, matches it to local repos by `origin`, and shows unmatched GitHub repos in a catalog where you can explicitly clone one into a configured local root.

User-written notes, blockers, and journal content may contain private information. RepoGarden keeps that data local unless you explicitly copy or share it elsewhere.

### Local data layout

The terminal app stores its files in `~/.repogarden`. Resetting that folder leaves your Git repositories unchanged.

- `tui.json` (settings and scan folders)
- `projects/<repo-id>.json` (visibility, last visit, blocker and garden position for each repository)
- `projects/<repo-id>/notes.json` (index of repository notes)
- `projects/<repo-id>/notes/*.md` (note text)
- `events.jsonl` (journal entries)
- `events.meta.json` (record of journal setup)
- `scan-snapshot.json` (last recorded mood, branch and commit for each repository)
- `scan-cache.json` (scan results saved for faster startup)
- `github-repos.json` (repository details saved when GitHub discovery is on)

### Reset local data

All local app state lives under `~/.repogarden`. To wipe it and start fresh:

```bash
rm -rf ~/.repogarden
```

The next time you open RepoGarden, it asks for your scan folders again and starts a new journal. Your Git repositories stay as they are.

### Claude / Codex usage bar

The Claude/Codex usage bar is off by default. Turn it on from Settings (`s`) with `u`.

With the bar on, RepoGarden uses your Claude Code and Codex CLI credentials to request usage from each provider. If RepoGarden refreshes a token, it may save the new token in the same local file or macOS Keychain entry the CLI uses.

RepoGarden does not send these credentials to any RepoGarden-operated server. The credentials are used only to call the originating provider.

The implementation lives in:

- `src/lib/usage.ts`
- `src/hooks/use-usage.ts`

The endpoints used here are not documented public APIs and may change.

Open Settings (`s`) and press `u` to turn the usage bar on or off. The choice is saved in your local settings.

For a single run without changing the saved setting:

```bash
# installed package
REPOGARDEN_DISABLE_USAGE=1 repogarden

# from source
REPOGARDEN_DISABLE_USAGE=1 pnpm dev
```

Both commands turn off usage requests for that run.

### Reduced motion

Reduced motion turns off animations such as wandering, blinking and fades. To save the setting, open Settings (`s`) and press `m`. For one run, set `REPOGARDEN_REDUCED_MOTION=1`, `NO_MOTION=1` or `CI=true`.

```bash
REPOGARDEN_REDUCED_MOTION=1 repogarden
```

## Choose your path

### Human collaborator

Read [`CONTRIBUTING.md`](CONTRIBUTING.md) for the short repo map, common commands, and how to pick a safe slice.

### Product and architecture context

Read these core docs as needed:

1. [`docs/product-vision.md`](docs/product-vision.md)
2. [`docs/creature-system.md`](docs/creature-system.md)
3. [`ARCHITECTURE.md`](ARCHITECTURE.md)
4. [`BACKLOG.md`](BACKLOG.md) — current direction and live TODO list
5. [`docs/legacy-not-ported.md`](docs/legacy-not-ported.md) — what survived the desktop-to-TUI cutover

## Common commands

```bash
pnpm dev             # run the TUI
pnpm typecheck       # tsc --noEmit
pnpm test            # node --test
pnpm build           # emit dist/
node dist/cli.js --help
```

## Support

If RepoGarden makes exploring your repos a little more delightful, a star helps other people find it.

If RepoGarden is useful to you, you can support it via [GitHub Sponsors](https://github.com/sponsors/NovaRagnarok) or Ko-fi:

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/outsideheaven)
