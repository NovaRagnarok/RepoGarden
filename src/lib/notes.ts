import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import { appendEvent } from "./events";
import { loadCheckoutMemory, loadProjectHome, saveMemory, selectProjectNote } from "./memory";
import type { ProjectHome } from "./scanner-types";

const INDEX_VERSION = 1;
const MAX_NOTE_NAME_LENGTH = 80;
const SAFE_NOTE_ID = /^[A-Za-z0-9_-]+$/;
const RECOVERED_NOTE_TIMESTAMP = "1970-01-01T00:00:00.000Z";

export interface NoteMeta {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface NoteIndex {
  version: number;
  active: string;
  order: string[];
  notes: Record<string, NoteMeta>;
}

export interface NotesState {
  index: NoteIndex;
  bodies: Record<string, string>;
  project?: ProjectNoteSources;
}

interface ProjectNoteSources {
  home: ProjectHome;
  stores: Record<string, NotesState>;
  targets: Record<string, { source: string; label: string; note: string; suffix: string }>;
}

const MEMORY_BLOCKER = "memory:blocker";
const MEMORY_FUTURE = "memory:future";
const projectedId = (source: string, note: string): string => JSON.stringify([source, note]);

export type NoteSaveOutcome = "durable" | "partial" | "failed" | "no-op";

export interface NoteSaveResult {
  outcome: NoteSaveOutcome;
  state: NotesState;
}

const projectDir = (id: string): string => join(homedir(), ".repogarden", "projects", id);
const notesDir = (id: string): string => join(projectDir(id), "notes");
const indexPath = (id: string): string => join(projectDir(id), "notes.json");
const isSafeNoteId = (id: string): boolean => SAFE_NOTE_ID.test(id);

const notePath = (creatureId: string, noteId: string): string => {
  if (!isSafeNoteId(noteId)) {
    throw new Error(`unsafe note id: ${noteId}`);
  }
  return join(notesDir(creatureId), `${noteId}.md`);
};

export const getNotePath = (creatureId: string, noteId: string): string => {
  const home = loadProjectHome(creatureId);
  if (!home || isSafeNoteId(noteId)) return notePath(home?.home.id ?? creatureId, noteId);
  const decoded: unknown = JSON.parse(noteId);
  if (!Array.isArray(decoded) || decoded.length !== 2 ||
      !home.aliases.some(({ id }) => id === decoded[0]) || typeof decoded[1] !== "string") {
    throw new Error("unknown project note");
  }
  return notePath(decoded[0] as string, decoded[1]);
};

export const getNotesDir = (creatureId: string): string => notesDir(loadProjectHome(creatureId)?.home.id ?? creatureId);

const ensureDir = (path: string): void => {
  try {
    mkdirSync(path, { recursive: true });
  } catch {
    // best-effort; downstream writes will surface failures.
  }
};

const now = (): string => new Date().toISOString();

let idCounter = 0;
const newId = (): string => {
  idCounter = (idCounter + 1) % 1_000_000;
  const random = Math.random().toString(36).slice(2, 8);
  return `n_${Date.now().toString(36)}_${idCounter.toString(36)}_${random}`;
};

const isIsoishString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

/**
 * Normalize user-facing note names before they hit the index. This keeps tabs,
 * the palette, and JSON index diffs readable even when a user pastes newlines
 * or control characters into a name prompt.
 */
export const sanitizeNoteName = (name: string, fallback = "scratch"): string => {
  const normalized = name
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const base = normalized || fallback;
  return base.length > MAX_NOTE_NAME_LENGTH
    ? `${base.slice(0, MAX_NOTE_NAME_LENGTH - 1)}…`
    : base;
};

const normalizeBodyText = (body: string): string =>
  body.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

const namesEqual = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

const uniqueNoteName = (
  state: NotesState,
  desired: string,
  excludeId?: string,
  reserved: string[] = []
): string => {
  const used = new Set(
    state.index.order
      .filter((id) => id !== excludeId)
      .map((id) => state.index.notes[id]?.name)
      .filter((name): name is string => typeof name === "string")
      .concat(reserved)
      .map((name) => name.trim().toLowerCase())
  );

  const clean = sanitizeNoteName(desired);
  if (!used.has(clean.trim().toLowerCase())) return clean;

  for (let suffix = 2; suffix < 1000; suffix++) {
    const suffixText = ` ${suffix}`;
    const room = MAX_NOTE_NAME_LENGTH - suffixText.length;
    const candidate = `${clean.slice(0, Math.max(1, room))}${suffixText}`;
    if (!used.has(candidate.trim().toLowerCase())) return candidate;
  }

  return `${newId().slice(0, 12)}`;
};

const atomicWriteFile = (path: string, contents: string): boolean => {
  ensureDir(dirname(path));
  const tmp = `${path}.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2)}.tmp`;
  try {
    writeFileSync(tmp, contents, "utf8");
    renameSync(tmp, path);
    return true;
  } catch {
    try {
      unlinkSync(tmp);
    } catch {
      // tmp may not exist.
    }
    return false;
  }
};

const normalizeMeta = (id: string, raw: unknown): NoteMeta | null => {
  if (!raw || typeof raw !== "object") return null;
  const meta = raw as Partial<NoteMeta>;
  return {
    id,
    name: sanitizeNoteName(typeof meta.name === "string" ? meta.name : id, id),
    createdAt: isIsoishString(meta.createdAt)
      ? meta.createdAt
      : RECOVERED_NOTE_TIMESTAMP,
    updatedAt: isIsoishString(meta.updatedAt)
      ? meta.updatedAt
      : RECOVERED_NOTE_TIMESTAMP,
  };
};

type NoteIndexReadResult =
  | { kind: "missing" }
  | { kind: "invalid" }
  | { kind: "unsupported" }
  | { kind: "valid"; index: NoteIndex };

const readIndexFromDisk = (creatureId: string): NoteIndexReadResult => {
  const path = indexPath(creatureId);
  if (!existsSync(path)) return { kind: "missing" };
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { kind: "invalid" };
    }
    const parsed = raw as Partial<NoteIndex>;
    if (parsed.version !== undefined && parsed.version !== INDEX_VERSION) {
      return { kind: "unsupported" };
    }
    if (parsed.version !== INDEX_VERSION) return { kind: "invalid" };
    if (!parsed.notes || typeof parsed.notes !== "object") return { kind: "invalid" };
    if (!Array.isArray(parsed.order)) return { kind: "invalid" };

