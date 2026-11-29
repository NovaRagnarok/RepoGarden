import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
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
  } catch {
    /* No configured service. */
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
let ownerSid: string | undefined;
function windowsOwner() {
  ownerSid ??= execFileSync("whoami.exe", ["/user", "/fo", "csv", "/nh"], { encoding: "utf8" }).match(
    /S-1-[0-9-]+/,
  )?.[0];
  if (!ownerSid) throw Error("Could not identify the Windows account.");
  return ownerSid;
}
export class BackupPermissionError extends Error {}

function checkBackupAcl(path: string) {
  // An elevated token can create group-owned files. The DACL still has to
  // grant access exclusively to the user SID that atomic() granted below.
  const command = `
    $ErrorActionPreference = 'Stop'
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $acl = [System.IO.File]::GetAccessControl($env:RG_BACKUP_FILE)
    $sid = [Security.Principal.SecurityIdentifier]
    $owner = $acl.GetOwner($sid).Value
    if ($owner -ne $identity.User.Value -and $owner -ne $identity.Owner.Value) { exit 2 }
    $userGrant = $false
    foreach ($ace in $acl.GetAccessRules($true, $true, $sid)) {
      if ($ace.AccessControlType -eq 'Allow') {
        if ($ace.IdentityReference.Value -ne $identity.User.Value) { exit 3 }
        $userGrant = $true
      }
    }
    if (-not $userGrant) { exit 4 }
  `;
  // Windows PowerShell 5.1 must discover its own modules when launched from pwsh.
  const env: NodeJS.ProcessEnv = { ...process.env, RG_BACKUP_FILE: path };
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "psmodulepath") delete env[key];
  }
  const { status } = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
    env,
    stdio: "ignore",
    timeout: 10000,
  });
  if (status === 2) throw new BackupPermissionError("This backup file has a different owner.");
  if (status === 3) throw new BackupPermissionError("This backup file grants access to other accounts.");
  if (status !== 0) throw new BackupPermissionError("Couldn’t verify this backup file’s private permissions.");
}
export function atomic(path: string, bytes: string | Buffer, replace = true) {
  const temp = join(dirname(path), "." + randomUUID());
  try {
    const fd = openSync(temp, "wx", 0o600);
    try {
      if (process.platform === "win32") {
        execFileSync("icacls.exe", [temp, "/inheritance:r", "/grant:r", "*" + windowsOwner() + ":F"], {
          stdio: "ignore",
          timeout: 10000,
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
