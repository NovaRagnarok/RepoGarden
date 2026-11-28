// Persistent scan cache for repo state between runs.
//
// Each entry pairs a `ScannedRepo` with the HEAD sha that produced it. On
// subsequent launches, if a repo's HEAD sha matches the cached entry the
// scanner emits the cached scan directly from phase 0 and skips phases 1-3
// entirely — bringing the second-launch experience close to instant.
//
// Cache invalidation:
//   - HEAD sha changed (new commit, branch switch, reset) → miss.
//   - Entry older than CACHE_MAX_AGE_MS → expired.
//   - Schema version bump → all entries dropped on read.
//
// Things that DON'T invalidate the cache (deliberately):
//   - Working-tree edits / staging changes. Dirty detection costs a git
//     status spawn and would defeat the cache. The 30s background ticker
//     and observer catch up dirty/ahead/behind shortly after launch.
//   - Remote-tracking ref movement (git fetch). Same trade-off.
//
// All I/O is silent: a failed read returns an empty map, a failed write
// just means the user loses cache benefit next run. Never crashes the scan.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { atomicWriteFile } from "./events";

import type { ScannedRepo } from "./scanner-types";

// Bumped to 2 when ScannedRepo gained sourceLines and fileCount — old
// entries lack those fields and would route mass calculation through the
// commitCount fallback, which makes high-churn / low-LOC repos render
// dramatically oversized until the cache catches up.
const CACHE_VERSION = 2;
const CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface ScanCacheEntry {
  /** HEAD sha at the time the scan was performed. Cache hit requires the
   *  caller's current HEAD sha to match this. */
  headSha?: string;
  scan: ScannedRepo;
  /** Epoch ms — used to expire stale entries. */
  cachedAt: number;
}

export type ScanCacheMap = Record<string, ScanCacheEntry>;

interface CacheFile {
  version: number;
  entries: ScanCacheMap;
}

/** Default cache file: `~/.repogarden/scan-cache.json`. Overridable via the
 *  `REPOGARDEN_SCAN_CACHE` env var — set it to an empty string to disable
 *  caching entirely (tests, CI, ephemeral environments). */
export const defaultCachePath = (): string => {
  const env = process.env.REPOGARDEN_SCAN_CACHE;
  if (env !== undefined) return env;
  return join(homedir(), ".repogarden", "scan-cache.json");
};

export const loadScanCache = (file: string = defaultCachePath()): ScanCacheMap => {
  if (!file) return {};
  try {
    if (!existsSync(file)) return {};
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<CacheFile>;
    if (parsed.version !== CACHE_VERSION) return {};
    if (!parsed.entries || typeof parsed.entries !== "object") return {};
    return Object.fromEntries(Object.entries(parsed.entries).filter(([path, entry]) =>
      isAbsolute(path) && entry?.scan?.path === path &&
      typeof entry.scan.id === "string" && typeof entry.scan.name === "string" &&
      Number.isFinite(entry.cachedAt)
    ));
  } catch {
    return {};
  }
};

export const saveScanCache = (
  entries: ScanCacheMap,
  file: string = defaultCachePath()
): void => {
  if (!file) return;
  const payload: CacheFile = { version: CACHE_VERSION, entries };
  atomicWriteFile(file, JSON.stringify(payload));
};

/** Look up a cached scan. Returns the cached `ScannedRepo` only when the
 *  HEAD sha matches AND the entry is fresh enough. `undefined` means caller
 *  should run a full inspection. */
export const lookupCachedScan = (
  cache: ScanCacheMap,
  path: string,
  headSha: string | undefined,
  now: number = Date.now(),
  projectId?: string
): ScannedRepo | undefined => {
  if (!headSha) return undefined;
  const entry = cache[path];
  if (!entry) return undefined;
  if (entry.headSha !== headSha) return undefined;
  if (entry.scan.project?.id !== projectId) return undefined;
  if (now - entry.cachedAt > CACHE_MAX_AGE_MS) return undefined;
  return entry.scan;
};

/** Build a fresh cache map from the scan that just ran. Only successful
 *  scans with a known `lastCommitSha` are recorded — empty/error states
 *  shouldn't poison the cache. Entries for repos not in this scan are
 *  dropped so the cache file doesn't grow unbounded across renamed roots. */
export const buildUpdatedCache = (
  scans: ScannedRepo[],
  now: number = Date.now()
): ScanCacheMap => {
  const next: ScanCacheMap = {};
  for (const scan of scans) {
    if (scan.scanError || (!scan.lastCommitSha && !scan.project)) continue;
    next[scan.path] = {
      headSha: scan.lastCommitSha,
      scan,
      cachedAt: now
    };
  }
  return next;
};

/** Reconcile membership and its cache together. Unseen retained entries
 * keep their original age so they are re-inspected when they become readable. */
export const reconcilePathInventory = (
  fresh: ScannedRepo[],
  previous: ReadonlyMap<string, ScannedRepo>,
  priorCache: ScanCacheMap,
  retainUnseen: (path: string) => boolean,
  reused: ReadonlySet<string>
): { repos: ScannedRepo[]; cache: ScanCacheMap } => {
  const prior = new Map(Object.values(priorCache).map(({ scan }) => [scan.path, scan]));
  for (const [path, scan] of previous) prior.set(path, scan);

  const repos = new Map<string, ScannedRepo>();
  const retained = new Set(reused);
  for (const scan of fresh) {
    const old = prior.get(scan.path);
    if (scan.scanError && old && old.project?.id === scan.project?.id) {
      repos.set(scan.path, old);
      retained.add(scan.path);
    } else {
      repos.set(scan.path, scan);
    }
  }
  for (const [path, scan] of prior) {
    if (!repos.has(path) && retainUnseen(path)) {
      repos.set(path, scan);
      retained.add(path);
    }
  }
  const scans = [...repos.values()];
  const cache = buildUpdatedCache(scans);
  for (const path of retained) {
    if (cache[path]) cache[path].cachedAt = priorCache[path]?.cachedAt ?? 0;
  }
  return { repos: scans, cache };
};
