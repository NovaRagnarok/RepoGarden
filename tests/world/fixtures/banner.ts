import { createHash } from "node:crypto";
import portraits from "../../../web/tests/creatures.json" with { type: "json" };

// Keep the four already pinned catalog choices and add four independent
// full-length seeds. Two higher seeds exercise the route's junction at eight.
export const bannerSeeds = [
  ...portraits.map(({ seed }) => seed),
  ...["Lantern", "Moss Calendar", "Birch Map", "Rain Gauge"].map(name =>
    createHash("sha256").update(name).digest("hex")),
].sort();

export const extraSeeds = ["fd", "fe"].map(hex => hex.repeat(32));
