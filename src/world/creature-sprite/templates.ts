export const families = ["sprout", "mochi", "dewdrop", "bloom"] as const;
export type Family = typeof families[number];

export const halfWidth = 7;
export const maskHeight = 13;
export const maskWidth = halfWidth * 2;

// Read each row from the centre seam outward.
// # body, + accent, o eye, e eye extension, m mouth
// ? / a optional body / accent, b / l optional one-sided body / accent
// f / k fixed one-sided body / accent, t one-sided tail, : seeded body ink
// s stem, q one-sided stem or leaf, p shaded petal, h animated ear fold
// w / v contour cells for the rest / raised key
const cores = {
  sprout: [
    [ // Paired seed leaves
      ".+++l",
      "+###al",
      "##:#?",
      "#o##?b",
      "me##b",
      "###w",
      ".#v?b",
    ],
    [ // Low, broad fan
      ".+l",
      ".++aal",
      "+++##?",
      "#o####l",
      "me###?",
      "#++w",
      "##v?",
    ],
    [ // Split rosette
      ".++l",
      "+++al",
      "++#a?",
      "#o#?b",
      "me##b",
      "#+##w",
      ".##v?b",
    ],
  ],
  dewdrop: [
    [ // Pointed drop
      "++l",
      "+++l",
      "+##?b",
      "###?b",
      "#o##l",
      "me##w",
      ".##vl",
    ],
    [ // Wide, saucer-like bead
      "++a",
      "++++?l",
      "#####?b",
      "######l",
      "#o###?b",
      "me##w",
      "###v?",
    ],
    [ // Round hanging drop
      "++al",
      "+++al",
      "+####l",
      "#####?b",
      "#o###?",
      "me##w",
      ".##vl",
    ],
  ],
  bloom: [
    [ // Low petals, narrow top
      "##?b",
      "####?b",
      "++#p##b",
      "+o+###b",
      "me+##?b",
      "++pwb",
      "##v",
    ],
    [ // Upright central petal over a pair of rounded side lobes
      "##?b",
      "###?b",
      "++#p#?b",
      "+o+##?b",
      "me+###b",
      "++ppw",
      "##v?",
    ],
    [ // Daisy: round side lobes with an open saddle around the top petal
      "###",
      "##..#b",
      "++#p##b",
      "+o+###?",
      "me+###b",
      "++ppw",
      "##pv?",
    ],
  ],
} as const;

// Each family shares these three layers across its three cores. Absolute row
// coordinates make it easier to see the taper and leave space for later rings.
type Layer = Record<number, string>;

const rings: Record<keyof typeof cores, Layer[]> = {
  sprout: [
    { 2: ".+++a", 3: ".....a", 10: ".+#?" },
    { 1: "..+++a", 2: ".....l", 10: "....a", 11: ".##?" },
    { 0: "...++l", 1: "......l", 11: "....a", 12: "..#+l" },
  ],
  dewdrop: [
    { 2: "++", 10: ".##" },
    { 1: "++", 10: "...l", 11: ".##" },
    { 0: "+", 11: "...l", 12: "..#l" },
  ],
  bloom: [
    { 2: "##", 10: "s" },
    { 1: "##", 2: "..?", 10: ".q", 11: "sq" },
    { 0: "##", 1: "..b", 11: "..q", 12: "s" },
  ],
};

export type ShellCell = { index: number; kind: string };

function compile(family: Family, layers: Layer[]) {
  const assigned = new Set<number>();
  return layers.map(layer => {
    const cells: ShellCell[] = [];
    for (const [y, row] of Object.entries(layer)) {
      if (row.length > halfWidth) throw new Error(`Wide row in ${family}`);
      [...row].forEach((kind, x) => {
        if (kind === ".") return;
        const index = Number(y) * halfWidth + x;
        if (assigned.has(index)) throw new Error(`Overlapping growth cells in ${family} at row ${y}, column ${x}`);
        assigned.add(index);
        cells.push({ index, kind });
      });
    }
    return cells;
  });
}

const split = (left: number, right: number, ink: string) => ".".repeat(left) + ink.repeat(Math.max(0, right - left));

