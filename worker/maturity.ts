import type { Stage } from "../src/world/http";

export interface MaturityInputs {
  ageDays: number;
  commits: number;
  tags: number;
  contributors: number;
  starsAndForks: number;
}

const tiers: Record<keyof MaturityInputs, readonly [number, number][]> = {
  ageDays: [[730, 25], [365, 20], [180, 15], [30, 10], [7, 5]],
  commits: [[2000, 40], [500, 30], [100, 20], [20, 10], [5, 5]],
  tags: [[10, 15], [3, 10], [1, 5]],
  contributors: [[10, 10], [4, 6], [2, 3]],
  starsAndForks: [[100, 10], [25, 7], [5, 4], [1, 2]],
};

export function maturityScore(input: MaturityInputs) {
  let score = 0;
  for (const key of Object.keys(tiers) as (keyof MaturityInputs)[]) {
    score += tiers[key].find(([threshold]) => input[key] >= threshold)?.[1] ?? 0;
  }
  return Math.min(100, score);
}

export function stageForScore(score: number): Stage {
  if (score >= 65) return 4;
  if (score >= 40) return 3;
  if (score >= 20) return 2;
  return 1;
}
