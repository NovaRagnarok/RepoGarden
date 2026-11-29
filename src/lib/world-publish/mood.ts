import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { inspectRepoPreskeletonAsync } from "../scanner";
import { isMood, type Mood } from "../../world/snapshot";
import { atomic, read } from "./storage";

const exec = promisify(execFile);

export function moodWindow(now: Date) {
  const cutoff = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() - ((now.getUTCDay() + 6) % 7),
  );
  return { cutoff, start: cutoff - 8 * 86400000, end: cutoff - 86400000 };
}
export function windowMood(
  dates: number[],
  complete: boolean,
  window: ReturnType<typeof moodWindow>,
): Mood {
  if (dates.some((ms) => ms >= window.start && ms < window.end)) return "active";
  return complete && dates.every(Number.isFinite) ? "resting" : "unknown";
}
export async function weeklyMood(
  dir: string,
  seed: string,
  key: string,
  path: string,
  now: Date,
): Promise<Mood> {
  const window = moodWindow(now);
  const batch = join(dir, "moods", seed + "-" + window.cutoff);
  if (existsSync(batch)) {
    const value = read(batch);
    if (isMood(value)) return value;
  }
  let mood: Mood = "unknown";
  const scan = await inspectRepoPreskeletonAsync(path);
  if (scan.identityReliable && scan.project?.key === key) {
    const git = async (...args: string[]) =>
      (
        await exec("git", ["--no-optional-locks", "-C", path, ...args], {
          encoding: "utf8",
          timeout: 4000,
          env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" },
        })
      ).stdout.trim();
    try {
      const shallow = (await git("rev-parse", "--is-shallow-repository")) === "true";
      const log = await git("log", "--all", "--format=%ct", "--since-as-filter=@" + window.start / 1000);
      mood = windowMood(log ? log.split("\n").map((s) => Number(s) * 1000) : [], !shallow, window);
    } catch (error) {
      // A traversal can encounter a missing object after emitting dated commits.
      // Drop the trailing line, which may be truncated on timeout or output limit.
      const partial = (error as { stdout?: string }).stdout ?? "";
      const dates = partial
        .split("\n")
        .slice(0, -1)
        .filter((s) => /^\d+$/.test(s))
        .map((s) => Number(s) * 1000);
      mood = windowMood(dates, false, window);
    }
  }
  mkdirSync(join(dir, "moods"), { recursive: true, mode: 0o700 });
  try {
    atomic(batch, JSON.stringify(mood), false);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const frozen = read(batch);
    if (!isMood(frozen)) throw Error("Unreadable weekly mood.");
    return frozen;
  }
  return mood;
}
