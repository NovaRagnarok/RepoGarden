import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
const temporaryHome = mkdtempSync(join(tmpdir(), "repogarden-worker-home-"));
process.env.HOME = temporaryHome;
process.env.USERPROFILE = temporaryHome;
process.env.WRANGLER_SEND_METRICS = "false";
after(() => rmSync(temporaryHome, { recursive: true, force: true }));
