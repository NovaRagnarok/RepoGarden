import { inspectRepo, inspectRepoLight, retainsUnseenCheckout } from "@/lib/scanner";
import type { ProjectCheckouts, ProjectHome, ScanCoverage, ScannedRepo } from "@/lib/scanner-types";
import {
  loadCheckoutMemory,
  loadProjectHomes,
  saveProjectHomes,
  type ProjectMemory,
} from "@/lib/memory";
import {
  appendEvent,
  loadEventsMeta,
  loadScanSnapshot,
  saveEventsMeta,
  saveScanSnapshot,
  type CheckoutSnapshot,
  type SnapEntry,
} from "@/lib/events";
import { inferVibe, type VibeResult } from "@/lib/vibe";

export interface RepoCreature {
  id: string;
  scan: ScannedRepo;
  memory: ProjectMemory;
  vibe: VibeResult;
  project?: ProjectCheckouts;
}

export const buildCreature = (scan: ScannedRepo, now: Date = new Date()): RepoCreature => {
  const memory = loadCheckoutMemory(scan.id);
  const vibe = inferVibe({ repo: scan, memory, now });
  return { id: scan.id, scan, memory, vibe };
};

const vibeOrder = { awake: 0, happy: 1, stuck: 2, sleepy: 3 } as const;

const compareVibes = (left: RepoCreature, right: RepoCreature): number =>
  vibeOrder[left.vibe.vibe] - vibeOrder[right.vibe.vibe];

const comparePaths = (left: ScannedRepo, right: ScannedRepo): number =>
  left.path < right.path ? -1 : left.path > right.path ? 1 : 0;

const compareHomes = (left: ScannedRepo, right: ScannedRepo): number =>
  Number(Boolean(right.isMainCheckout)) - Number(Boolean(left.isMainCheckout)) ||
  left.path.length - right.path.length || comparePaths(left, right);

const checkoutAlias = ({ id, path }: ScannedRepo) => ({ id, path });

const groupProject = (
  members: ScannedRepo[],
  prior: ProjectHome | undefined,
  now: Date
): RepoCreature => {
  const ordered = [...members].sort(compareHomes);
  const identity = ordered[0].project!;
  const home = prior?.home ?? checkoutAlias(ordered[0]);
  const availableHome = ordered.find((member) => member.path === home.path) ?? ordered[0];
  const aliases = new Map((prior?.aliases ?? [home]).map((alias) => [alias.path, alias]));
  for (const member of ordered) aliases.set(member.path, checkoutAlias(member));
  const ranked = ordered.map((member) => buildCreature(member, now)).sort((left, right) =>
    // A failed inspection carries no activity evidence.
    Number(Boolean(left.scan.scanError)) - Number(Boolean(right.scan.scanError)) ||
    compareVibes(left, right) ||
    (Date.parse(right.scan.lastCommitAt ?? "") || 0) - (Date.parse(left.scan.lastCommitAt ?? "") || 0) ||
    comparePaths(left.scan, right.scan)
  );
  const { scan: liveliest, vibe } = ranked[0];
  return {
    id: identity.id,
    scan: { ...liveliest, name: identity.label },
    memory: loadCheckoutMemory(home.id),
    vibe,
    project: { identity, home, aliases: [...aliases.values()], members: ordered, availableHome, liveliest },
  };
};

export const creatureMembers = (creatures: RepoCreature[]): ScannedRepo[] =>
  creatures.flatMap((creature) => creature.project?.members ?? [creature.scan]);

const BACKFILL_COMMIT_CAP = 20;

interface ReconcileOptions {
  preserveMissing?: boolean;
  coverage?: ScanCoverage[];
  maxDepth?: number;
}

const scanBaseline = (scan: ScannedRepo): CheckoutSnapshot => ({
  branch: scan.branch,
  latestCommitSha: scan.lastCommitSha,
});

const keepUnseen = (path: string, options: ReconcileOptions): boolean =>
  options.coverage
    ? retainsUnseenCheckout(path, options.coverage, options.maxDepth ?? 4)
    : options.preserveMissing === true;

/**
 * Diff the current creatures against the persisted scan snapshot and emit
 * journal events for new repos, vibe changes, branch switches, and new
 * commits. Also handles the one-time backfill on first run.
 *
 * Called at the end of `enrichScans` so it runs after every full scan.
 */
