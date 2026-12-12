import type { Weather } from "./weather";

const ink = {
  d: "#3a5b3a", g: "#598048", l: "#a1bd6a", b: "#805a3b", t: "#c19158",
  w: "#5c9c9b", h: "#a2d1b4", a: "#efb552", f: "#fff0a8", s: "#b6b78a"
};
const stamps: Record<string, string[]> = {
  tree: [
    "      ggggg      ", "   gggllllggg    ", "  ggllllllggggg  ", " gggllgggggggggg ",
    " ggggggggggggddg ", "gggggggggggddddd ", " dgggggddgddddd  ", "  ddddddbbdddd   ",
    "     b  bt b     ", "      bbtbb      ", "        bt       ", "       bbtb      "
  ],
  leaf: ["    ll", "  lllg", " llgg ", "ggg   ", "b     "],
  fireflies: [" f        ", "        a ", "          ", "    f     ", "          ", "a       f "],
  stones: ["                 sss   ", "                ddddd  ", "         ssss          ", "        dddddd         ", " sssss                 ", "ddddddd                "],
  grass: ["   l      g   ", "g  gl   l g l ", " g gg  glggg  ", "  ggggggggg   "],
  puddle: ["      wwwwwwww       ", "   wwwhhwwwwwwwwww   ", " wwww wwwwwhhwwwwwww ", "  wwwwwwwwwwwwwwww   ", "      wwwwwwww       "],
  wave: ["   a ", " a  a", "  a  ", "a  a ", " a   "]
};

function stamp(kind: string, rect: (color: string, x: number, y: number, w: number, h: number) => void, x: number, y: number) {
  const bitmap = stamps[kind];
  bitmap.forEach((row, dy) => [...row].forEach((key, dx) => {
    if (key !== " ") rect(ink[key as keyof typeof ink], x - Math.floor(bitmap[0].length / 2) + dx, y - bitmap.length + dy, 1, 1);
  }));
}

export function habitatProp(kind: string) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(...stamps[kind].map(row => row.length));
  canvas.height = stamps[kind].length;
  canvas.className = "habitat-prop";
  canvas.style.setProperty("--stamp-width", String(canvas.width));
  canvas.style.setProperty("--stamp-center", String(Math.floor(canvas.width / 2)));
  canvas.dataset.prop = kind;
  canvas.setAttribute("aria-hidden", "true");
  const ctx = canvas.getContext("2d")!;
  stamp(kind, (color, x, y, w, h) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  }, Math.floor(canvas.width / 2), canvas.height);
  return canvas;
}

export function landscape() {
  const canvas = document.createElement("canvas");
  canvas.className = "landscape";
  canvas.setAttribute("aria-hidden", "true");
  return canvas;
}

type Rect = (color: string, x: number, y: number, width: number, height: number) => void;

function cloud(rect: Rect, x: number, y: number, width: number, light = "#fffae3", shade = "#e8efcf") {
  for (const [offset, rise, span, height] of [
    [0.22, -6, 0.16, 6], [0.32, -9, 0.22, 9], [0.53, -5, 0.23, 5],
    [0.06, -3, 0.28, 3], [0.73, -2, 0.21, 2],
  ]) rect(light, x + offset * width, y + rise, Math.ceil(span * width), height);
  rect(shade, x, y, width, 2);
  rect(shade, x + width * 0.14, y + 4, Math.floor(width * 0.70), 1);
}

function sunDisc(rect: Rect, x: number, y: number, radius: number, color: string) {
  for (let dy = -radius; dy <= radius; dy++) {
    const halfWidth = Math.min(radius, Math.floor(radius * 1.45 - Math.abs(dy)));
    rect(color, x - halfWidth, y + dy, 2 * halfWidth + 1, 1);
  }
}

const skyBands = {
  sunny: ["#73c4ce", "#8cd2d1", "#ace1d8", "#cdeadc"],
  cloudy: ["#91c6ce", "#acd5d4", "#c5e2d9", "#d9eadc"],
  drizzle: ["#8daebd", "#a1bdc8", "#b4cfd0", "#cde0d6"],
};

