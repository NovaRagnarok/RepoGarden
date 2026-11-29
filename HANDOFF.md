# HANDOFF

Updated: 2026-11-29
Status: ACTIVE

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
- The GitHub App replaces Workbench publication. Migration 0003 retains garden URLs, admission and moderation. The hosted installation and removal drill is pending.

## Single next action

The release owner follows the [shared garden runbook](worker/RUNBOOK.md) to deploy the reviewed commit closed and verify Sprout from a signed-out browser.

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

- The invite beta waits on owner release actions: host and proxy provisioning, the GitHub OAuth app, service
  secrets, the hosted removal drill and an approved npm prerelease.

- M4 needs the owner's subtraction decisions.
- Issue #64 needs the owner to enable private vulnerability reporting or
  publish a private security contact.

## Receipts

- [Reality roadmap and M3 acceptance](BACKLOG.md#m3--one-repository-resume-loop-is-obvious)
- [Project identity decision](docs/AGENT-DECISIONS.md#2026-11-28--one-creature-per-project)
- [Linux TUI smoke](scripts/tui-smoke.sh)