    const notes: Record<string, NoteMeta> = {};
    const order: string[] = [];
    const seen = new Set<string>();
    for (const rawId of parsed.order) {
      if (typeof rawId !== "string" || !isSafeNoteId(rawId) || seen.has(rawId)) continue;
      const meta = normalizeMeta(rawId, parsed.notes[rawId]);
      if (!meta) continue;
      seen.add(rawId);
      order.push(rawId);
      notes[rawId] = meta;
    }

    if (order.length === 0) return { kind: "invalid" };
    const active =
      typeof parsed.active === "string" && notes[parsed.active]
        ? parsed.active
        : order[0];

    return {
      kind: "valid",
      index: { version: INDEX_VERSION, active, order, notes },
    };
  } catch {
    return { kind: "invalid" };
  }
};

const writeIndexToDisk = (creatureId: string, index: NoteIndex): boolean => {
  if (readIndexFromDisk(creatureId).kind === "unsupported") return false;
  return atomicWriteFile(indexPath(creatureId), JSON.stringify(index, null, 2));
};

const readBody = (creatureId: string, noteId: string): string => {
  const path = notePath(creatureId, noteId);
  if (!existsSync(path)) return "";
  try {
    return normalizeBodyText(readFileSync(path, "utf8"));
  } catch {
    return "";
  }
};

const writeBody = (creatureId: string, noteId: string, body: string): boolean =>
  atomicWriteFile(notePath(creatureId, noteId), normalizeBodyText(body));

const deleteBody = (creatureId: string, noteId: string): void => {
  try {
    unlinkSync(notePath(creatureId, noteId));
  } catch {
    // file may not exist; treat as already gone.
  }
};

interface MaterializedNote {
  meta: NoteMeta;
  body: string;
}

/**
 * Recover only ordinary, directly-contained `<safe-id>.md` files. Directory
 * entries, symlinks, nested paths, non-Markdown files, and unsafe ids are not
 * followed. Lexical id order plus fixed fallback metadata keeps recovery
 * deterministic even when the index cannot contribute any trusted metadata.
 */
