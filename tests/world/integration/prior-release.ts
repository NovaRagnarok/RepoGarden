import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { build } from "vite";
import type { Release } from "./local-world";

// Last complete Worker and browser candidate before terminal integration.
// Materialize its own source and matching assets; keep the live D1 binding.
const previous = "693eb78344880912aeb2ea290c78eb57e13b96a5";
export async function previousRelease(dir: string): Promise<Release> {
  await mkdir(dir, { recursive: true });
  const archive = execFileSync("git", ["archive", previous, "tsconfig.json", "src", "worker", "web", "tests/world/fixtures"], { maxBuffer: 16 << 20 });
  execFileSync("tar", ["-x", "-C", dir], { input: archive });
  const assets = join(dir, "site");
  await build({ configFile: false, root: join(dir, "web"), logLevel: "error",
    resolve: { alias: { "@": join(dir, "src") } }, build: { outDir: assets, manifest: true } });
  const result = await build({ configFile: false, logLevel: "error", build: { write: false,
    lib: { entry: join(dir, "worker/index.ts"), formats: ["es"], fileName: "index" }, target: "es2022" } });
  if (!Array.isArray(result)) throw Error("Expected a Worker bundle");
  return { script: result[0].output[0].code, assets };
}
