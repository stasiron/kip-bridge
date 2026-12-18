/**
 * End-to-end apply proof against the local v1.0.3 zip (not a live exe window).
 * Simulates a 1.0.2 install dir, runs update-apply.cjs, asserts VERSION.txt == 1.0.3
 * and bridge.cjs is present. Does not launch KIP-Bridge.exe UI automation.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const zipPath = path.join(root, "release", "KIP-Bridge-windows-v1.0.3.zip");
const applyJs = path.join(root, "scripts", "update-apply.cjs");

if (!fs.existsSync(zipPath)) {
  console.error(`Missing ${zipPath}. Run package:win + sign-release first.`);
  process.exit(1);
}

const installDir = fs.mkdtempSync(path.join(os.tmpdir(), "kip-e2e-install-"));
const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "kip-e2e-stage-"));
const packageCopy = path.join(stagingDir, "KIP-Bridge-windows-v1.0.3.zip");
fs.copyFileSync(zipPath, packageCopy);
fs.copyFileSync(applyJs, path.join(installDir, "update-apply.cjs"));
fs.writeFileSync(path.join(installDir, "VERSION.txt"), "1.0.2\n");
fs.writeFileSync(path.join(installDir, "bridge.cjs"), "/* stub 1.0.2 */\n");
fs.writeFileSync(path.join(installDir, "KEEP.txt"), "user-data\n");

const sha256 = createHash("sha256").update(fs.readFileSync(packageCopy)).digest("hex");
const pendingPath = path.join(installDir, "update-pending.json");
fs.writeFileSync(
  pendingPath,
  `${JSON.stringify(
    {
      version: "1.0.3",
      packagePath: packageCopy,
      sha256,
      installDir,
      createdAt: new Date().toISOString(),
      pid: 0,
    },
    null,
    2,
  )}\n`,
);

const result = spawnSync(process.execPath, [path.join(installDir, "update-apply.cjs"), pendingPath], {
  encoding: "utf8",
  cwd: installDir,
});
if (result.status !== 0) {
  console.error(result.stdout);
  console.error(result.stderr);
  process.exit(result.status || 1);
}

const version = fs.readFileSync(path.join(installDir, "VERSION.txt"), "utf8").trim();
if (version !== "1.0.3") {
  console.error(`VERSION.txt is ${version}, expected 1.0.3`);
  process.exit(1);
}
if (!fs.existsSync(path.join(installDir, "bridge.cjs"))) {
  console.error("bridge.cjs missing after apply");
  process.exit(1);
}
if (fs.existsSync(pendingPath)) {
  console.error("update-pending.json should be removed after success");
  process.exit(1);
}
const report = JSON.parse(fs.readFileSync(path.join(installDir, "update-result.json"), "utf8"));
if (!report.ok || report.version !== "1.0.3") {
  console.error(report);
  process.exit(1);
}

// Tampered package must not install and must keep 1.0.3 (already upgraded) or restore.
const installDir2 = fs.mkdtempSync(path.join(os.tmpdir(), "kip-e2e-bad-"));
fs.copyFileSync(applyJs, path.join(installDir2, "update-apply.cjs"));
fs.writeFileSync(path.join(installDir2, "VERSION.txt"), "1.0.2\n");
fs.writeFileSync(path.join(installDir2, "bridge.cjs"), "/* stub keep me */\n");
const badZip = path.join(stagingDir, "bad.zip");
fs.writeFileSync(badZip, "not-a-real-zip");
const badPending = path.join(installDir2, "update-pending.json");
fs.writeFileSync(
  badPending,
  `${JSON.stringify({
    version: "1.0.3",
    packagePath: badZip,
    sha256, // intentional mismatch
    installDir: installDir2,
    pid: 0,
  })}\n`,
);
const bad = spawnSync(process.execPath, [path.join(installDir2, "update-apply.cjs"), badPending], {
  encoding: "utf8",
});
if (bad.status === 0) {
  console.error("tampered package should fail");
  process.exit(1);
}
const kept = fs.readFileSync(path.join(installDir2, "VERSION.txt"), "utf8").trim();
if (kept !== "1.0.2") {
  console.error(`expected rollback/keep 1.0.2, got ${kept}`);
  process.exit(1);
}

console.log("E2E_APPLY_OK");
console.log(`installed=${installDir}`);
console.log(`version=${version}`);
console.log("tampered_refused=true");
