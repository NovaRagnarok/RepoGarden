import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { strict as assert } from "node:assert";
import test from "node:test";

test("packed CLI contains exactly its release files and compiled CLI modules", () => {
  const tarball = process.env.WORLD_TEST_TARBALL;
  assert.ok(tarball, "Pass the absolute path of the tarball produced by pnpm pack");
  const entries = execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" }).trim().split("\n");
  const sources = readdirSync(new URL("../../../src/", import.meta.url), { recursive: true });
  const cli = sources.filter(path => /\.tsx?$/.test(path) && !path.endsWith(".d.ts") &&
    !/^(?:world|__tests__)[/\\]/.test(path)).map(path => "dist/" + path.replaceAll("\\", "/").replace(/\.tsx?$/, ".js"));
  const release = ["package.json", "LICENSE", "README.md", "SECURITY.md", "THIRD_PARTY_NOTICES.md", ...cli];
  assert.ok(entries.every(path=>!path.includes("world-publish") && !path.includes("PublishScreen")));
  assert.deepEqual(entries.sort(), release.map(path => "package/" + path).sort());
});
