// Art uses whole pixels and the same bottom-centre anchor as the actors.
const ink = {
  d: "#243c3d", g: "#48755c", l: "#7fa571", b: "#785848", t: "#aa8062",
  w: "#48848b", h: "#82bdab", a: "#efc483", f: "#f5e5a2", s: "#8c9e8e"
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

export function paintLandscape(canvas: HTMLCanvasElement, width: number, height: number) {
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  const rect = (color: string, x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };
  rect("#29413f", 0, 0, width, height);

  // The old ridge and hedge silhouettes run across the whole clearing.
  const stretch = (color: string, y: number, blocks: number[][]) => {
    rect(color, 0, y, width, height - y);
    for (const [x, top, span] of blocks) {
      rect(color, Math.floor(x * width / 96), top, Math.ceil(span * width / 96), y - top);
    }
  };
  stretch("#35534e", 20, [[0,14,12],[7,12,4],[27,16,14],[53,14,26],[62,10,11],[85,16,11]]);
  stretch("#2b4642", 31, [[0,22,18],[9,19,6],[16,25,9],[33,24,22],[40,22,12],[69,23,27],[77,19,9]]);
  rect("#385445", 0, 41, width, height - 41);

  // Break up the grass with broad, stepped banks and a few quiet landmarks.
  for (let x = 0; x < width; x += 12) {
    const shore = Math.round(37 + 5 * Math.sin(x / 29));
    rect("#385445", x, shore, 12, 43 - shore);
    const bank = height - Math.round(15 + 5 * Math.sin(x / 21));
    rect("#314c42", x, bank, 12, height - bank);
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
    rect("#52705a", x, y, 2, 1);
    if (i % 5 === 0) rect("#7fa571", x + 2, y - 1, 1, 1);
  }
}