const reconcileWithSnapshot = (
  creatures: RepoCreature[],
  options: ReconcileOptions = {}
): void => {
  const now = new Date().toISOString();
  const meta = loadEventsMeta();
  const snapshot = loadScanSnapshot();

  const hasLegacyBaseline = Object.keys(snapshot).length > 0;
  if (!meta.seeded && !hasLegacyBaseline) {
    if (creatures.length === 0 || options.preserveMissing ||
        options.coverage?.some(({ failedSubtrees }) => failedSubtrees.length > 0)) return;

    const seeded: Record<string, SnapEntry> = {};
    for (const creature of creatures) {
      const { scan, id } = creature;
      const commits = (scan.recentCommits ?? []).slice(-BACKFILL_COMMIT_CAP);
      appendEvent({
        ts: commits.at(-1)?.committedAt ?? now,
        repoId: id,
        repoName: scan.name,
        kind: "repo-added",
        payload: { path: scan.path },
      });
      for (const commit of [...commits].reverse()) {
        appendEvent({
          ts: commit.committedAt ?? now,
          repoId: id,
          repoName: scan.name,
          kind: "commit",
          payload: { sha: commit.sha, shortSha: commit.shortSha, subject: commit.subject },
        });
      }
      seeded[id] = {
        vibe: creature.vibe.vibe,
        ...scanBaseline(scan),
        mood: creature.vibe.mood,
        ...(creature.project ? {
          members: Object.fromEntries(creature.project.members.filter((member) => !member.scanError)
            .map((member) => [member.path, scanBaseline(member)])),
        } : {}),
      };
    }
    saveScanSnapshot(seeded);
    saveEventsMeta({ seeded: true, seededAt: now });
    return;
  }

  // Normal reconcile: diff against snapshot.
  const nextSnap: Record<string, SnapEntry> = {};
  const representedPaths = new Set(creatureMembers(creatures).map(({ path }) => path));
  const migratedAliases = new Set<string>();
  // Confidence floor and per-repo cool-off for mood-changed events.
  // The cool-off prevents same-day mood flickers (a single push flipping a
  // repo proud→content→proud) from spamming the journal — mood signals
  // are noisier than vibe by design.
  const MOOD_EMIT_CONFIDENCE = 0.7;
  const MOOD_EMIT_COOLDOWN_MS = 24 * 60 * 60 * 1000;
  const nowMs = new Date(now).getTime();

  for (const creature of creatures) {
    const { scan, id, project } = creature;
    const aliasBaselines = new Map(project?.aliases.map((alias) => {
      migratedAliases.add(alias.id);
      return [alias.path, snapshot[alias.id]];
    }));
    const prev = snapshot[id] ?? [...aliasBaselines.values()].find(Boolean);
    const members = project ? { ...snapshot[id]?.members } : undefined;
    if (members) {
      for (const path of Object.keys(members)) {
        if (representedPaths.has(path) || !keepUnseen(path, options)) delete members[path];
      }
      for (const [path, old] of aliasBaselines) {
        if (old && !representedPaths.has(path) && keepUnseen(path, options)) {
          members[path] ??= { branch: old.branch, latestCommitSha: old.latestCommitSha };
        }
      }
    }
    let nextMoodAt: string | undefined;

    if (!prev) {
      // New repo — not seen before.
      appendEvent({
        ts: now,
        repoId: id,
        repoName: scan.name,
        kind: "repo-added",
        payload: { path: scan.path },
      });
    } else {
      // Vibe change
      if (prev.vibe !== creature.vibe.vibe) {
        appendEvent({
          ts: now,
          repoId: id,
          repoName: scan.name,
          kind: "vibe-changed",
          payload: { from: prev.vibe, to: creature.vibe.vibe, reason: creature.vibe.reason },
        });
      }

      // Mood change. Only emits when:
      //   - we have a previous mood to compare against (no event the first
      //     time a snapshot upgrade adds the field — that would otherwise
      //     light up the journal for every repo at once);
      //   - the mood actually differs;
      //   - the *current* mood is confident enough to be worth journaling;
      //   - the per-repo cool-off has elapsed since the last mood event.
      // Snapshot always tracks current mood; only `moodAt` is gated by
      // emission, so a flicker that gets suppressed is still "remembered".
      const currMood = creature.vibe.mood;
      const prevMood = prev.mood;
      const prevMoodAtMs = prev.moodAt ? new Date(prev.moodAt).getTime() : 0;
      const cooldownElapsed =
        !Number.isFinite(prevMoodAtMs) ||
        prevMoodAtMs === 0 ||
        nowMs - prevMoodAtMs >= MOOD_EMIT_COOLDOWN_MS;
      if (
        prevMood !== undefined &&
        prevMood !== currMood &&
        creature.vibe.confidence >= MOOD_EMIT_CONFIDENCE &&
        cooldownElapsed
      ) {
        appendEvent({
          ts: now,
          repoId: id,
          repoName: scan.name,
          kind: "mood-changed",
          payload: {
            from: prevMood,
            to: currMood,
            reason: creature.vibe.moodReason,
          },
        });
        nextMoodAt = now;
      } else {
        nextMoodAt = prev.moodAt;
      }
    }

    // An arriving checkout establishes its own baseline. Branch and HEAD
    // deltas always compare with that checkout, even when another drives the cue.
    const seenCommits = new Set(Object.values(snapshot[id]?.members ?? {})
      .map((member) => member.latestCommitSha));
    for (const member of project?.members ?? [scan]) {
      const old = project ? snapshot[id]?.members?.[member.path] ?? aliasBaselines.get(member.path) : prev;
      if (member.scanError) {
        if (members && old) members[member.path] = {
          branch: old.branch, latestCommitSha: old.latestCommitSha,
        };
        continue;
      }
      if (members) members[member.path] = scanBaseline(member);
      if (!old) continue;
      if (old.branch !== undefined && member.branch !== undefined && old.branch !== member.branch) {
        appendEvent({
          ts: now,
          repoId: id,
          repoName: scan.name,
          kind: "branch-switched",
          payload: { from: old.branch, to: member.branch, ...(project ? { path: member.path } : {}) },
        });
      }
      if (old.latestCommitSha === member.lastCommitSha) continue;

      const recent = member.recentCommits ?? [];
      const cutoff = recent.findIndex((commit) => commit.sha === old.latestCommitSha);
      const commits = cutoff < 0 ? recent : recent.slice(0, cutoff);
      for (const commit of [...commits].reverse()) {
        if (seenCommits.has(commit.sha)) continue;
        seenCommits.add(commit.sha);
        appendEvent({
          ts: commit.committedAt ?? now,
          repoId: id,
          repoName: scan.name,
          kind: "commit",
          payload: { sha: commit.sha, shortSha: commit.shortSha, subject: commit.subject },
        });
      }
    }

    nextSnap[id] = {
      vibe: creature.vibe.vibe,
      ...scanBaseline(scan),
      mood: creature.vibe.mood,
      moodAt: nextMoodAt,
      ...(members ? { members } : {}),
    };
  }

  for (const [id, entry] of Object.entries(snapshot)) {
    if (id in nextSnap || migratedAliases.has(id)) continue;
    if (entry.members) {
      const survivors = Object.entries(entry.members).filter(([path]) =>
        !representedPaths.has(path) && keepUnseen(path, options)
      );
      if (survivors.length > 0) nextSnap[id] = { ...entry, members: Object.fromEntries(survivors) };
    } else if (options.preserveMissing || options.coverage?.some(({ failedSubtrees }) => failedSubtrees.length)) {
      // A legacy snapshot without a path cannot prove absence on its own.
      nextSnap[id] = entry;
    }
  }

  saveScanSnapshot(nextSnap);
  if (!meta.seeded) saveEventsMeta({ seeded: true, seededAt: now });
};

