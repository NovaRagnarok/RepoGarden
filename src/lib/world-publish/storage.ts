import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isGardenId, routes, type ResponseBody } from "../../world/http";

const root = () => join(homedir(), ".repogarden");
export function serviceOrigin(): string | undefined {
  try {
    const override = process.env.REPOGARDEN_WORLD_TEST_ORIGIN;
    const value = override ?? JSON.parse(readFileSync(join(root(), "world.json"), "utf8")).origin;
    const url = new URL(value);
    if (value !== url.origin) return;
    if (
      override
        ? url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname)
        : url.protocol === "https:"
    )
      return url.origin;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "https://repogarden.clevercat.app";
  }
}

export function originDir(origin: string) {
  return join(root(), "world", createHash("sha256").update(origin).digest("hex"));
}
export function gardenDir(origin: string, gardenId: string) {
  if (!isGardenId(gardenId)) throw Error("Invalid garden.");
  return join(originDir(origin), gardenId);
}
// NTFS uses ACLs. Set the ACL on the empty staging file before writing private bytes.
type WindowsIdentity = { sid: string; local: boolean };

export function parseWindowsIdentity(csv: string, computerName: string | undefined): WindowsIdentity {
  const row = /^"([^"\\\r\n]+)\\(?:[^"\r\n]|"")+","(S-1-(?:\d+-)*\d+)"$/.exec(csv.trim());
  if (!row) throw Error("Could not identify the Windows account.");
  return { sid: row[2], local: row[1].toUpperCase() === computerName?.toUpperCase() };
}

let owner: WindowsIdentity | undefined;
function windowsOwner() {
  return owner ??= parseWindowsIdentity(
    execFileSync("whoami.exe", ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", timeout: 30000 }),
    process.env.COMPUTERNAME,
  );
}
export class BackupPermissionError extends Error {}

// icacls /save records the DACL, which controls read access. It carries no file owner.
export function verifyBackupDacl(saved: Buffer, user: WindowsIdentity) {
  const lines = saved.toString("utf16le").trimEnd().split(/\r?\n/);
  const dacl = lines.length === 2 && /^D:((?:P|AI|AR)*)((?:\([^()]*\))*)$/.exec(lines[1]);
  const invalid = "Couldn’t verify this backup file’s private permissions.";
  if (!dacl || !dacl[1].includes("P")) throw new BackupPermissionError(invalid);
  let userGrant = false;
  for (const entry of dacl[2].matchAll(/\(([^()]*)\)/g)) {
    const fields = entry[1].split(";");
    const [type, flags, rights, , , sid] = fields;
    if (fields.length !== 6 || !rights || !sid || flags.includes("ID"))
      throw new BackupPermissionError(invalid);
    if (type === "D" || type === "OD") continue;
    if (type !== "A" && type !== "OA") throw new BackupPermissionError(invalid);
    const trustee = sid === "SY" ? "S-1-5-18" : sid === "BA" ? "S-1-5-32-544" : sid;
    const currentUser = trustee === user.sid ||
      (user.local && sid === "LA" && /^S-1-5-21-\d+-\d+-\d+-500$/.test(user.sid)) ||
      (user.local && sid === "LG" && user.sid.endsWith("-501"));
    if (!currentUser) {
      // Like OpenSSH for Windows, trust LocalSystem and the local Administrators
      // group: they already have privileged paths to access files on this machine.
      if (trustee === "S-1-5-18" || trustee === "S-1-5-32-544") continue;
      if (!/^(?:[A-Z]{2}|S-\d+(?:-\d+)+)$/.test(sid)) throw new BackupPermissionError(invalid);
      throw new BackupPermissionError(`This backup file grants access to other accounts (${sid}).`);
    }
    userGrant = true;
  }
  if (!userGrant) throw new BackupPermissionError(invalid);
}

function checkBackupAcl(path: string) {
  const dir = mkdtempSync(join(tmpdir(), "repogarden-acl-"));
  const file = join(dir, "backup.acl");
  try {
    execFileSync("icacls.exe", [path, "/save", file], { stdio: "ignore", timeout: 30000 });
    verifyBackupDacl(readFileSync(file), windowsOwner());
  } catch (error) {
    if (error instanceof BackupPermissionError) throw error;
    throw new BackupPermissionError("Couldn’t read this backup file’s Windows permissions.");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
export function atomic(path: string, bytes: string | Buffer, replace = true) {
  const temp = join(dirname(path), "." + randomUUID());
  try {
    const fd = openSync(temp, "wx", 0o600);
    try {
      if (process.platform === "win32") {
        execFileSync("icacls.exe", [temp, "/inheritance:r", "/grant:r", "*" + windowsOwner().sid + ":F"], {
          stdio: "ignore",
          timeout: 30000,
        });
      } else chmodSync(temp, 0o600);
      writeFileSync(fd, bytes);
    } finally {
      closeSync(fd);
    }
    if (replace) renameSync(temp, path);
    else linkSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}
export function save(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  atomic(path, JSON.stringify(value));
}
export const read = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));
export type Credential = ResponseBody<"POST /v1/pairings/:id/redeem">;
export function active(origin: string): Credential | undefined {
  try {
    const id = read(join(originDir(origin), "active"));
    if (!isGardenId(id)) return;
    const value = read(join(gardenDir(origin, id), "credential"));
    if (routes["POST /v1/pairings/:id/redeem"].response(value) && value.gardenId === id) return value;
  } catch {
    /* Pair again if this credential cannot be read. */
  }
}
export function select(origin: string, credential: Credential) {
  save(join(gardenDir(origin, credential.gardenId), "credential"), credential);
  save(join(originDir(origin), "active"), credential.gardenId);
}
export function secret(dir: string): Buffer {
  const path = join(dir, "secret");
  if (!existsSync(path)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      atomic(path, randomBytes(32), false);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const bytes = readFileSync(path);
  if (bytes.length !== 32) throw Error("Restore your publisher secret from a backup.");
  return bytes;
}
export function chosenFile(path: string) {
  if (!path.trim()) throw Error("Choose a file.");
  const target = resolve(path);
  let dir = realpathSync(dirname(target));
  const state = realpathSync(root());
  while (true) {
    if (dir === state || existsSync(join(dir, ".git")))
      throw Error("Choose a file outside a repository and RepoGarden state.");
    const parent = dirname(dir);
    if (parent === dir) return target;
    dir = parent;
  }
}
export function backup(dir: string, path: string) {
  const bytes = readFileSync(join(dir, "secret"));
  if (bytes.length !== 32) throw Error("Publisher secret is unavailable.");
  atomic(chosenFile(path), bytes, false);
}
export function restore(dir: string, path: string, confirmed: boolean): boolean {
  const source = chosenFile(path);
  if (process.platform === "win32") checkBackupAcl(source);
  const fd = openSync(
    source,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size !== 32 || (process.platform !== "win32" && stat.mode & 0o077))
      throw Error("Choose a private, 32-byte publisher backup.");
    const bytes = readFileSync(fd);
    if (bytes.length !== 32) throw Error("Invalid backup.");
    const target = join(dir, "secret");
    if (existsSync(target) && !readFileSync(target).equals(bytes) && !confirmed) return false;
    atomic(target, bytes);
    return true;
  } finally {
    closeSync(fd);
  }
}