function paintSky(rect: Rect, width: number, depth: number, sky: Weather["sky"]) {
  const [zenith, upper, middle, low] = skyBands[sky];
  rect(zenith, 0, 0, width, depth);
  for (const [level, color] of [[0.26, upper], [0.58, middle], [0.83, low]] as const) {
    for (let x = 0; x < width; x += 9) {
      const y = Math.round(depth * level + 2 * Math.sin(x / 19 + level * 6));
      rect(color, x, y, 9, depth - y);
    }
  }

  const sunX = Math.round(width * 0.73);
  const sunY = Math.round(depth * 0.4);
  const radius = Math.min(14, Math.floor(depth / 5));
  if (sky !== "drizzle") {
    sunDisc(rect, sunX, sunY, radius + 2, "#f5d58a");
    sunDisc(rect, sunX, sunY, radius, "#fff2af");
  }
  const rain = sky === "drizzle";
  const light = rain ? "#d3dfd8" : "#fffae3";
  const shade = rain ? "#aabfc2" : "#e8efcf";
  cloud(rect, width * 0.08, depth * 0.45, Math.floor(width * 0.27), light, shade);
  cloud(rect, width * 0.32, depth * 0.73, Math.floor(width * 0.18), light, shade);
  cloud(rect, width * 0.82, depth * 0.59, Math.floor(width * 0.15), light, shade);
  if (sky !== "sunny") {
    cloud(rect, width * 0.58, sunY + 4, Math.floor(width * 0.27), light, shade);
    cloud(rect, -width * 0.06, depth * 0.72, Math.floor(width * 0.21), light, shade);
  }
}

const grass = "#688648";
const bank = "#4d6a3b";

function lightField(ctx: CanvasRenderingContext2D, rect: Rect, width: number, height: number, inset: number) {
  const pixels = ctx.getImageData(0, inset + 37, width, height - 37).data;
  const grassInk = Number.parseInt(grass.slice(1), 16);
  const bankInk = Number.parseInt(bank.slice(1), 16);
  const contour = Array.from({ length: width }, (_, x) =>
    Math.round(5 * Math.sin(Math.floor(x / 7) * 0.24) + 3 * Math.sin(x / 35)));
  // Light follows only the plain grass and bank, preserving the terrain stamps.
  for (let y = 37; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = ((y - 37) * width + x) * 4;
      const color = (pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2];
      const bump = contour[x];
      if (color === grassInk) {
        if (y >= 43 + bump && y <= 47 + bump) rect("#566f37", x, y, 1, 1);
        if ((y >= 52 + bump && y <= 59 + bump) || (y >= 83 - bump && y <= 89 - bump))
          rect("#7e9d53", x, y, 1, 1);
      }
      if ((color === grassInk || color === bankInk) && (x * 47 + y * 109) % 997 === 0) {
        rect("#566f37", x - 1, y + 1, 3, 1);
        rect("#9ab46b", x, y, 2, 1);
      }
    }
  }
}