const recoverNoteBodies = (creatureId: string): MaterializedNote[] => {
  let entries;
  try {
    const directory = statSync(notesDir(creatureId));
    if (!directory.isDirectory()) return [];
    entries = readdirSync(notesDir(creatureId), { withFileTypes: true });
  } catch {
    return [];
  }

  const recovered: MaterializedNote[] = [];
  const filenames = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));

  for (const filename of filenames) {
    const id = filename.slice(0, -3);
    if (!isSafeNoteId(id)) continue;
    try {
      const body = normalizeBodyText(readFileSync(notePath(creatureId, id), "utf8"));
      recovered.push({
        meta: {
          id,
          name: sanitizeNoteName(id, "recovered note"),
          createdAt: RECOVERED_NOTE_TIMESTAMP,
          updatedAt: RECOVERED_NOTE_TIMESTAMP,
        },
        body,
      });
    } catch {
      // An entry may disappear or become unreadable between listing and read.
    }
  }
  return recovered;
};

const buildFreshScratch = (creatureId: string, persist = true): MaterializedNote => {
  const id = newId();
  const stamp = now();
  const meta: NoteMeta = { id, name: "scratch", createdAt: stamp, updatedAt: stamp };
  if (persist) writeBody(creatureId, id, "");
  return { meta, body: "" };
};

const buildUnsupportedIndexPlaceholder = (): MaterializedNote => ({
  meta: {
    id: "unsupported_index",
    name: "unsupported notes index",
    createdAt: RECOVERED_NOTE_TIMESTAMP,
    updatedAt: RECOVERED_NOTE_TIMESTAMP,
  },
  body: "",
});

/**
 * Build a notes state for a creature, migrating from legacy ProjectMemory
 * (currentBlocker / noteToFutureSelf) on first access.
 */
const loadCheckoutNotes = (
  creatureId: string,
  { scratch = true, seedLegacy = true } = {}
): NotesState => {
  const indexRead = readIndexFromDisk(creatureId);

  if (indexRead.kind !== "valid") {
    const legacy = seedLegacy ? loadCheckoutMemory(creatureId) : {};
    const recovered = recoverNoteBodies(creatureId);
    const seeded: MaterializedNote[] = [...recovered];
    const stamp = now();

    const canSeed = indexRead.kind !== "unsupported" && recovered.length === 0;
    const blocker = legacy.currentBlocker?.trim();
    if (blocker && canSeed) {
      const id = newId();
      const body = normalizeBodyText(legacy.currentBlocker ?? "");
      writeBody(creatureId, id, body);
      seeded.push({
        meta: { id, name: "blocker", createdAt: stamp, updatedAt: stamp },
        body,
      });
    }

    const future = legacy.noteToFutureSelf?.trim();
    if (future && canSeed) {
      const id = newId();
      const body = normalizeBodyText(legacy.noteToFutureSelf ?? "");
      writeBody(creatureId, id, body);
      seeded.push({
        meta: { id, name: "note to future self", createdAt: stamp, updatedAt: stamp },
        body,
      });
    }

    if (seeded.length === 0 && scratch) {
      seeded.push(
        indexRead.kind === "unsupported"
          ? buildUnsupportedIndexPlaceholder()
          : buildFreshScratch(creatureId)
      );
    }

    const index: NoteIndex = {
      version: INDEX_VERSION,
      active: seeded[0]?.meta.id ?? "",
      order: seeded.map((n) => n.meta.id),
      notes: Object.fromEntries(seeded.map((n) => [n.meta.id, n.meta])),
    };
    if (indexRead.kind !== "unsupported" && seeded.length > 0) {
      writeIndexToDisk(creatureId, index);
    }
    const bodies = Object.fromEntries(seeded.map((n) => [n.meta.id, n.body]));
    return { index, bodies };
  }

  const existing = indexRead.index;

  // Reconcile against disk: a note in the index whose body file is missing
  // has been deleted out-of-band; drop it. If everything is gone, recreate
  // a scratch note so the editor never opens to an empty state.
  const survivingOrder: string[] = [];
  const survivingNotes: Record<string, NoteMeta> = {};
  const bodies: Record<string, string> = {};
  for (const id of existing.order) {
    if (existsSync(notePath(creatureId, id))) {
      survivingOrder.push(id);
      survivingNotes[id] = existing.notes[id];
      bodies[id] = readBody(creatureId, id);
    }
  }

  if (survivingOrder.length === 0 && scratch) {
    const fresh = buildFreshScratch(creatureId);
    survivingOrder.push(fresh.meta.id);
    survivingNotes[fresh.meta.id] = fresh.meta;
    bodies[fresh.meta.id] = fresh.body;
  }

  const active =
    existing.active && survivingNotes[existing.active] ? existing.active : survivingOrder[0] ?? "";

  const reconciled: NoteIndex = {
    version: INDEX_VERSION,
    active,
    order: survivingOrder,
    notes: survivingNotes,
  };

  if (
    reconciled.order.length !== existing.order.length ||
    reconciled.active !== existing.active ||
    reconciled.order.some((id) => reconciled.notes[id]?.name !== existing.notes[id]?.name)
  ) {
    writeIndexToDisk(creatureId, reconciled);
  }

  return { index: reconciled, bodies };
};

