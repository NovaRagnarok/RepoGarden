# HANDOFF

Updated: 2026-12-01
Status: ACTIVE (no level-up run active)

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
- The shared garden is live at https://repogarden.clevercat.app with the world mode open. On 2026-11-29 the hosted drill passed:
  - **Sign-in:** an existing personal installation filled the original garden URL.
  - **Signed-out view:** the public repository showed its name and link; the private one had a generated name and no link.
  - **Privacy:** the private repository's name, numeric ID and installation ID appeared in no public response. Stored state kept no repository name; it holds only the numeric repository and installation IDs, slot order and mood.
  - **Webhooks:** signed deliveries were verified through the proxy, and forged or unsigned ones were refused.
  - **Removal:** hide, GitHub deselection by webhook, disconnect (old link 404), and reconnect with the same creature identity all worked, and the state survived a restart.
- The website wears the owner-picked "Daylight diorama" style (#120, #121), live and verified on 2026-11-29. On every page a sunlit pixel landscape fills the width, with cream plates, Pixelify Sans headings and Atkinson Hyperlegible Next text and numbers, served from the site itself under OFL. The page opts out of forced dark recolouring. A fresh looks critic compared the build with the approved frames at 1280 and 360 px and passed all four.
- Website creatures are drawn from code and grow up (#136, #137, #138), live
  since 2026-12-01 at 1dddd87. Each public seed draws a mirrored pixel
  creature in one of four families (sprout, mochi, dewdrop, bloom) with seeded
  colours. It has four life stages (newborn, young, grown, elder), and each
  stage keeps the previous one as its core. The stage comes from a maturity
  score (age, commits, tags, contributors, stars and forks, read with the
  existing metadata permission) and never goes down. Owners see the lineage and
  a short moment when a creature grows. The README banner draws the same
  pixels. The v1 creature atlas is retired. Until a creature's first complete
  reading it shows the grown form. At deploy all 22 residents were still
  unread, and readings fill in over the next syncs (four repositories per
  sync). The terminal keeps its local invaders. No level-up run is active.
- Three additions are live since 2026-12-01 at c98a798. Owners can copy a
  README badge for any creature in their public garden (#142): a 96x96 PNG of
  its current form with its generated name, which goes blank when the creature
  leaves public view. The meadow's weather follows how many creatures are
  active, with snow in December (#143). Visitors can open "See growth stages" on
  a public garden (#144) to see the forms a creature has reached plus one dim
  silhouette of its next stage. Later forms stay hidden by owner decision.
- Sign-up is open to any personal GitHub account (#127), live and verified on
  2026-11-29. Invites no longer gate anything. A total-gardens cap (50 by
  default, operator `garden-cap` API) and the world mode switch are the brake.
  An operator account block hides that garden and disconnects it; the owner can
  still sign in to withdraw. The live cap reads back 50.
- Owners can show their garden in a GitHub README (#126), live and verified on
  2026-11-29. `/g/<garden-id>/banner.png` is a 640x96 PNG with up to eight
  public creatures at 2x. It links to the garden and carries no repository names.
  Hidden, missing, withdrawn, suspended and blocked gardens all get the same
  neutral image. `/owner` shows the Markdown with a copy button. GitHub's image
  proxy serves the same bytes.
- First-visit explanations are live (#129, #130), verified on 2026-11-29 after a
  blind first-time review of the site. The meadow says creatures are GitHub
  repositories. The signed-out "My garden" page sits in the landscape and says
  what RepoGarden reads before sign-in. Garden pages show "<name>'s garden".
  README banners show the garden's name and the site address. The GitHub
  README links to the meadow.
- A copy pass (#133) and a layout pass (#132) are live, verified on 2026-11-29.
  Public text on the website, README, GitHub Pages and terminal setup follows
  the copy-voice rules and matches the code. Plates, roster and banner spacing
  line up with the Daylight frames.
- Known limit: the Cloudflare zone rewrites the banner's `no-cache` to a
  four-hour browser cache, so a README can show a hidden creature for up to four
  hours. The edge still revalidates with the origin.
- The npm prerelease is no longer needed for the shared garden.

## Single next action

Put the garden banner on a GitHub profile or repository README, then watch for
the first outside garden. Review host memory, disk growth and midnight
rollover time before raising the cap above 50.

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

- Organization repositories are out of scope until a recorded decision.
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
