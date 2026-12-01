import { CREATURE_SPRITE_SIZE, creatureSprite, GENERATOR_VERSION } from "../src/world/creature-sprite";
import type { Stage } from "../src/world/http";
import { publicGardenVisibility, type Context } from "./context";
import { joinCreatureStage } from "./inventory";
import { encodePng, servePng } from "./png";

export const creatureBadgePath = /^\/g\/([a-f0-9]{32})\/([a-f0-9]{64})\/badge\.png$/;

function encodeBadge(seed: string, stage: Stage | null) {
  const scale = 3;
  const size = CREATURE_SPRITE_SIZE * scale;
  const stride = 1 + size * 4; // Unfiltered RGBA scanlines.
  const scanlines = new Uint8Array(size * stride);
  if (stage !== null) {
    const frame = creatureSprite(seed, stage).frames[0];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const src = (Math.floor(y / scale) * CREATURE_SPRITE_SIZE + Math.floor(x / scale)) * 4;
        scanlines.set(frame.subarray(src, src + 4), y * stride + 1 + x * 4);
      }
    }
  }
  return encodePng(size, size, 6, scanlines);
}

export function creatureBadge(c: Context, garden: string, seed: string) {
  return servePng(c.req, async () => {
    const stage = await c.sql(
      `SELECT COALESCE(maturity.stage,3) AS stage
       FROM settings s JOIN gardens g ON g.id=?
       JOIN installations i ON i.garden_id=g.id
       JOIN creatures c ON c.garden_id=g.id AND c.seed=?
       ${joinCreatureStage("c.seed")}
       WHERE s.id=1 AND ${publicGardenVisibility}`,
      garden, seed,
    ).first<Stage>("stage");
    return {
      key: stage === null ? "badge/neutral" : `badge/${GENERATOR_VERSION}/${seed}/${stage}`,
      encode: () => encodeBadge(seed, stage),
    };
  });
}
