/**
 * Guards for the pieces that let more than one phone play. Each one broke once in a live
 * game on 2026-12-18/19; docs/laczenie-telefonow.md says why. If one of these fails, read
 * that file before changing the test.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const companion = path.resolve(here, "..", "..");
const read = (relative: string) => fs.readFileSync(path.join(companion, relative), "utf8");

const kipNet = read("scripts/installer/kip-net.ps1");
const slots = read("bridge/src/playlink/slots.ts");
const useBridge = read("web/app/lib/use-bridge.ts");

test("kip-net.ps1 passes a real null as File.Replace backup (else every AddSlot fails)", () => {
  // "" as the backup path makes .NET throw "path format is not supported": the address is
  // added but its state is never saved, and the bridge reports slot_add_failed.
  assert.match(kipNet, /\[System\.IO\.File\]::Replace\([^)]*\[NullString\]::Value\)/);
  assert.doesNotMatch(kipNet, /\[System\.IO\.File\]::Replace\([^)]*,\s*(''|""|\$null)\s*\)/);
});

test("the AddSlot task runs as SYSTEM, queues, and is allowed on battery", () => {
  assert.match(kipNet, /\$script:TaskFolder = 'KIP-Bridge'/);
  assert.match(kipNet, /\$script:TaskAdd = 'AddSlot'/);
  assert.match(kipNet, /\$script:TaskRemove = 'RemoveSlots'/);
  assert.match(kipNet, /DisallowStartIfOnBatteries = \$false/);
  assert.match(kipNet, /StopIfGoingOnBatteries = \$false/);
  assert.match(kipNet, /MultipleInstances = 1/);
  assert.match(kipNet, /RegisterTaskDefinition\(\$Name, \$def, 6, 'SYSTEM'/);
});

test("the bridge runs the same task names the installer registers", () => {
  assert.match(slots, /ADD_TASK = "\\\\KIP-Bridge\\\\AddSlot"/);
  assert.match(slots, /REMOVE_TASK = "\\\\KIP-Bridge\\\\RemoveSlots"/);
  assert.match(slots, /slot-request\.json/);
});

test("the phone gives up a refused join instead of retrying it forever", () => {
  const block = /const JOIN_REFUSED_CODES = new Set\(\[([\s\S]*?)\]\);/.exec(useBridge)?.[1] ?? "";
  for (const code of ["slot_add_failed", "slots_unavailable", "endpoint_exhausted", "join_timeout", "connect_timeout"]) {
    assert.ok(block.includes(`"${code}"`), `JOIN_REFUSED_CODES lost ${code}`);
  }
});

test("a phone back from the camera rejoins its own seat; a fresh QR waits in the lobby", () => {
  const screens = read("web/app/controller/screens.tsx");
  // The join timer must never end a session that is already playing (camera bug, 2026-12-18).
  assert.match(useBridge, /if \(joinedRef\.current\) return;/);
  assert.match(useBridge, /rememberActiveSession\(pending\.code\)/);
  // The only automatic join is into this phone's own seat.
  assert.match(screens, /if \(saved && hasActiveSession\(code\)\)/);
  assert.doesNotMatch(screens, /joinConsole\(only\.host/);
});

test("the e2e harness never drives the real slot tasks", () => {
  const harness = read("e2e/harness.mjs");
  assert.match(harness, /createBridge\(\{\s*slots: noSlots,/);
});

test("kip-net.ps1 self-test passes", { skip: process.platform !== "win32" ? "Windows only" : false }, () => {
  // SelfTest only checks pure helpers (address parsing, candidates); it never touches the
  // network, the tasks or the log.
  const shell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const run = spawnSync(
    shell,
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(companion, "scripts/installer/kip-net.ps1"), "-Action", "SelfTest"],
    { encoding: "utf8", windowsHide: true, timeout: 60_000 },
  );
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /\d+ passed, 0 failed/);
});
