# HANDOFF

Updated: 2026-11-29
Status: ACTIVE (website creature level-up in review)

## Outcome

Garden shows one creature per project. Enter resumes the checkout behind
the creature's activity. The Workbench names that checkout in the next
move and lets the user switch which checkout to open or copy.

The website connects selected personal GitHub repositories to the existing garden. Terminal startup and scanning stay offline.

## Current state

- PR #100 landed project identity, sticky home, read-through notes and
  blockers, and per-subtree scan coverage. An unreadable subtree can retain
  its inventory while readable siblings update.
- Workbench's `[` and `]` move through the project's checkouts. Notes stay
  project-scoped, and a vanished selection falls back to the available home.
- On PR #100, the owner-scale Garden went from 180 creatures and 23 pages to
  103 creatures and 13 pages. Ten of 19 projects with a commit in the last
  seven days appeared on pages 1–3.
- The checkout is version 0.10.0-beta.0 and uses Node 22+ and pinned pnpm 10.32.1.
  CI checks Linux, macOS, and Windows, plus Linux TUI and pack smoke.
- npm `latest` is still the 0.9.4 published on 2026-06-10, which predates
  M1–M3 and project grouping. Publishing a new version is a release-owner
  decision.
- The GitHub App replaces Workbench publication. Migration 0003 retains garden URLs, admission and moderation.
- The shared garden is live at https://repogarden.clevercat.app, running #114, with one invited owner and the world mode open. On 2026-11-29 the hosted drill passed:
  - **Sign-in:** an existing personal installation filled the original garden URL.
  - **Signed-out view:** the public repository showed its name and link; the private one had a generated name and no link.
  - **Privacy:** the private repository's name, numeric ID and installation ID appeared in no public response. Stored state kept no repository name; it holds only the numeric repository and installation IDs, slot order and mood.
  - **Webhooks:** signed deliveries were verified through the proxy, and forged or unsigned ones were refused.
  - **Removal:** hide, GitHub deselection by webhook, disconnect (old link 404), and reconnect with the same creature identity all worked, and the state survived a restart.
- The website wears the owner-picked "Daylight diorama" style (#120, #121), live and verified on 2026-11-29. On every page a sunlit pixel landscape fills the width, with cream plates, Pixelify Sans headings and Atkinson Hyperlegible Next text and numbers, served from the site itself under OFL. The page opts out of forced dark recolouring. A fresh looks critic compared the build with the approved frames at 1280 and 360 px and passed all four.
- The garden-creature level-up has a review candidate with four website families
  and 384 seed-selected designs. The terminal keeps its local invaders. The
  hosted meadow still uses the previous art. The creature PR needs visual
  review before rollout.
- The npm prerelease is no longer needed for the shared garden.

## Single next action

Compare the built garden-creature scenes and contact sheet with the approved
proof before rolling out the website change. The hosted beta still awaits the
owner's repository choices on `/owner` and a second consenting demo owner.

## Definition of ON

An isolated first run at 80×24 and 100×32 groups six checkouts into two
creatures, restores Garden focus after Help, and shows one Workbench cue
with a direct read-only handoff to the selected checkout. The Workbench
follows the selection for branch, dirty state, latest commit, open, and
copy. Switching checkouts keeps project notes available. If a scan cannot
read a subtree, the Garden shows one warning and Help follows the path
mask setting. Injected permission failures keep that behavior covered on
hosts where the smoke cannot reproduce a denied read.

The product-level threshold remains the [Usable threshold](BACKLOG.md#usable)
for a fresh install, with providers off and no changes to scanned repositories.

## Blockers or waiting conditions

- Widening the invite beta waits on the owner naming a second demo owner. Organization repositories are out of scope until a recorded decision.
- Round two (#116, #117) is live and verified on the hosted site on 2026-11-29:
  - GitHub selection changes import immediately.
  - The owner sees every selected creature in one private scene, with live repository names.
  - Visitors see up to 50 creatures per garden.
  - New public creatures join today's meadow right away.
  - No private repository name, full name or ID appeared in any public garden or meadow response.

- M4 needs the owner's subtraction decisions.
- Issue #64 needs the owner to enable private vulnerability reporting or
  publish a private security contact.

## Receipts

- [Reality roadmap and M3 acceptance](BACKLOG.md#m3--one-repository-resume-loop-is-obvious)
- [Project identity decision](docs/AGENT-DECISIONS.md#2026-11-28--one-creature-per-project)
- [Linux TUI smoke](scripts/tui-smoke.sh)