const loadProjectNoteSources = (home: ProjectHome): Record<string, NotesState> =>
  Object.fromEntries(home.aliases.map(({ id }) => [
    id, loadCheckoutNotes(id, { scratch: id === home.home.id, seedLegacy: false }),
  ]));

const projectNotes = (
  home: ProjectHome,
  stores: Record<string, NotesState>,
  active?: string
): NotesState => {
  const targets: ProjectNoteSources["targets"] = {};
  const notes: Record<string, NoteMeta> = {};
  const bodies: Record<string, string> = {};
  const order: string[] = [];
  const checkoutNames = home.aliases.map(({ path }) => basename(path));
  const counts = new Map<string, number>();
  for (const name of checkoutNames) counts.set(name, (counts.get(name) ?? 0) + 1);
  const labelOrdinals = new Map<string, number>();
  for (const [position, { id }] of home.aliases.entries()) {
    const store = stores[id];
    if (!store) continue;
    const label = checkoutNames[position];
    const ordinal = (labelOrdinals.get(label) ?? 0) + 1;
    labelOrdinals.set(label, ordinal);
    const suffix = id === home.home.id ? ""
      : ` (${label}${(counts.get(label) ?? 0) > 1 ? ` ${ordinal}` : ""})`;
    const add = (meta: NoteMeta, body: string) => {
      const key = projectedId(id, meta.id);
      if (targets[key]) return;
      targets[key] = { source: id, label, note: meta.id, suffix };
      notes[key] = { ...meta, id: key, name: meta.name + suffix };
      bodies[key] = body;
      order.push(key);
    };
    for (const note of store.index.order) add(store.index.notes[note], store.bodies[note] ?? "");

    // A standalone memory field remains in its original source file. Give
    // the editor a row for it when there is no existing note to mirror.
    const legacy = loadCheckoutMemory(id);
    const addMemory = (noteId: string, name: string, body: string | undefined) => {
      if (!body?.trim() || store.index.order.some((note) =>
        namesEqual(store.index.notes[note].name, name))) return;
      add({ id: noteId, name, createdAt: RECOVERED_NOTE_TIMESTAMP, updatedAt: RECOVERED_NOTE_TIMESTAMP }, body);
    };
    addMemory(MEMORY_BLOCKER, "blocker", legacy.currentBlocker);
    addMemory(MEMORY_FUTURE, "note to future self", legacy.noteToFutureSelf);
  }

  const homeActive = projectedId(home.home.id, stores[home.home.id]?.index.active ?? "");
  return {
    index: { version: INDEX_VERSION, active: active && targets[active] ? active
      : targets[homeActive] ? homeActive : order[0] ?? "", order, notes },
    bodies,
    project: { home, stores, targets },
  };
};

export const loadNotes = (creatureId: string): NotesState => {
  const home = loadProjectHome(creatureId);
  return home ? projectNotes(home, loadProjectNoteSources(home), home.activeNote)
    : loadCheckoutNotes(creatureId);
};

const replaceNoteSource = (
  state: NotesState,
  source: string,
  checkout: NotesState,
  active = state.index.active
): NotesState => {
  const { home, stores } = state.project!;
  return projectNotes(home, { ...stores, [source]: checkout }, active);
};

