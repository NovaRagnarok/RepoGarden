import type { Stage } from "../http";
import { foot, generateMasks, rasterize, swatchFor } from "./generator";

export { tileSize as CREATURE_SPRITE_SIZE } from "./generator";
export type { Bounds, Pose } from "./generator";
export type { Family } from "./templates";

// Bump when a seed's traits or canonical pixels change. Review the golden diff.
export const GENERATOR_VERSION = 1;

/**
 * Draw a public seed at its stored stage. Frames are row-major RGBA, in rest
 * and one-pixel hop order. Bounds are inclusive and the foot stays at the
 * rest anchor in both poses.
 */
export function creatureSprite(seed: string, stage: Stage) {
  const resident = generateMasks(seed, stage);
  const swatch = swatchFor(seed, resident.family);
  const rest = rasterize(resident, swatch, 0);
  const hop = rasterize(resident, swatch, 1);
  return {
    version: GENERATOR_VERSION,
    family: resident.family,
    traits: resident.traits,
    frames: [rest.frame, hop.frame] as const,
    bounds: [rest.bounds, hop.bounds] as const,
    foot,
  };
}
