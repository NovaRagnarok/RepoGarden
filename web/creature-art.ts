import { CREATURE_SPRITE_SIZE, creatureSprite, GENERATOR_VERSION } from "../src/world/creature-sprite";
import type { Stage } from "../src/world/http";
import { creatureMotion } from "./creature-identity";

export const creatureTile = CREATURE_SPRITE_SIZE;
export type CreaturePose = "rest" | "hop";

// Bound both poses together so a cache miss only needs one generator call.
type Sprite = ReturnType<typeof creatureSprite>;
const portraits = new Map<string, Sprite>();
const portraitLimit = 256;

function spriteFor(seed: string, stage: Stage) {
  const key = `${GENERATOR_VERSION}/${seed}/${stage}`;
  let sprite = portraits.get(key);
  if (sprite) portraits.delete(key);
  else sprite = creatureSprite(seed, stage);
  portraits.set(key, sprite);
  if (portraits.size > portraitLimit) portraits.delete(portraits.keys().next().value!);
  return sprite;
}

export function creaturePortrait(seed: string, stage: Stage | null) {
  const sprite = spriteFor(seed, stage ?? 3);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = creatureTile;
  canvas.dataset.stage = String(stage ?? 3);
  canvas.style.setProperty("--foot-inset", `${(creatureTile - 1 - sprite.foot.y) * 2}px`);
  const ctx = canvas.getContext("2d")!;

  function paint(pose: CreaturePose) {
    const pixels = sprite.frames[pose === "hop" ? 1 : 0];
    ctx.putImageData(new ImageData(pixels, creatureTile, creatureTile), 0, 0);
    canvas.dataset.pose = pose;
  }

  paint("rest");
  return { canvas, paint, family: sprite.family, motion: creatureMotion(seed) };
}
