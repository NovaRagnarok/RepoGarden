export const habitatCreatureSize = 64;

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

export function habitatLayout(groups: readonly HabitatGroup[], width: number, scale = 2) {
  const count = groups.reduce((n, group) => n + group.seeds.length, 0);
  const pairClearance = Math.ceil(habitatCreatureSize / 2 / scale) + 1;
  const minSlot = 2 * pairClearance + 2;
  const columns = Math.max(2, Math.min(Math.floor((width - 8) / minSlot), Math.ceil(Math.sqrt(count * 2))));
  const rowStep = Math.max(34, Math.ceil(habitatCreatureSize / scale) + 10);
  const rows: HabitatGroup[][] = [];
  for (const group of [...groups].sort((a, b) =>
    Number(!!a.edge) - Number(!!b.edge) ||
    habitatSeed(a.seeds[0]) - habitatSeed(b.seeds[0]) ||
    a.seeds[0].localeCompare(b.seeds[0]))) {
    const row = rows.at(-1);
    const occupied = row?.reduce((n, item) => n + item.seeds.length, 0) ?? 0;
    if (!row || occupied + group.seeds.length > columns || group.edge !== row[0].edge) rows.push([group]);
    else row.push(group);
  }

  const routes = new Map<string, Route>();
  const meetingSpots = new Map<string, Point>();
  rows.forEach((row, index) => {
    const slots = row.reduce((n, group) => n + group.seeds.length, 0);
    const slotWidth = (width - 8) / slots;
    let x = 4;
    for (const group of row) {
      const seed = habitatSeed(group.seeds[0]);
      const span = slotWidth * group.seeds.length;
      const spare = Math.max(0, slotWidth / 2 - pairClearance);
      const jitter = Math.min(27, spare / 2);
      const offset = (seed % 11 - 5) * jitter / 5;
      const center = Math.round(x + span / 2 + offset);
      const yJitter = scale === 2 ? 3 : 4;
      const y = 56 + index * rowStep + Math.round((seed % 17 - 8) * yJitter / 8);
      const paired = group.seeds.length === 2;
      const spread = Math.min(pairClearance + 12, slotWidth / 2);
      if (paired) meetingSpots.set(group.seeds[0], { x: center, y });
      group.seeds.forEach((id, i) => {
        const hash = habitatSeed(id);
        const side = i ? 1 : -1;
        const home = { x: Math.round(center + (paired ? side * spread : 0)), y: y + (hash % 5 - 2) };
        const pose = group.pose?.[i];
        const stride = Math.floor(Math.min(18, spare - Math.abs(offset)));
        const destination = paired
          ? { x: center + side * pairClearance, y: y + (pose?.y ?? 0) }
          : { x: home.x + (hash % 2 ? stride : -stride), y: home.y + (hash % 9 - 4) };
        routes.set(id, {
          home,
          destination: group.edge ? home : destination,
          phase: (paired ? seed : hash) % 600,
          restFacing: pose?.facing ?? ((paired ? !i : hash % 2) ? "right" : "left"),
        });
      });
      x += span;
    }
  });
  return { routes, meetingSpots, height: Math.max(114, 74 + (rows.length - 1) * rowStep) };
}
