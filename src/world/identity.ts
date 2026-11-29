import { fakeName } from "../lib/privacy";
import { generateCreatureFrames, pickSpriteColors } from "../lib/sprite";
import { isSeed } from "./snapshot";

export const worldName = (seed: string) => fakeName(seed);
export const gardenName = (gardenId: string) => fakeName("garden:" + gardenId);
export function worldPortrait(seed: string) {
  if (!isSeed(seed)) throw new RangeError("Invalid public seed");
  const { frameA, frameB } = generateCreatureFrames(seed, 12, 6);
  const { body: rgb } = pickSpriteColors(seed, {
    hues: [355,10,25,45,60,90,120,155,180,205,235,265], saturation: 0.78, lightness: 0.60, lightnessJitter: 0.06
  });
  return { frameA, frameB, rgb };
}