/**
 * Light background refresh — for every creature, run the cheap probe
 * (`inspectRepoLight`). If HEAD moved since the last full scan, fall back
 * to a single-repo `inspectRepo` and re-run `enrichScans` over the full
 * list so the journal events store stays accurate. Otherwise shallow-
 * merge ahead/behind/dirty/branch into the existing scan and rebuild the
 * creature locally (no snapshot reconcile — nothing of journal-interest
 * changed).
 *
 * Returns the next creature list. Identity-stable when nothing changed:
 * callers can compare reference equality to skip a setState.
 */
export interface CreatureRefreshDependencies {
  inspectRepo: typeof inspectRepo;
  inspectRepoLight: typeof inspectRepoLight;
}

const defaultCreatureRefreshDependencies: CreatureRefreshDependencies = {
  inspectRepo,
  inspectRepoLight,
};

/**
 * Incremental refreshes may retain a prior committed baseline when inspection
 * returns an incomplete shape without an explicit error. A repository that
 * was already empty is still valid without a SHA; only losing a previously
 * known HEAD is treated as non-authoritative until a complete scan or a later
 * successful incremental inspection provides a commit again.
 */
const canReplaceIncrementalBaseline = (
  prior: ScannedRepo,
  fresh: ScannedRepo
): boolean => !fresh.scanError && !(prior.lastCommitSha && !fresh.lastCommitSha);

export const refreshCreaturesLight = (
  creatures: RepoCreature[],
  dependencies: CreatureRefreshDependencies = defaultCreatureRefreshDependencies
): RepoCreature[] => {
  let changed = false;
  const scans = creatureMembers(creatures).map((prior) => {
    const probe = dependencies.inspectRepoLight(prior.path);
    if (!probe) return prior;
    if (probe.headSha && probe.headSha !== prior.lastCommitSha) {
      const fresh = dependencies.inspectRepo(prior.path, { prior });
      if (!canReplaceIncrementalBaseline(prior, fresh)) return prior;
      changed = true;
      return keepGitHubMetadata(prior, fresh);
    }
    const branch = probe.branch ?? prior.branch;
    if (prior.isDirty === probe.isDirty && prior.ahead === probe.ahead &&
        prior.behind === probe.behind && prior.branch === branch) return prior;
    changed = true;
    return { ...prior, branch, ahead: probe.ahead, behind: probe.behind, isDirty: probe.isDirty };
  });
  return changed ? enrichScans(scans, { preserveMissing: true }) : creatures;
};

