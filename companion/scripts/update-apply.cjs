/**
 * Detached updater. Waits for the bridge PID to exit, re-verifies the staged
 * package hash, extracts into the install folder, and relaunches KIP-Bridge.exe.
 *
 * On failure, restores the pre-update backup and leaves update-pending.json
 * for diagnosis. Never installs when sha256 or version checks fail.
 *
 * Usage: node update-apply.cjs <update-pending.json>
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");
const os = require("node:os");

const pendingPath = process.argv[2];

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function normalizeVersion(value) {
  return String(value || "")
    .trim()
    .replace(/^v/i, "");
}

function parseSemver(value) {
  const core = normalizeVersion(value);
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(core);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ?? "",
  };
}

function compareSemver(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return normalizeVersion(a) === normalizeVersion(b) ? 0 : 0;
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  if (left.patch !== right.patch) return left.patch - right.patch;
  if (left.pre === right.pre) return 0;
  if (!left.pre) return 1;
  if (!right.pre) return -1;
  return left.pre < right.pre ? -1 : left.pre > right.pre ? 1 : 0;
}

function isNewerVersion(candidate, current) {
  return compareSemver(candidate, current) > 0;
}

function readInstalledVersion(installDir) {
  const versionPath = path.join(installDir, "VERSION.txt");
  if (!fs.existsSync(versionPath)) return "0.0.0";
  return fs.readFileSync(versionPath, "utf8").trim() || "0.0.0";
}

function extractZip(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  if (process.platform === "win32") {
    const ps = `
$ErrorActionPreference = 'Stop'
Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force
`;
    execFileSync("powershell.exe", ["-NoProfile", "-Command", ps], { stdio: "inherit" });
    return;
  }
  execFileSync("tar", ["-xf", zipPath, "-C", destDir], { stdio: "inherit" });
}

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dst);
    else fs.copyFileSync(src, dst);
  }
}

function findStagedRoot(extractDir) {
  const direct = path.join(extractDir, "KIP-Bridge");
  if (fs.existsSync(path.join(direct, "bridge.cjs"))) return direct;
  if (fs.existsSync(path.join(extractDir, "bridge.cjs"))) return extractDir;
  const kids = fs.readdirSync(extractDir);
  for (const name of kids) {
    const candidate = path.join(extractDir, name);
    if (fs.existsSync(path.join(candidate, "bridge.cjs"))) return candidate;
  }
  throw new Error("staged zip did not contain bridge.cjs");
}

function assertSafeRelative(name) {
  if (!name || name === "." || name === "..") throw new Error(`unsafe archive entry: ${name}`);
  if (name.includes("\0")) throw new Error("nul in archive entry");
  if (path.isAbsolute(name)) throw new Error(`absolute archive entry refused: ${name}`);
  const normalized = path.normalize(name);
  if (normalized.startsWith("..") || normalized.includes(`${path.sep}..`)) {
    throw new Error(`path escape refused: ${name}`);
  }
}

function writeResult(installDir, body) {
  try {
    fs.writeFileSync(path.join(installDir, "update-result.json"), `${JSON.stringify(body, null, 2)}\n`);
  } catch {
    // Best effort.
  }
}

function backupInstall(installDir, backupDir) {
  fs.rmSync(backupDir, { recursive: true, force: true });
  fs.mkdirSync(backupDir, { recursive: true });
  for (const name of fs.readdirSync(installDir)) {
    if (name === "update-pending.json" || name === "update-result.json" || name === ".kip-update-backup") continue;
    assertSafeRelative(name);
    const src = path.join(installDir, name);
    const dst = path.join(backupDir, name);
    if (fs.statSync(src).isDirectory()) copyTree(src, dst);
    else fs.copyFileSync(src, dst);
  }
}

function restoreBackup(installDir, backupDir) {
  if (!fs.existsSync(backupDir)) return;
  for (const name of fs.readdirSync(backupDir)) {
    const src = path.join(backupDir, name);
    const dst = path.join(installDir, name);
    if (fs.statSync(src).isDirectory()) {
      fs.rmSync(dst, { recursive: true, force: true });
      copyTree(src, dst);
    } else {
      fs.copyFileSync(src, dst);
    }
  }
}

function installFromStaged(staged, installDir) {
  const preserve = new Set(["update-pending.json", "update-result.json", ".kip-update-backup"]);
  for (const name of fs.readdirSync(staged)) {
    assertSafeRelative(name);
    if (preserve.has(name)) continue;
    const src = path.join(staged, name);
    const dst = path.join(installDir, name);
    if (fs.statSync(src).isDirectory()) {
      fs.rmSync(dst, { recursive: true, force: true });
      copyTree(src, dst);
    } else {
      const tmp = `${dst}.new`;
      fs.copyFileSync(src, tmp);
      try {
        fs.renameSync(tmp, dst);
      } catch {
        fs.copyFileSync(tmp, dst);
        fs.rmSync(tmp, { force: true });
      }
    }
  }
  if (!fs.existsSync(path.join(installDir, "bridge.cjs"))) {
    throw new Error("install incomplete: bridge.cjs missing after copy");
  }
}

async function main() {
  const pending = JSON.parse(fs.readFileSync(pendingPath, "utf8"));
  const pid = Number(pending.pid);
  const installDir = pending.installDir;
  const packagePath = pending.packagePath;
  const expectedSha = String(pending.sha256 || "").toLowerCase();
  const targetVersion = normalizeVersion(pending.version || "");

  if (!installDir || !packagePath || !expectedSha || !targetVersion) {
    throw new Error("update-pending.json missing installDir, packagePath, sha256, or version");
  }
  if (!fs.existsSync(packagePath)) throw new Error(`package missing: ${packagePath}`);

  const installed = readInstalledVersion(installDir);
  if (!isNewerVersion(targetVersion, installed)) {
    throw new Error(`refusing non-upgrade ${installed} -> ${targetVersion}`);
  }

  const actualSha = sha256File(packagePath);
  if (actualSha !== expectedSha) {
    throw new Error(`package sha256 mismatch before extract: expected ${expectedSha}, got ${actualSha}`);
  }

  const deadline = Date.now() + 60_000;
  while (Number.isInteger(pid) && pid > 0 && pidAlive(pid) && Date.now() < deadline) {
    sleep(200);
  }
  sleep(500);

  const extractDir = path.join(os.tmpdir(), `kip-bridge-extract-${Date.now()}`);
  const backupDir = path.join(installDir, ".kip-update-backup");
  let backedUp = false;
  try {
    extractZip(packagePath, extractDir);
    const staged = findStagedRoot(extractDir);
    const stagedVersionPath = path.join(staged, "VERSION.txt");
    if (fs.existsSync(stagedVersionPath)) {
      const stagedVersion = normalizeVersion(fs.readFileSync(stagedVersionPath, "utf8"));
      if (stagedVersion !== targetVersion) {
        throw new Error(`archive VERSION.txt ${stagedVersion} does not match pending ${targetVersion}`);
      }
    }
    backupInstall(installDir, backupDir);
    backedUp = true;
    installFromStaged(staged, installDir);
    const runningVersion = readInstalledVersion(installDir);
    if (normalizeVersion(runningVersion) !== targetVersion) {
      throw new Error(`post-install VERSION.txt is ${runningVersion}, expected ${targetVersion}`);
    }
    fs.rmSync(pendingPath, { force: true });
    fs.rmSync(backupDir, { recursive: true, force: true });
    writeResult(installDir, {
      ok: true,
      version: targetVersion,
      finishedAt: new Date().toISOString(),
    });
    const exe = path.join(installDir, "KIP-Bridge.exe");
    if (fs.existsSync(exe)) {
      const child = spawn(exe, [], { detached: true, stdio: "ignore", cwd: installDir, windowsHide: false });
      child.unref();
    }
  } catch (error) {
    if (backedUp) {
      try {
        restoreBackup(installDir, backupDir);
      } catch (restoreError) {
        console.error(restoreError instanceof Error ? restoreError.message : String(restoreError));
      }
    }
    writeResult(installDir, {
      ok: false,
      version: targetVersion,
      error: error instanceof Error ? error.message : String(error),
      finishedAt: new Date().toISOString(),
    });
    throw error;
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true });
  }
}

module.exports = {
  compareSemver,
  isNewerVersion,
  normalizeVersion,
  sha256File,
  findStagedRoot,
  assertSafeRelative,
  main,
};

if (require.main === module) {
  if (!pendingPath) {
    console.error("usage: node update-apply.cjs <update-pending.json>");
    process.exit(1);
  }
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
