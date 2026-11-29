export const habitatCreatureSize = 64;
export const habitatCreatureTop = 49;

export type Point = { x: number; y: number };
export type Facing = "left" | "right";
export type Route = {
  home: Point;
  destination: Point;
  phase: number;
  restFacing: Facing;
};

export function habitatSeed(seed: string) {
  let hash = 2166136261;
  for (const char of seed) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return hash >>> 0;
}

// Wall-clock time keeps a clearing in step across viewers and page reloads.
export function habitatPosition(route: Route, time: number, still = false) {
  const { home, destination, phase, restFacing } = route;
  // The 24-second loop pauses at home, walks to a destination, then returns.
  const beat = ((Math.floor(time / 40) + phase) % 600) / 10;
  const progress = still ? 0 : Math.max(0, Math.min(1, (beat - 10) / 12, (54 - beat) / 12));
  const distance = progress * progress * (3 - 2 * progress);
  const travel = destination.x - home.x;
  let facing = restFacing;
  const walking = progress > 0 && progress < 1 && (travel !== 0 || destination.y !== home.y);
  if (travel && walking) {
    const movingRight = beat < 42 ? travel > 0 : travel < 0;
    facing = movingRight ? "right" : "left";
  }
  return {
    x: Math.round(home.x + (destination.x - home.x) * distance),
    y: Math.round(home.y + (destination.y - home.y) * distance),
    facing,
    meeting: progress === 1,
    walking,
  };
}

export type HabitatGroup = {
  seeds: readonly string[];
  // Lead and partner are ordered by their authored positions in the scene.
  pose?: readonly { y: number; facing: Facing }[];
  edge?: boolean;
};

function scatterRandom(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), seed | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
}

export function habitatLayout(groups: readonly HabitatGroup[], width: number, scale = 2) {
  const count = groups.reduce((n, group) => n + group.seeds.length, 0);
  const footprint = Math.ceil(habitatCreatureSize / scale);
  const pairClearance = Math.ceil(habitatCreatureSize / 2 / scale) + 1;
  const margin = pairClearance + 3;
  const narrow = width < 6 * footprint;
  // Shorter approaches let pairs share the same stretch of grass in a narrow scene.
  const minApproach = narrow ? 2 : 5;
  const approachRange = narrow ? 2 : 8;
  const maxStagger = narrow ? 9 : 14;
  const candidates = narrow ? 192 : 64;
  const horizontalWeight = narrow ? 0.5 : 1;
  const top = habitatCreatureTop;
  const bank = 20;
  const ordered = [...groups].sort((a, b) =>
    Number(!!a.edge) - Number(!!b.edge) ||
    habitatSeed(a.seeds[0]) - habitatSeed(b.seeds[0]) ||
    a.seeds[0].localeCompare(b.seeds[0]));
  // Allocate grass by area. A narrow garden needs more height for the same crowd.
  let height = Math.max(114, top + bank + Math.ceil(count * 1250 / Math.max(1, width - 2 * margin)));

  const scatter = () => {
    const routes = new Map<string, Route>();
    const meetingSpots = new Map<string, Point>();
    const placed: Point[] = [];
    const bottom = height - bank;

    for (const group of ordered) {
      const seed = habitatSeed(group.seeds[0]);
      const random = scatterRandom(seed);
      const paired = group.seeds.length === 2;
      const hashes = group.seeds.map(habitatSeed);
      let best: { center: Point; homes: Point[]; score: number } | undefined;

      candidate: for (let attempt = 0; attempt < candidates; attempt++) {
        const spread = paired ? pairClearance + minApproach + Math.floor(random() * approachRange) : 0;
        const stagger = paired ? Math.floor(random() * (2 * maxStagger + 1)) - maxStagger : 0;
        const minX = margin + spread;
        const maxX = Math.max(minX, width - margin - spread);
        let x = minX + Math.floor(random() * (maxX - minX + 1));
        let y = top + Math.floor(random() * (bottom - top + 1));
        // Hidden and waiting residents stay on the perimeter of the clearing.
        if (group.edge) {
          const edge = attempt % 3;
          if (edge === 0) y = Math.max(top, bottom - (y - top) % footprint);
          else if (edge === 1) x = minX + (x - minX) % footprint;
          else x = maxX - (x - minX) % footprint;
        }
        const homes = hashes.map((hash, i) => ({
          x: x + (i ? spread : -spread),
          y: Math.max(top, Math.min(bottom, y + (i ? stagger : -stagger) + hash % 11 - 5)),
        }));
        let score = Infinity;
        for (const home of homes) {
          for (const other of placed) {
            const dx = Math.abs(home.x - other.x);
            const dy = Math.abs(home.y - other.y);
            // A square exclusion keeps the full portraits and tap targets clear at rest.
            if (dx < footprint && dy < footprint) continue candidate;
            score = Math.min(score, dx * dx * horizontalWeight + dy * dy);
            if (score <= (best?.score ?? 0)) continue candidate;
          }
        }
        best = { center: { x, y }, homes, score };
        if (score === Infinity) break;
      }

      if (!best) return;
      const { center, homes } = best;
      placed.push(...homes);
      if (paired) meetingSpots.set(group.seeds[0], center);
      group.seeds.forEach((id, i) => {
        const hash = hashes[i];
        const home = homes[i];
        const pose = group.pose?.[i];
        const stride = hash % 2 ? 18 : -18;
        const destination = paired
          ? { x: center.x + (i ? pairClearance : -pairClearance), y: center.y + (pose?.y ?? 0) }
          : { x: Math.max(margin, Math.min(width - margin, home.x + stride)), y: home.y + (hash % 9 - 4) };
        destination.y = Math.max(top, Math.min(bottom, destination.y));
        routes.set(id, {
          home,
          destination: group.edge ? home : destination,
          phase: (paired ? seed : hash) % 600,
          restFacing: pose?.facing ?? ((paired ? !i : hash % 2) ? "right" : "left"),
        });
      });
    }
    return { routes, meetingSpots, height };
  };

  // Add grass and retry if the seeded candidates could not fit the crowd.
  for (;;) {
    const layout = scatter();
    if (layout) return layout;
    height += footprint;
  }
}
