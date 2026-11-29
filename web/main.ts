import { worldName, worldPortrait } from "../src/world";
const seed = "0".repeat(64);
const canvas = document.querySelector("canvas")!;
canvas.setAttribute("aria-label", worldName(seed));
const context = canvas.getContext("2d")!;
const portrait = worldPortrait(seed);
function paint(frame: number[][]) {
  context.clearRect(0, 0, 24, 12);
  context.fillStyle = portrait.rgb;
  frame.forEach((row, y) => row.forEach((pixel, x) => {
    if (pixel) context.fillRect(x, y, 1, 1);
  }));
}
paint(portrait.frameA);
if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
  let showB = true;
  setInterval(() => {
    paint(showB ? portrait.frameB : portrait.frameA);
    showB = !showB;
  }, 500);
}