const legacyMemoryField = (id: string): "currentBlocker" | "noteToFutureSelf" | undefined =>
  id === MEMORY_BLOCKER ? "currentBlocker" : id === MEMORY_FUTURE ? "noteToFutureSelf" : undefined;

const reservedMemoryNames = (state: NotesState, source: string): string[] =>
  Object.entries(state.project?.targets ?? {}).flatMap(([key, target]) => {
    if (target.source !== source || !legacyMemoryField(target.note)) return [];
    return [state.index.notes[key].name.slice(0, state.index.notes[key].name.length - target.suffix.length)];
  });

const syncSourceBlocker = (
  source: string,
  before: NotesState,
  after: NotesState,
  repoName: string
): boolean => {
  const previous = deriveBlockerFromNotes(before);
  const next = deriveBlockerFromNotes(after);
  if (previous === next) return true;
  return saveMemory(source, { ...loadCheckoutMemory(source), currentBlocker: next }, repoName);
};

export const saveNoteBody = (
  creatureId: string,
  state: NotesState,
  noteId: string,
  body: string,
  repoName = ""
): NoteSaveResult => {
  if (state.project) {
    const target = state.project.targets[noteId];
    if (!target) return { outcome: "failed", state };
    const { source, note } = target;
    const checkout = state.project.stores[source];
    const sourceName = repoName ? target.label : "";
    const field = legacyMemoryField(note);
    if (field) {
      const memory = loadCheckoutMemory(source);
      const next = normalizeBodyText(body);
      if (memory[field] === next) return { outcome: "no-op", state };
      if (!saveMemory(source, { ...memory, [field]: next || undefined }, sourceName)) {
        return { outcome: "failed", state };
      }
      return { outcome: "durable", state: replaceNoteSource(state, source, checkout) };
    }
    const result = saveNoteBody(source, checkout, note, body);
    if (result.outcome === "failed" || result.outcome === "no-op") return { outcome: result.outcome, state };
    const updated = replaceNoteSource(state, source, result.state);
    if (result.outcome === "partial") return { outcome: "partial", state: updated };
    if (!syncSourceBlocker(source, checkout, result.state, sourceName)) {
      return { outcome: "partial", state: updated };
    }
    if (sourceName) appendNoteEdit(source, sourceName, checkout, note, result.state.bodies[note]);
    return { outcome: "durable", state: updated };
  }
  if (!state.index.notes[noteId] || !isSafeNoteId(noteId)) {
    return { outcome: "failed", state };
  }
  const oldBody = normalizeBodyText(state.bodies[noteId] ?? "");
  const nextBody = normalizeBodyText(body);
  if (oldBody === nextBody) return { outcome: "no-op", state };
  if (readIndexFromDisk(creatureId).kind === "unsupported") {
    return { outcome: "failed", state };
  }
  if (!writeBody(creatureId, noteId, nextBody)) {
    return { outcome: "failed", state };
  }
  const stamp = now();
  const nextIndex: NoteIndex = {
    ...state.index,
    notes: {
      ...state.index.notes,
      [noteId]: { ...state.index.notes[noteId], updatedAt: stamp },
    },
  };
  if (!writeIndexToDisk(creatureId, nextIndex)) {
    return {
      outcome: "partial",
      state: { ...state, bodies: { ...state.bodies, [noteId]: nextBody } },
    };
  }

  if (repoName) appendNoteEdit(creatureId, repoName, state, noteId, nextBody);

  return {
    outcome: "durable",
    state: { index: nextIndex, bodies: { ...state.bodies, [noteId]: nextBody } },
  };
};

const appendNoteEdit = (
  repoId: string, repoName: string, state: NotesState, noteId: string, nextBody: string
): void => {
  appendEvent({
    ts: now(), repoId, repoName, kind: "note-edited",
    payload: {
      noteId, name: state.index.notes[noteId].name,
      charsDelta: nextBody.length - normalizeBodyText(state.bodies[noteId] ?? "").length,
    },
  });
};

