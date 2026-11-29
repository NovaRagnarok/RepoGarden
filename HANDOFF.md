# HANDOFF

Updated: 2026-11-29
Status: ACTIVE

## Outcome

Garden shows one creature per project. Enter resumes the checkout behind
the creature's activity. The Workbench names that checkout in the next
move and lets the user switch which checkout to open or copy.

The optional shared garden is built and merged (PRs #104–#110) and is
ready to deploy as an invite beta. Nothing is deployed yet, and ordinary
CLI sessions stay offline. No build run is active.

## Current state

- PR #100 landed project identity, sticky home, read-through notes and
  blockers, and per-subtree scan coverage. An unreadable subtree can retain
  its inventory while readable siblings update.
- Workbench's `[` and `]` move through the project's checkouts. Notes stay
  project-scoped, and a vanished selection falls back to the available home.
- On PR #100, the owner-scale Garden went from 180 creatures and 23 pages to
  103 creatures and 13 pages. Ten of 19 projects with a commit in the last
  seven days appeared on pages 1–3.
- The package is version 0.9.4 and uses Node 22+ and pinned pnpm 10.32.1.
  CI checks Linux, macOS, and Windows, plus Linux TUI and pack smoke.
- npm `latest` is still the 0.9.4 published on 2026-06-10, which predates
  M1–M3 and project grouping. Publishing a new version is a release-owner
  decision.
- The invite beta passed local integration against migrated D1. Two real browser sessions exchanged waves, both clients observed closure, and withdrawal and revocation survived a Worker and asset rollback. The packed CLI passed its offline, pairing, exact-byte publication and withdrawal checks.
- The local rehearsal covered 50 gardens, 500 creatures and 1,000 prior-day waves. The [operations runbook](worker/RUNBOOK.md#rollover-measurement) records timings and hosted capacity checks.

## Single next action

The release owner follows the [invite beta release checklist](worker/RUNBOOK.md#owner-release-checklist) to configure the service, run the removal drill and publish the approved npm beta.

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

- The invite beta waits on owner release actions: the Cloudflare account
  and origin, D1 and Worker provisioning, the GitHub OAuth app, service
  secrets, the hosted removal drill and an approved npm prerelease.

- M4 needs the owner's subtraction decisions.
- Issue #64 needs the owner to enable private vulnerability reporting or
  publish a private security contact.

## Receipts

- [Reality roadmap and M3 acceptance](BACKLOG.md#m3--one-repository-resume-loop-is-obvious)
- [Project identity decision](docs/AGENT-DECISIONS.md#2026-11-28--one-creature-per-project)
- [Linux TUI smoke](scripts/tui-smoke.sh)
