import { createHash } from "node:crypto";
import portraits from "../../../web/tests/creatures.json" with { type: "json" };

// Keep the four pinned world identities and add four independent seeds.
// Higher seeds exercise the route's ordered prefix.
export const bannerSeeds = [
  ...portraits.map(({ seed }) => seed),
  ...["Lantern", "Moss Calendar", "Birch Map", "Rain Gauge"].map(name =>
    createHash("sha256").update(name).digest("hex")),
].sort();

export const extraSeeds = ["fd", "fe"].map(hex => hex.repeat(32));
