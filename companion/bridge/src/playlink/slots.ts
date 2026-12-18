import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Extra host IPv4 addresses for extra phones. The console replies to <client IP>:9060, so each
 * phone needs its own address on the PC. Adding one needs admin rights, so the installer registers
 * scheduled tasks (run as SYSTEM, no arguments) that the bridge triggers.
 * Task names and file paths are the contract with scripts/installer/kip-net.ps1.
 */
export interface SlotProvisioner {
  available(): boolean;
  /** Ask the privileged task to add a temporary address on the console's subnet. */
  addSlot(consoleHost: string): Promise<void>;
  /** Remove every address this bridge added. Synchronous so it can run on exit. */
  removeAll(): void;
  lastError(): string | undefined;
}

const ADD_TASK = "\\KIP-Bridge\\AddSlot";
const REMOVE_TASK = "\\KIP-Bridge\\RemoveSlots";
const AVAILABLE_CACHE_MS = 30_000;

function dataDir(): string {
  return path.join(process.env.ProgramData ?? "C:\\ProgramData", "KIP-Bridge");
}

export class WindowsSlotProvisioner implements SlotProvisioner {
  private cached: { value: boolean; at: number } | null = null;

  available(): boolean {
    if (process.platform !== "win32" || process.env.KIP_SLOTS === "off") return false;
    const now = Date.now();
    if (this.cached && now - this.cached.at < AVAILABLE_CACHE_MS) return this.cached.value;
    const query = spawnSync("schtasks", ["/Query", "/TN", ADD_TASK], { windowsHide: true, stdio: "ignore" });
    const value = query.status === 0;
    this.cached = { value, at: now };
    return value;
  }

  addSlot(consoleHost: string): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
        fs.writeFileSync(path.join(dataDir(), "slot-request.json"), JSON.stringify({ consoleHost }));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      const child = spawn("schtasks", ["/Run", "/TN", ADD_TASK], { windowsHide: true, stdio: "ignore" });
      child.once("error", reject);
      child.once("exit", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`schtasks /Run ${ADD_TASK} exited with code ${code}`));
      });
    });
  }

  removeAll(): void {
    if (process.platform !== "win32" || process.env.KIP_SLOTS === "off") return;
    // A missing task is normal for zip installs; the exit code is deliberately ignored.
    spawnSync("schtasks", ["/Run", "/TN", REMOVE_TASK], { windowsHide: true, stdio: "ignore" });
  }

  lastError(): string | undefined {
    try {
      const state = JSON.parse(fs.readFileSync(path.join(dataDir(), "slots.json"), "utf8")) as { lastError?: unknown };
      return typeof state.lastError === "string" && state.lastError ? state.lastError : undefined;
    } catch {
      return undefined;
    }
  }
}
