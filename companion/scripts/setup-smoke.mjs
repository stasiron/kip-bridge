/**
 * Smoke the one-file installer without touching the system:
 * --quiet --no-system --no-shortcuts into a temp folder, then start the installed bridge.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const setup = path.join(root, "release", "KIP-Bridge-Setup.exe");
const zip = path.join(root, "release", "KIP-Bridge-windows.zip");

function fail(message) {
  throw new Error(message);
}

if (!fs.existsSync(setup)) fail(`Missing ${setup}. Run npm run package:win first.`);

// Zip entry names must use '/' (read from the central directory).
function zipEntryNames(file) {
  const buf = fs.readFileSync(file);
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) fail("zip has no end-of-central-directory record");
  const count = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) fail("bad zip central directory");
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    out.push(buf.toString("utf8", pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}
const names = zipEntryNames(zip);
const bad = names.filter((n) => n.includes("\\"));
if (bad.length > 0) fail(`zip entries use backslashes: ${bad.slice(0, 3).join(", ")}`);
if (!names.includes("KIP-Bridge/bridge.cjs")) fail("zip is missing KIP-Bridge/bridge.cjs");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kip-setup-smoke-"));
const dir = path.join(tmp, "KIP-Bridge");
let bridge;
try {
  const result = spawnSync(setup, ["--quiet", "--no-system", "--no-shortcuts", "--dir", dir], { stdio: "ignore" });
  if (result.status !== 0) fail(`Setup exited ${result.status}`);
  for (const file of ["KIP-Bridge.exe", "node.exe", "bridge.cjs", "web/index.html", "VERSION.txt", "kip-net.ps1", "uninstall.ps1"]) {
    if (!fs.existsSync(path.join(dir, file))) fail(`installed folder is missing ${file}`);
  }

  bridge = spawn(path.join(dir, "node.exe"), [path.join(dir, "bridge.cjs")], {
    cwd: dir,
    env: { ...process.env, KIP_SLOTS: "off" },
    stdio: "ignore",
    windowsHide: true,
  });
  const started = Date.now();
  let status = 0;
  while (Date.now() - started < 20_000 && status !== 200) {
    try {
      status = (await fetch("http://127.0.0.1:8787/api/status")).status;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  if (status !== 200) fail("installed bridge did not answer /api/status");
  console.log(`setup smoke passed (${names.length} zip entries, bridge answered)`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  if (bridge?.pid) spawnSync("taskkill", ["/T", "/F", "/PID", String(bridge.pid)], { stdio: "ignore" });
  await new Promise((resolve) => setTimeout(resolve, 500));
  fs.rmSync(tmp, { recursive: true, force: true });
}