export const createNote = (
  creatureId: string,
  state: NotesState,
  name: string,
  repoName = ""
): { state: NotesState; id: string } => {
  if (state.project) {
    const { home, stores } = state.project;
    const source = home.home.id;
    const checkout = stores[source];
    const desired = name.trim() ? name : `note ${checkout.index.order.length + 1}`;
    const unique = uniqueNoteName(checkout, desired, undefined, reservedMemoryNames(state, source));
    const result = createNote(source, checkout, unique, repoName);
    if (result.state === stores[source]) return { state, id: state.index.active };
    const id = projectedId(source, result.id);
    selectProjectNote(creatureId, id);
    return { id, state: replaceNoteSource(state, source, result.state, id) };
  }
  if (readIndexFromDisk(creatureId).kind === "unsupported") {
    return { state, id: state.index.active };
  }
  const id = newId();
  const stamp = now();
  const fallback = `note ${state.index.order.length + 1}`;
  const trimmed = uniqueNoteName(state, name.trim() ? name : fallback);
  const meta: NoteMeta = { id, name: trimmed, createdAt: stamp, updatedAt: stamp };
  if (!writeBody(creatureId, id, "")) {
    return { state, id: state.index.active };
  }
  const nextIndex: NoteIndex = {
    version: INDEX_VERSION,
    active: id,
    order: [...state.index.order, id],
    notes: { ...state.index.notes, [id]: meta },
  };
  if (!writeIndexToDisk(creatureId, nextIndex)) {
    deleteBody(creatureId, id);
    return { state, id: state.index.active };
  }

  // Emit note-created when a repoName is provided.
  if (repoName) {
    appendEvent({
      ts: stamp,
      repoId: creatureId,
      repoName,
      kind: "note-created",
      payload: { noteId: id, name: trimmed },
    });
  }

  return {
    state: { index: nextIndex, bodies: { ...state.bodies, [id]: "" } },
    id,
  };
};

export const deleteNote = (
  creatureId: string,
  state: NotesState,
  noteId: string,
  repoName = "",
  keepScratch = true
): NotesState => {
  if (state.project) {
    const target = state.project.targets[noteId];
    if (!target) return state;
    const { source, note } = target;
    const { home, stores } = state.project;
    const checkout = stores[source];
    const sourceName = repoName ? target.label : "";
    const field = legacyMemoryField(note);
    let next = checkout;
    if (field) {
      if (!saveMemory(source, { ...loadCheckoutMemory(source), [field]: undefined }, sourceName)) return state;
    } else {
      next = deleteNote(source, checkout, note, sourceName, source === home.home.id);
      if (next === checkout) return state;
      syncSourceBlocker(source, checkout, next, sourceName);
    }
    const active = state.index.active === noteId
      ? projectedId(source, next.index.active) : state.index.active;
    const updated = replaceNoteSource(state, source, next, active);
    selectProjectNote(creatureId, updated.index.active);
    return updated;
  }
  if (!state.index.notes[noteId] || !isSafeNoteId(noteId)) return state;
  if (readIndexFromDisk(creatureId).kind === "unsupported") return state;

  const deletedName = state.index.notes[noteId].name;
  const nextOrder = state.index.order.filter((id) => id !== noteId);
  const nextNotes: Record<string, NoteMeta> = { ...state.index.notes };
  delete nextNotes[noteId];
  const nextBodies: Record<string, string> = { ...state.bodies };
  delete nextBodies[noteId];
  let replacementId: string | null = null;

  // Auto-create a fresh scratch when the user deletes the last note — the
  // editor never has a zero-note state (see notepad-editor-spec.md).
  if (nextOrder.length === 0 && keepScratch) {
    const fresh = buildFreshScratch(creatureId);
    if (!existsSync(notePath(creatureId, fresh.meta.id))) {
      return state;
    }
    replacementId = fresh.meta.id;
    nextOrder.push(fresh.meta.id);
    nextNotes[fresh.meta.id] = fresh.meta;
    nextBodies[fresh.meta.id] = fresh.body;
  }

  const wasActive = state.index.active === noteId;
  // When the deleted note was active, prefer the note that visually replaced
  // it (same position in the order, or the previous one if it was last).
  let nextActive = state.index.active;
  if (wasActive) {
    const removedAt = state.index.order.indexOf(noteId);
    nextActive = nextOrder[Math.min(removedAt, nextOrder.length - 1)] ?? "";
  }

  const nextIndex: NoteIndex = {
    version: INDEX_VERSION,
    active: nextActive,
    order: nextOrder,
    notes: nextNotes,
  };
  if (!writeIndexToDisk(creatureId, nextIndex)) {
    if (replacementId) {
      deleteBody(creatureId, replacementId);
    }
    return state;
  }

  deleteBody(creatureId, noteId);

  if (repoName) {
    appendEvent({
      ts: now(),
      repoId: creatureId,
      repoName,
      kind: "note-deleted",
      payload: { noteId, name: deletedName },
    });
  }

  return { index: nextIndex, bodies: nextBodies };
};