const keepGitHubMetadata = (prior: ScannedRepo, fresh: ScannedRepo): ScannedRepo =>
  prior.remote?.fullName === fresh.remote?.fullName ? { ...fresh, github: prior.github } : fresh;

export interface EnrichScansOptions extends ReconcileOptions {
  /** Streamed or scoped render/export scans skip persistence and journal events. */
  reconcile?: boolean;
}

/**
 * Re-inspect a single creature's repo and rebuild the full creature list
 * with its updated scan in place. Used by the background observer so a
 * changed HEAD is reflected without paying for a full directory walk.
 * `enrichScans` reconciles against the snapshot so any new commits flow
 * into the journal naturally. Because this is an incremental refresh rather
 * than a complete root inventory, absent snapshot entries are preserved.
 *
 * Returns the original list when the id is unknown or the incremental
 * inspection fails; only a successful inspection may replace the baseline.
 */
export const refreshOneCreature = (
  creatures: RepoCreature[],
  id: string,
  dependencies: Pick<CreatureRefreshDependencies, "inspectRepo"> =
    defaultCreatureRefreshDependencies
): RepoCreature[] => {
  const scans = creatureMembers(creatures);
  const index = scans.findIndex((scan) => scan.path === id || scan.id === id);
  const selected = index === -1 ? creatures.find((creature) => creature.id === id) : undefined;
  const target = selected ? scans.findIndex((scan) => scan.path === selected.scan.path) : index;
  if (target === -1) return creatures;
  const prior = scans[target];
  const inspected = dependencies.inspectRepo(prior.path, { prior });
  if (!canReplaceIncrementalBaseline(prior, inspected)) return creatures;
  scans[target] = keepGitHubMetadata(prior, inspected);
  return enrichScans(scans, { preserveMissing: true });
};

/**
 * Add a repository surfaced by the scan-root observer to the current
 * creature registry. A discovery callback proves that `path` is new, but it
 * does not prove that the in-memory registry contains every configured root,
 * so snapshot entries absent from the registry must be retained.
 *
 * Returns the original list when the path is already tracked or cannot be
 * inspected as a repository.
 */
export const addDiscoveredCreature = (
  creatures: RepoCreature[],
  path: string
): RepoCreature[] => {
  const scans = creatureMembers(creatures);
  if (scans.some((scan) => scan.path === path)) return creatures;

  const fresh = inspectRepo(path);
  if (fresh.scanError) return creatures;
  return enrichScans([...scans, fresh], { preserveMissing: true });
};

/** Streaming frames add fresh evidence without establishing absence. */
export const mergePartialCreatureInventory = (
  previous: RepoCreature[],
  refreshed: ScannedRepo[]
): RepoCreature[] => {
  const merged = new Map(creatureMembers(previous).map((scan) => [scan.path, scan]));
  for (const scan of refreshed) {
    const prior = merged.get(scan.path);
    // Before a legacy cache row has an identity, prefer the fresh grouping.
    // Never degrade an existing identical project's visible evidence on error.
    if (!scan.scanError || !prior || prior.project?.id !== scan.project?.id) merged.set(scan.path, scan);
  }
  return enrichScans([...merged.values()], { reconcile: false });
};

export const enrichScans = (
  scans: ScannedRepo[],
  options: EnrichScansOptions = {}
): RepoCreature[] => {
  const { reconcile = true } = options;
  const now = new Date();
  const groups = new Map<string, ScannedRepo[]>();
  for (const scan of scans) {
    const id = scan.project?.id ?? scan.id;
    const group = groups.get(id);
    if (group) group.push(scan);
    else groups.set(id, [scan]);
  }
  const homes = groups.size > 0 ? loadProjectHomes() : {};
  let changedHomes = false;
  const creatures = [...groups.values()].map((members) => {
    const identity = members[0].project;
    if (!identity) return buildCreature(members[0], now);
    const prior = homes[identity.id];
    const creature = groupProject(members, prior, now);
    const { home, aliases } = creature.project!;
    if (reconcile && (!prior || aliases.length !== prior.aliases.length)) {
      homes[identity.id] = { ...prior, identity, home, aliases };
      changedHomes = true;
    }
    return creature;
  }).sort((left, right) =>
    compareVibes(left, right) || left.scan.name.localeCompare(right.scan.name) ||
    left.id.localeCompare(right.id)
  );

  if (changedHomes) saveProjectHomes(homes);
  if (reconcile) reconcileWithSnapshot(creatures, options);
  return creatures;
};
