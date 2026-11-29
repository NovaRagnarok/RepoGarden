import type { Mood } from "./snapshot";

export interface Resident { gardenId: string; seed: string; mood: Mood }
export interface Manifest {
  day: string; version: 1; bucket: number; bucketCount: number;
  residents: Resident[]; warmPairs: [string, string][];
}
export const utcDay = (date: Date) => date.toISOString().slice(0, 10);
export async function H(parts: readonly string[]) {
  if (parts.some(part => /[^\x00-\x7f]/.test(part))) throw new RangeError("Expected ASCII");
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts))));
}
async function ordered(ids: string[], tag: string, day: string) {
  const keys = await Promise.all(ids.map(async id => ({ id, digest: await H([tag, day, id]) })));
  return keys.sort((a, b) => {
    for (let i = 0; i < 32; i++) if (a.digest[i] !== b.digest[i]) return a.digest[i] - b.digest[i];
    return a.id < b.id ? -1 : Number(a.id !== b.id);
  }).map(key => key.id);
}
export function bucketSizes(n: number) {
  const k = Math.ceil(n / 48);
  return Array.from({ length: k }, (_, i) => Math.floor(n / k) + Number(i < n % k));
}
export async function buildBuckets(day: string, residents: readonly Resident[]): Promise<Resident[][]> {
  const bySeed = new Map(residents.map(r => [r.seed, r]));
  if (bySeed.size !== residents.length) throw new RangeError("Duplicate resident");
  const owners = new Map<string, string[]>();
  for (const { gardenId, seed } of residents) {
    if (!owners.has(gardenId)) owners.set(gardenId, []);
    owners.get(gardenId)!.push(seed);
  }
  const ids = await ordered([...owners.keys()], "owner-v1", day);
  const queues = await Promise.all(ids.map(id => ordered(owners.get(id)!, "seed-v1", day)));
  const buckets = bucketSizes(residents.length).map(capacity => ({
    capacity, slots: [] as Resident[], counts: new Map<string, number>()
  }));
  for (let round = 0; queues.some(q => round < q.length); round++) {
    for (const queue of queues) {
      if (round >= queue.length) continue;
      const resident = bySeed.get(queue[round])!;
      const count = (b: typeof buckets[number]) => b.counts.get(resident.gardenId) ?? 0;
      const available = buckets.filter(b => b.slots.length < b.capacity);
      const [chosen] = available.sort((a, b) => count(a) - count(b) || a.slots.length - b.slots.length);
      chosen.slots.push(resident);
      chosen.counts.set(resident.gardenId, count(chosen) + 1);
    }
  }
  return buckets.map(b => b.slots);
}
export async function encounter(day: string, a: Resident, b: Resident, warm: boolean) {
  const [lo, hi] = a.seed < b.seed ? [a, b] : [b, a];
  const digest = await H(["encounter-v1", day, "1", lo.seed, lo.mood, hi.seed, hi.mood, warm ? "1" : "0"]);
  return { scene: new DataView(digest.buffer).getUint32(0) % 6, lead: (digest[4] & 1 ? hi : lo).seed, warm };
}
export function pairResidents(slots: readonly Resident[]): [Resident, Resident | null][] {
  const remaining = [...slots];
  const pairs: [Resident, Resident | null][] = [];
  while (remaining.length) {
    const first = remaining.shift()!;
    const i = remaining.findIndex(r => r.gardenId !== first.gardenId);
    pairs.push([first, remaining.splice(Math.max(i, 0), 1)[0] ?? null]);
  }
  return pairs;
}

/** Filter previous-day wave receipts to pairs whose two endpoints survived in this bucket. */
export function warmPairsForBucket(day: string, slots: readonly Resident[],
  waves: readonly { day: string; fromSeed: string; toSeed: string }[]): [string, string][] {
  const previous = utcDay(new Date(Date.parse(day + "T00:00:00Z") - 86_400_000));
  const present = new Set(slots.map(slot => slot.seed));
  const pairs = new Map<string, [string, string]>();
  for (const { day: sent, fromSeed, toSeed } of waves) {
    if (sent !== previous || fromSeed === toSeed || !present.has(fromSeed) || !present.has(toSeed)) continue;
    const pair: [string, string] = fromSeed < toSeed ? [fromSeed, toSeed] : [toSeed, fromSeed];
    pairs.set(pair.join(":"), pair);
  }
  return [...pairs.keys()].sort().map(key => pairs.get(key)!);
}
