import type { Mood } from "../src/world/snapshot";

export type Weather = { sky: "sunny" | "cloudy" | "drizzle"; snow: boolean };

export function activeShare(residents: readonly { mood: Mood }[]): number | null {
  let active = 0;
  let resting = 0;
  for (const { mood } of residents) {
    if (mood === "active") active++;
    if (mood === "resting") resting++;
  }
  return active + resting ? active / (active + resting) : null;
}

export function weatherFor(share: number | null, utcDay: string): Weather {
  let sky: Weather["sky"] = "cloudy";
  if (share !== null && share >= 2 / 3) sky = "sunny";
  if (share !== null && share <= 1 / 3) sky = "drizzle";
  return { sky, snow: utcDay.slice(5, 7) === "12" };
}