export function paintLandscape(canvas: HTMLCanvasElement, width: number, height: number, inset: number, weather?: Weather) {
  canvas.width = width;
  canvas.height = height + inset;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const skyRect: Rect = (color, x, y, w, h) => {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), w, h);
  };
  paintSky(skyRect, width, inset + 18, weather?.sky ?? "sunny");

  const rect: Rect = (color, x, y, w, h) => skyRect(color, x, y + inset, w, h);
  rect("#cdeadc", 0, 18, width, 2);

  // The ridge and hedge silhouettes run across the whole clearing.
  const stretch = (color: string, y: number, blocks: number[][]) => {
    rect(color, 0, y, width, height - y);
    for (const [x, top, span] of blocks) {
      rect(color, Math.floor(x * width / 96), top, Math.ceil(span * width / 96), y - top);
    }
  };
  stretch("#98bc83", 20, [[0,14,12],[7,12,4],[27,16,14],[53,14,26],[62,10,11],[85,16,11]]);
  stretch("#77985d", 31, [[0,22,18],[9,19,6],[16,25,9],[33,24,22],[40,22,12],[69,23,27],[77,19,9]]);
  rect(grass, 0, 41, width, height - 41);

  // Break up the grass with broad, stepped banks and a few quiet landmarks.
  for (let x = 0; x < width; x += 12) {
    const shore = Math.round(37 + 5 * Math.sin(x / 29));
    rect(grass, x, shore, 12, 43 - shore);
    if (weather?.snow) {
      const drift = Math.round(7 + 5 * Math.sin(x / 43));
      rect("#d0e4da", x, shore, drift, 2);
      rect("#f3f5e7", x, shore - 1, drift, 1);
      if (drift > 9) rect("#e6efe1", x + 2, shore - 2, drift - 4, 1);
    }
    const bankTop = height - Math.round(15 + 5 * Math.sin(x / 21));
    rect(bank, x, bankTop, 12, height - bankTop);
  }
  for (const [kind, x, y] of [
    ["tree", 0.07, 42], ["tree", 0.12, 38], ["tree", 0.74, 38],
    ["tree", 0.9, 44], ["tree", 0.95, 39], ["puddle", 0.29, height - 14],
    ["stones", 0.69, height - 9], ["grass", 0.08, height - 10],
    ["grass", 0.86, height - 13],
  ] as const) stamp(kind, rect, Math.round(x * width), y);
  for (let i = 0; i < width * height / 220; i++) {
    const fleck = Math.imul(i + 1, 2654435761) >>> 0;
    const x = (fleck >>> 12) % width;
    const y = 38 + (fleck & 4095) % (height - 39);
    rect("#819e56", x, y, 2, 1);
    if (i % 5 === 0) rect("#a1bd6a", x + 2, y - 1, 1, 1);
  }
  lightField(ctx, rect, width, height, inset);
  if (weather?.sky === "drizzle" && !weather.snow) {
    const count = Math.min(32, Math.ceil(width / 17));
    for (let i = 0; i < count; i++) {
      const seed = Math.imul(i + 1, 2654435761) >>> 0;
      const x = Math.floor((i + (seed & 255) / 256) * width / count);
      const y = 48 + (seed >>> 8) % (height - 68);
      rect("#addac8", x - 1, y, i % 3 === 0 ? 3 : 2, 1);
      if (i % 3 === 0) rect("#e2f2db", x, y - 1, 1, 1);
    }
  }
}

// A separate, shallow canvas lets drops move without repainting the terrain.
export class Precipitation {
  readonly canvas = document.createElement("canvas");
  private ctx = this.canvas.getContext("2d")!;
  private lastStep = -1;

  constructor(private snow: boolean) {
    this.canvas.className = "precipitation";
    this.canvas.setAttribute("aria-hidden", "true");
  }

  resize(width: number, height: number, scale: number) {
    this.canvas.width = width;
    this.canvas.height = height;
    this.canvas.style.width = `${width * scale}px`;
    this.lastStep = -1;
  }

  draw(time: number) {
    const step = Math.floor(time / (this.snow ? 120 : 80));
    if (step === this.lastStep) return;
    this.lastStep = step;
    const { width, height } = this.canvas;
    const count = Math.min(40, Math.ceil(width / 9));
    const ctx = this.ctx;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = this.snow ? "#f1f5e8" : "#d2e5df";
    for (let i = 0; i < count; i++) {
      const seed = Math.imul(i + 1, 2654435761) >>> 0;
      const y = ((seed >>> 8) + step * (this.snow ? 1 + i % 2 : 3 + i % 3)) % height;
      const drift = this.snow ? Math.round(3 * Math.sin(y / 12 + i)) : -Math.floor(y / 5);
      const x = ((seed % width) + drift + width) % width;
      ctx.fillRect(x, y, 1, this.snow ? 1 : 2);
      if (!this.snow) ctx.fillRect(x + 1, y - 1, 1, 1);
      else if (i % 4 === 0) {
        ctx.fillRect(x - 1, y, 3, 1);
        ctx.fillRect(x, y - 1, 1, 3);
      }
    }
  }
}
