# RepoGarden — agent operating guide

<!-- shipboard-agent-fleet:core:v1:start -->
## Portfolio operating contract

Project rules may specialize these defaults without weakening them.
Identify the objective, deliverables and observable acceptance criteria.
Treat complexity reduction as part of solving the problem. Questions,
explanations, reviews, diagnoses and status requests stay read-only unless
an authorized requester also asks for a change.

Carry authorized work through verification. Diagnose failures, correct the
cause in scope and recheck. Preserve unrelated work. Assign disjoint scopes
before parallel workers start. Resume from durable state, use notifications
for waits and try safe alternatives. Never stop for time of day, session
length or presumed fatigue.

Honor pauses and redirects. Stop the affected step for a required decision,
missing permission, destructive expansion or unsafe conflict. Finish independent
work. Report verified outcomes or the exact blocker, evidence and input needed.

Use `file-pr` for authorized filing and `babysit-pr` for authorized follow-through.
Never create a draft pull request. Filing or monitoring alone grants no merge
or deploy rights. Confirm trusted owner authority outside the PR. Honor
explicit limits, active holds, required approvals and branch protections.
If authority is unclear, stop before merging.

Only the owner may merge a PR that automatically deploys to production or
the public, publishes a public preview or artifact, or triggers a public release.

In Nova-owned repos with verified D-0077 authority, apply these merge rules.

- D-0077 supersedes older owner-merge defaults. Standalone agents merge their
  own authorized PRs. Only the parent merges for waves and delegated work.
- Use `safe-merge.sh` only after applicable checks pass, CI policy permits any
  skips, Mira clears the current head and no review threads remain unresolved.

In all other cases follow the repository owner's policy.
<!-- shipboard-agent-fleet:core:v1:end -->

RepoGarden is a local-first pixel habitat where repositories become small,
deterministic creatures. The habitat is the product; the workbench is a utility
room, not the home screen.

## Product invariants

Terminal scans, paths, notes and repository contents stay local. When an owner connects GitHub on the website, the service reads selected repository metadata and stores identifiers, creature state and visibility preferences. Private repository names, descriptions and URLs are never stored or published. Tests use temporary homes. Scanned repositories are read-only.

- Optional GitHub discovery and provider usage are off by default and talk directly to their originating services.
- User notes, blockers, paths, commit subjects, branch names, dirty filenames,
  and diff previews can be private. Do not add telemetry or remote storage by
  default. The terminal app sends nothing. The hosted website may use the
  host's cookieless, aggregate page-view counts (Cloudflare Web Analytics). Do
  not add analytics that set cookies, track visitors across sites or record
  repository data.
- If the main surface starts reading like a project-management dashboard, the
  design is drifting. Prefer truthful visual state and one small resumption move.

## Source routing

- `BACKLOG.md` — canonical reality roadmap and milestone acceptance.
- `HANDOFF.md` — current state and single next action.
- `docs/AGENT-DECISIONS.md` — repository-local decision log.
- `docs/product-vision.md`, `docs/creature-system.md`, and `ARCHITECTURE.md` —
  product and architecture contracts.
- `CONTRIBUTING.md` — repository map and development workflow.
- `src/` — Ink TUI, scanner, local memory, usage, and GitHub integration.

## Working contract

- Follow the active milestone and subtraction register. Do not resurrect retired
  desktop/dashboard concepts without a recorded product decision.
- Preserve deterministic creature identity and truthful scan/memory state across
  partial reads, errors, and restart.
- Use the pinned Node/pnpm toolchain. Run focused tests while iterating, then
  `pnpm typecheck && pnpm test && pnpm build && git diff --check` for a complete
  change.
- Publishing npm packages, creating releases, changing security intake, and
  destructive cleanup of user state require explicit owner authority.