// Each profile is cheek-to-belly width on one side of the seam. The torso
// widens in one-cell steps, then tapers back in. Seed variation comes from a
// choice of these curves, ear keys, and a single coherent offset on one side.
const mochiProfiles = [
  [[4, 5, 6, 6, 5], [4, 5, 6, 5, 4], [4, 5, 5, 5, 4], [4, 5, 5, 5, 5], [4, 5, 6, 6, 6], [4, 4, 5, 5, 4], [4, 5, 5, 4, 3]],
  [[3, 4, 4, 4, 3], [3, 4, 5, 5, 4], [3, 4, 4, 4, 4], [3, 4, 5, 4, 3], [3, 4, 5, 5, 5], [3, 3, 4, 4, 3], [3, 3, 4, 4, 4]],
  [[4, 4, 5, 5, 5], [4, 4, 4, 4, 3], [4, 5, 5, 4, 4], [4, 5, 6, 6, 5], [4, 5, 6, 6, 6], [4, 4, 5, 4, 3], [4, 4, 4, 4, 4]],
];
const ears = [
  [".++", ".++", ".++", ".++", "..+"],
  [".+", ".++", ".++", ".++", ".+"],
  ["..+", ".++", "..++", "..++", "...+"],
  ["..++", ".++++", "..++", "...++", "...+"],
  ["...+", "..++", "..++", "..++", "...+"],
  ["...++", "..+++", "...++", "...++", "....+"],
  ["..+++", "..+++", "..+++", "..++", "...+"],
];
const sideOffsets = [
  [], [0], [1], [2], [3], [4], [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 1, 2], [1, 2, 3], [2, 3, 4], [0, 1, 2, 3], [1, 2, 3, 4], [0, 1, 2, 3, 4],
];

function rounded(widths: number[]) {
  const peak = widths.indexOf(Math.max(...widths));
  return widths.every((width, y) => y === 0 || (Math.abs(width - widths[y - 1]) <= 1 &&
    (y <= peak ? width >= widths[y - 1] : width <= widths[y - 1])));
}

const mochiOptions = mochiProfiles.map(profiles => profiles.flatMap(widths => ears.flatMap(([tip, ear, young, grown, elder]) => {
  if (ear.length > widths[0]) return [];
  return sideOffsets.flatMap(offset => {
    const other = widths.map((width, y) => width + Number(offset.includes(y)));
    if (!rounded(other) || other.some(width => width > 6)
        || (other[4] === other[3] && widths[4] === widths[3])) return [];
    const markings = ["", "", "#o", "me++", ""];
    const body = widths.map((width, y) => {
      const start = markings[y];
      const fill = y === 4 ? "+" : "#";
      return start + fill.repeat(width - start.length) + (offset.includes(y) ? (y === 4 ? "k" : "f") : "");
    });
    const bottom = Math.min(widths[4], 4) - 1;
    // The tail darkens some of the flank and curls up as the ears grow.
    const tailWidth = Math.min(7, Math.max(other[2], other[3]) + 1);
    const tailTip = Math.min(7, tailWidth + Number(other[3] <= 5));
    const youngCheek = Math.max(other[1], other[2]);
    const grownShoulder = Math.max(other[0], other[1]);
    return [compile("mochi", [
      { 3: tip.replace("+", "h"), 4: ear, ...Object.fromEntries(body.map((row, i) => [5 + i, row])) },
      {
        2: young, 7: split(other[2], youngCheek, "t"),
        8: split(other[3], tailTip, "t"), 9: split(other[4], tailWidth, "t"), 10: "+".repeat(bottom),
      },
      { 1: grown, 6: split(other[1], grownShoulder, "t"), 7: split(youngCheek, tailTip, "t") },
      { 0: elder, 6: split(grownShoulder, Math.max(other[2], tailWidth - 1), "t") },
    ])];
  });
})));

// Keep the three broad core identities while choosing a rounded outline
// inside each one. Other families retain their three authored seed cores.
export const templates = Object.fromEntries(families.map(family => [
  family,
  family === "mochi" ? mochiOptions : cores[family].map(rows => [
    compile(family, [Object.fromEntries(rows.map((row, i) => [3 + i, row])), ...rings[family]]),
  ]),
])) as Record<Family, ShellCell[][][][]>;
