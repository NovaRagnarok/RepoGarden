import atlasUrl from "./assets/creatures/v1/atlas.png?no-inline";
import manifest from "./assets/creatures/v1/manifest.json";
import { creatureFor } from "./creature-identity";

export const creatureTile = 32;

const sprites = new Map(manifest.sprites.map(sprite => [sprite.id, sprite]));
type Sprite = typeof manifest.sprites[number];
export type CreaturePose = "rest" | "idle" | "blink" | "step";
const poses = new Map<Sprite, Partial<Record<CreaturePose, HTMLCanvasElement>>>();
let decoded: Promise<HTMLImageElement> | undefined;

function decodeAtlas() {
  if (decoded) return decoded;
  const image = new Image();
  image.src = atlasUrl;
  decoded = image.decode().then(() => image).catch(error => {
    decoded = undefined;
    console.error("Creature atlas failed to decode", error);
    throw error;
  });
  return decoded;
}

function newTile() {
  const tile = document.createElement("canvas");
  tile.width = tile.height = creatureTile;
  return tile;
}

function frame(atlas: HTMLImageElement, sprite: Sprite, pose: CreaturePose) {
  let cached = poses.get(sprite);
  if (!cached) poses.set(sprite, cached = {});
  if (cached[pose]) return cached[pose];

  const tile = newTile();
  const ctx = tile.getContext("2d")!;
  const n = creatureTile;
  const [x, y] = sprite.atlas;
  ctx.imageSmoothingEnabled = false;
  if (pose === "idle") {
    // Compress the upper body by a row while keeping two planted rows.
    const planted = sprite.footRow - 1;
    ctx.drawImage(atlas, x, y, n, planted, 0, 1, n, planted - 1);
    ctx.drawImage(atlas, x, y + planted, n, 2, 0, planted, n, 2);
  } else {
    ctx.drawImage(atlas, x, y, n, n, 0, pose === "step" ? -1 : 0, n, n);
    if (pose === "blink") {
      for (const { box: [ex, ey, w, h], fill } of sprite.eyes) {
        ctx.fillStyle = `rgb(${sprite.palette[fill].join(",")})`;
        ctx.fillRect(ex, ey, w, h);
        ctx.fillStyle = `rgb(${sprite.palette[0].join(",")})`;
        ctx.fillRect(ex, ey + Math.floor(h / 2), w, 1);
      }
    }
  }
  cached[pose] = tile;
  return tile;
}

export function creaturePortrait(seed: string) {
  const { id, motion } = creatureFor(seed);
  const sprite = sprites.get(id)!;
  const canvas = newTile();
  const ctx = canvas.getContext("2d")!;
  canvas.dataset.catalog = id;
  canvas.style.setProperty("--foot-inset", `${(creatureTile - 1 - sprite.footRow) * 2}px`);
  let atlas: HTMLImageElement | undefined;
  let pose: CreaturePose = "rest";

  function paint(next: CreaturePose) {
    pose = next;
    if (!atlas) return;
    ctx.clearRect(0, 0, creatureTile, creatureTile);
    ctx.drawImage(frame(atlas, sprite, pose), 0, 0);
    canvas.dataset.pose = pose;
  }

  void decodeAtlas().then(image => {
    atlas = image;
    paint(pose);
  }, () => {});
  return { canvas, paint, motion };
}