export const setActive = (
  creatureId: string,
  state: NotesState,
  noteId: string
): NotesState => {
  if (state.project) {
    if (!state.project.targets[noteId] || state.index.active === noteId ||
        !selectProjectNote(creatureId, noteId)) return state;
    return { ...state, index: { ...state.index, active: noteId } };
  }
  if (!state.index.notes[noteId] || !isSafeNoteId(noteId) || state.index.active === noteId) return state;
  if (readIndexFromDisk(creatureId).kind === "unsupported") return state;
  const nextIndex: NoteIndex = { ...state.index, active: noteId };
  if (!writeIndexToDisk(creatureId, nextIndex)) return state;
  return { ...state, index: nextIndex };
};

/**
 * Return the body of the note named "blocker" (case-insensitive, trimmed) if
 * one exists and has non-empty content. The garden's vibe layer keys off
 * `ProjectMemory.currentBlocker` to mark a creature as `stuck`; mirroring
 * the blocker note into that field keeps the home scene reactive to the
 * notepad without making `inferVibe` aware of the notes layer.
 *
 * Returns `undefined` when there is no blocker note, when the blocker note is
 * empty, or when multiple notes happen to share the name (first match wins).
 */
export const deriveBlockerFromNotes = (state: NotesState): string | undefined => {
  if (state.project) {
    // The Workbench mirrors through its project ID, which writes to home.
    // The edit entry points mirror other checkouts directly to their sources.
    const home = state.project.home.home.id;
    const memoryBlocker = projectedId(home, MEMORY_BLOCKER);
    return deriveBlockerFromNotes(state.project.stores[home]) ??
      state.bodies[memoryBlocker]?.trim();
  }
  for (const id of state.index.order) {
    const meta = state.index.notes[id];
    if (!meta) continue;
    if (!namesEqual(meta.name, "blocker")) continue;
    const body = (state.bodies[id] ?? "").trim();
    if (body) return body;
    return undefined;
  }
  return undefined;
};

export const renameNote = (
  creatureId: string,
  state: NotesState,
  noteId: string,
  name: string,
  repoName = ""
): NotesState => {
  if (state.project) {
    const target = state.project.targets[noteId];
    if (!target || legacyMemoryField(target.note)) return state;
    const { source, note, suffix } = target;
    const checkout = state.project.stores[source];
    const sourceName = repoName ? target.label : "";
    const trimmed = name.trim();
    const actualName = suffix && trimmed.endsWith(suffix) ? trimmed.slice(0, -suffix.length) : trimmed;
    if (!sanitizeNoteName(actualName, "")) return state;
    const unique = uniqueNoteName(checkout, actualName, note, reservedMemoryNames(state, source));
    const next = renameNote(source, checkout, note, unique, sourceName);
    if (checkout === next) return state;
    syncSourceBlocker(source, checkout, next, sourceName);
    return replaceNoteSource(state, source, next);
  }
  if (!state.index.notes[noteId] || !isSafeNoteId(noteId)) return state;
  if (readIndexFromDisk(creatureId).kind === "unsupported") return state;
  const trimmed = sanitizeNoteName(name, "");
  if (!trimmed) return state;
  const uniqueName = uniqueNoteName(state, trimmed, noteId);
  const currentName = state.index.notes[noteId].name;
  if (currentName === uniqueName) return state;
  const stamp = now();
  const nextIndex: NoteIndex = {
    ...state.index,
    notes: {
      ...state.index.notes,
      [noteId]: { ...state.index.notes[noteId], name: uniqueName, updatedAt: stamp },
    },
  };
  if (!writeIndexToDisk(creatureId, nextIndex)) return state;

  if (repoName) {
    appendEvent({
      ts: stamp,
      repoId: creatureId,
      repoName,
      kind: "note-renamed",
      payload: { noteId, from: currentName, to: uniqueName },
    });
  }

  return { ...state, index: nextIndex };
};
