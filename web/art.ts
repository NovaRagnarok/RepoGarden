// Small landscape layers on the scene's 96 × 48 grid. Props use the same
// bottom-centre anchor as the actors. Keep all coordinates in whole pixels.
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

export function landscape(props: readonly (readonly (number | string)[])[]) {
  const canvas = document.createElement("canvas");
  canvas.className = "landscape";
  canvas.width = 96;
  canvas.height = 48;
  canvas.setAttribute("aria-hidden", "true");
  const ctx = canvas.getContext("2d")!;
  const rect = (color: string, x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };
  const dusk = props.some(([kind]) => kind === "fireflies");
  rect(dusk ? "#212a39" : "#29413f", 0, 0, 96, 48);
  // Layer a distant ridge and rounded hedges behind the clearing.
  const ridge = dusk ? "#303b49" : "#35534e";
  rect(ridge, 0, 9, 96, 6);
  for (const [x, y, w] of [[0,7,12], [7,6,4], [27,8,14], [53,6,26], [62,5,11], [85,8,11]]) {
    rect(ridge, x, y, w, 5);
  }
  if (dusk) for (const [x, y] of [[6,3], [28,5], [61,2], [86,4]]) rect("#778684", x,y,1,1);
  rect("#2b4642", 0, 13, 96, 35);
  for (const [x, y, w] of [[0,10,18],[9,8,6],[16,12,9],[33,12,22],[40,11,12],[69,10,27],[77,8,9]]) {
    rect("#2b4642", x, y, w, 5);
  }
  rect("#314c42", 0, 21, 96, 27);
  rect("#385445", 0, 37, 96, 11);
  for (const [x, y] of [[4,20],[10,34],[19,43],[30,21],[40,39],[49,16],[64,41],[72,35],[81,21],[90,40]]) {
    rect("#52705a", x, y, 2, 1);
    rect("#52705a", x + 2, y - 1, 1, 1);
  }
  // Taller grasses frame the foreground. Keep the actors' footprint quiet.
  for (const [x, y] of [[1,44],[7,40],[14,47],[27,44],[55,46],[80,43],[91,46]]) {
    rect("#4b6951", x + 1, y - 2, 1, 3);
    rect("#658161", x, y - 1, 1, 1);
    rect("#668465", x + 2, y, 1, 1);
    rect("#2c473c", x, y + 1, 4, 1);
  }
  for (const [x, y] of [[8,41],[28,44],[82,43]]) rect("#b6a779", x,y-3,1,1);
  for (const [kind, x, y] of props) {
    const bitmap = stamps[kind];
    bitmap.forEach((row, dy) => [...row].forEach((key, dx) => {
      if (key !== " ") rect(ink[key as keyof typeof ink], Number(x) - Math.floor(bitmap[0].length / 2) + dx, Number(y) - bitmap.length + dy, 1, 1);
    }));
  }
  return canvas;
}
