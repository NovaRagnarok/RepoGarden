import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import { appendEvent, atomicWriteFile } from "./events";
import type { ProjectMemory } from "./memory-types";
import type { CheckoutAlias, ProjectHome } from "./scanner-types";

export type { ProjectMemory } from "./memory-types";

const memoryDir = (): string => join(homedir(), ".repogarden", "projects");

const filePath = (id: string): string => join(memoryDir(), `${id}.json`);

const registryPath = (): string => join(homedir(), ".repogarden", "project-homes.json");
const projectIdPattern = /^project-[a-f0-9]{32}$/;

interface StoredProjectHome extends ProjectHome {
  activeNote?: string;
}

const isCheckoutAlias = (value: unknown): value is CheckoutAlias => {
  if (!value || typeof value !== "object") return false;
  const alias = value as Partial<CheckoutAlias>;
  return typeof alias.id === "string" && alias.id.length > 0 &&
    !/[\\/]/.test(alias.id) && alias.id !== "." && alias.id !== ".." &&
    typeof alias.path === "string" && isAbsolute(alias.path);
};

export const loadProjectHomes = (): Record<string, StoredProjectHome> => {
  try {
    const values: Record<string, StoredProjectHome> = JSON.parse(readFileSync(registryPath(), "utf8"));
    return Object.fromEntries(Object.entries(values).filter(([id, value]) =>
      projectIdPattern.test(id) && value?.identity?.id === id &&
      typeof value.identity.key === "string" && typeof value.identity.label === "string" &&
      isCheckoutAlias(value.home) && Array.isArray(value.aliases) && value.aliases.every(isCheckoutAlias)
    ));
  } catch {
    return {};
  }
};

export const loadProjectHome = (id: string): StoredProjectHome | undefined =>
  projectIdPattern.test(id) ? loadProjectHomes()[id] : undefined;

export const saveProjectHomes = (homes: Record<string, StoredProjectHome>): boolean =>
  atomicWriteFile(registryPath(), JSON.stringify(homes));

export const selectProjectNote = (id: string, noteId: string): boolean => {
  const homes = loadProjectHomes();
  const home = homes[id];
  if (!home) return false;
  if (home.activeNote === noteId) return true;
  return saveProjectHomes({ ...homes, [id]: { ...home, activeNote: noteId } });
};

export const loadCheckoutMemory = (id: string): ProjectMemory => {
  try {
    const path = filePath(id);
    if (!existsSync(path)) return {};
    const raw = readFileSync(path, "utf8");
    const parsed = JSON.parse(raw) as Partial<ProjectMemory>;
    const gardenPlacement =
      parsed.gardenPlacement &&
      Number.isFinite(parsed.gardenPlacement.offsetX) &&
      Number.isFinite(parsed.gardenPlacement.offsetY)
        ? {
            offsetX: Math.round(parsed.gardenPlacement.offsetX),
            offsetY: Math.round(parsed.gardenPlacement.offsetY)
          }
        : undefined;
    return {
      currentBlocker: typeof parsed.currentBlocker === "string" ? parsed.currentBlocker : undefined,
      noteToFutureSelf: typeof parsed.noteToFutureSelf === "string" ? parsed.noteToFutureSelf : undefined,
      lastVisitedAt: typeof parsed.lastVisitedAt === "string" ? parsed.lastVisitedAt : undefined,
      hidden: typeof parsed.hidden === "boolean" ? parsed.hidden : undefined,
      gardenPlacement
    };
  } catch {
    return {};
  }
};

export const loadMemory = (id: string): ProjectMemory =>
  loadCheckoutMemory(loadProjectHome(id)?.home.id ?? id);

/**
 * Persist memory for a repo. When `repoName` is provided the function reads
 * the prior memory from disk before overwriting so it can diff the
 * `currentBlocker` field and emit the appropriate journal event:
 *   - empty → nonempty  → blocker-added
 *   - nonempty → empty  → blocker-cleared
 *   - both nonempty, changed → no emit (avoids typo-edit spam)
 *   - no change → no emit
 */
export const saveMemory = (id: string, memory: ProjectMemory, repoName = ""): boolean => {
  id = loadProjectHome(id)?.home.id ?? id;

  // Read prior state from disk so call sites don't need to thread it through.
  const prev = loadCheckoutMemory(id);

  if (!atomicWriteFile(filePath(id), JSON.stringify(memory, null, 2))) return false;

  // Only emit blocker events when a repoName was provided (so internal
  // housekeeping calls like touchMemory stay silent).
  if (repoName) {
    const prevBlocker = prev.currentBlocker?.trim() ?? "";
    const nextBlocker = memory.currentBlocker?.trim() ?? "";
    const ts = new Date().toISOString();

    if (!prevBlocker && nextBlocker) {
      appendEvent({
        ts,
        repoId: id,
        repoName,
        kind: "blocker-added",
        payload: { firstLine: nextBlocker.split("\n")[0].slice(0, 200) },
      });
    } else if (prevBlocker && !nextBlocker) {
      appendEvent({
        ts,
        repoId: id,
        repoName,
        kind: "blocker-cleared",
        payload: { firstLine: prevBlocker.split("\n")[0].slice(0, 200) },
      });
    }
    // both nonempty but changed → no emit (avoids typo spam)
    // both empty → no emit
  }
  return true;
};

export const touchMemory = (id: string, current: ProjectMemory): ProjectMemory => {
  const next: ProjectMemory = { ...current, lastVisitedAt: new Date().toISOString() };
  // touchMemory is a housekeeping call — no repoName, so no blocker events.
  saveMemory(id, next);
  return next;
};
