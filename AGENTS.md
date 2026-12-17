# RepoGarden — agent operating guide

<!-- shipboard-agent-fleet:core:v1:start -->
## Portfolio operating contract

Use Nova's objective to identify the deliverables and observable acceptance
criteria. Questions, reviews and diagnoses stay read-only unless Nova requests
a change. Treat complexity reduction as part of solving the problem.

Carry authorized work through verification. Diagnose failures, fix their cause
in scope and recheck. Preserve unrelated work, give parallel workers disjoint
ownership and resume from durable state after interruptions. Use notifications
for pending work. Finish when verified, Nova redirects or pauses, or safe options
are exhausted. Time of day never decides. Report the result with evidence or
the blocker and smallest missing input. Persistence never expands authority.

File with `file-pr`. Never create a draft pull request. Use `babysit-pr` for
follow-through. In Nova-owned repos, Nova's D-0077 supersedes older owner-merge
wording. Agents merge their own PRs through `safe-merge.sh` once the gate is
clean. Only the parent merges for waves and delegated children. Respect newer
holds and branch protections. Leave merges that directly deploy to production
or the public to Nova. Elsewhere follow the repository owner's authorization.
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
