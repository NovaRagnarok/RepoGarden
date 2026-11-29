import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { deriveWorldSeed } from "../../world/identity";
import { routes, type ResponseBody } from "../../world/http";
import { ContractError, encodeSnapshot, isSeed, type Creature } from "../../world/snapshot";
import type { ScannedRepo } from "../scanner-types";
import { ownerClient, type ReportMode } from "./client";
import { atomic, gardenDir, read, save, secret, type Credential } from "./storage";
import { weeklyMood } from "./mood";

type Copy = ResponseBody<"GET /v1/me/snapshot">;
type Link = ResponseBody<"POST /v1/me/link-check">;
type Binding = { seed: string; key: string; path: string; opted: boolean };
type Edit = { mood?: boolean; link?: Link | null; remove?: "one" | "all" };
export const canonical = (value: unknown) => Buffer.from(encodeSnapshot(value)).toString("utf8");
export type Draft = {
  base: Copy;
  bytes: string;
  seed?: string;
  proof?: string;
  bindings: Binding[];
  opted: boolean;
};

export class Publication {
  readonly dir: string;
  readonly client: ReturnType<typeof ownerClient>;
  constructor(
    readonly origin: string,
    readonly credential: Credential,
    reportMode?: ReportMode,
  ) {
    this.dir = gardenDir(origin, credential.gardenId);
    this.client = ownerClient(origin, credential, reportMode);
  }
  private file(name: string) {
    return join(this.dir, name);
  }
  private cache(copy: Copy) {
    save(this.file("confirmed"), {
      origin: this.origin,
      gardenId: this.credential.gardenId,
      revision: copy.revision,
      snapshot: JSON.parse(canonical(copy.snapshot)),
    });
  }
  confirmed(): Copy | undefined {
    try {
      if (existsSync(this.file("pending"))) return;
      const value = read(this.file("confirmed")) as Record<string, unknown>;
      const copy = { revision: value.revision, snapshot: value.snapshot };
      if (
        value.origin === this.origin &&
        value.gardenId === this.credential.gardenId &&
        routes["GET /v1/me/snapshot"].response(copy)
      )
        return copy;
    } catch {
      /* An explicit fetch can replace an unreadable cache. */
    }
  }
  get unconfirmed() {
    return existsSync(this.file("pending"));
  }
  async fetch() {
    const copy = await this.client.fetch();
    const pending = this.file("pending");
    let matched = false;
    if (existsSync(pending)) {
      let value: Draft | undefined;
      try {
        value = read(pending) as Draft;
      } catch {
        /* Fetch also recovers a damaged journal. */
      }
      if (value?.bytes === canonical(copy.snapshot) && Array.isArray(value.bindings)) {
        save(this.file("bindings"), value.bindings);
        matched = true;
      }
    }
    this.cache(copy);
    rmSync(pending, { force: true });
    return matched;
  }
  withdrawAll(): Draft {
    const base = this.confirmed();
    if (!base) throw Error("Fetch my garden to get a confirmed copy.");
    return { base, bytes: canonical({ schemaVersion: 1, creatures: [] }), bindings: [], opted: false };
  }
  async preview(
    scan: ScannedRepo,
    edit: Edit = {},
    now = new Date(),
  ): Promise<Draft & { seed: string }> {
    const base = this.confirmed();
    if (!base) throw Error("Fetch my garden to get a confirmed copy.");
    const key = scan.project?.key;
    const saved = this.file("bindings");
    const bindings: Binding[] = existsSync(saved) ? (read(saved) as Binding[]) : [];
    const records = base.snapshot.creatures;
    const bound = bindings.find((b) => b.key === key && records.some((c) => c.seed === b.seed));
    if (!key || (!bound && scan.identityReliable !== true))
      throw Error("Rescan this checkout to confirm its identity.");
    const seed = bound?.seed ?? (await deriveWorldSeed(secret(this.dir), key));
    const existing = records.find((c) => c.seed === seed);
    const opted = edit.mood ?? bound?.opted ?? false;
    const retracting = edit.mood === false || edit.link === null;
    const linkId = edit.link === undefined ? existing?.publicRepoId : edit.link?.publicRepoId;
    const current: Binding = { seed, key, path: scan.path, opted };
    const next = bindings.filter((b) => b.seed !== seed && records.some((c) => c.seed === b.seed));
    let creatures: Creature[] = records.filter((c) => c.seed !== seed);
    if (edit.remove === "all") creatures = [];
    if (!edit.remove) {
      for (const other of next.filter((b) => !retracting && b.opted && isSeed(b.seed))) {
        const mood = await weeklyMood(this.dir, other.seed, other.key, other.path, now);
        creatures = creatures.map((c) => (c.seed === other.seed ? { ...c, mood } : c));
      }
      const mood =
        opted && !retracting
          ? await weeklyMood(this.dir, seed, key, scan.path, now)
          : edit.mood === false
            ? "unknown"
            : (existing?.mood ?? "unknown");
      creatures.push({ seed, mood, ...(linkId && { publicRepoId: linkId }) });
      next.push(current);
    }
    return {
      seed,
      base,
      bytes: canonical({ schemaVersion: 1, creatures }),
      proof: edit.link?.proof,
      bindings: edit.remove === "all" ? [] : next,
      opted,
    };
  }
  async publish(draft: Draft) {
    const pending = this.file("pending");
    if (!this.confirmed()) throw Error("Fetch my garden before publishing.");
    // Journal before the request. A crash anywhere after this point requires an owner read.
    atomic(pending, JSON.stringify({ bytes: draft.bytes, bindings: draft.bindings }), false);
    try {
      const result = await this.client.put(draft.bytes, draft.base.revision, draft.proof);
      const expected = draft.base.revision + Number(draft.bytes !== canonical(draft.base.snapshot));
      if (result.revision !== expected) throw Error("Unconfirmed revision.");
      this.cache(result);
      save(this.file("bindings"), draft.bindings);
      rmSync(pending);
    } catch (error) {
      if (error instanceof ContractError && error.code !== "internal_error") {
        if (error.code === "revision_conflict") rmSync(this.file("confirmed"), { force: true });
        rmSync(pending, { force: true });
        throw error;
      }
      throw Error("Publication unconfirmed. Fetch my garden to check.");
    }
  }
  async revoke() {
    await this.client.revoke();
    rmSync(this.file("credential"), { force: true });
  }
}
