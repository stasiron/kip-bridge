import { execFile } from "node:child_process";
import path from "node:path";

/**
 * Windows energy saver (battery saver) holds back the SYSTEM scheduled task that adds the
 * extra host addresses: the task stays "Queued" and a second phone cannot get a seat until
 * the laptop is on its charger. Seen live on 2026-12-19 at 16 % battery.
 */

const CACHE_MS = 30_000;
const COMMAND =
  "[void][Windows.System.Power.PowerManager,Windows.System.Power,ContentType=WindowsRuntime];" +
  "[Windows.System.Power.PowerManager]::EnergySaverStatus";

let cached: { value: boolean | null; at: number } | null = null;
let pending: Promise<boolean | null> | null = null;

function query(): Promise<boolean | null> {
  if (process.platform !== "win32") return Promise.resolve(null);
  const shell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return new Promise((resolve) => {
    execFile(
      shell,
      ["-NoProfile", "-NonInteractive", "-Command", COMMAND],
      { timeout: 8_000, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        const text = String(stdout).trim();
        // EnergySaverStatus: Disabled | Off | On
        resolve(text === "On" ? true : text === "Off" || text === "Disabled" ? false : null);
      },
    );
  });
}

/** True when Windows energy saver is on, false when off, null when unknown or not Windows. */
export function energySaverOn(): Promise<boolean | null> {
  if (cached && Date.now() - cached.at < CACHE_MS) return Promise.resolve(cached.value);
  if (!pending) {
    pending = query().then((value) => {
      cached = { value, at: Date.now() };
      pending = null;
      return value;
    });
  }
  return pending;
}

/** Last known value without waiting; starts a refresh in the background when stale. */
export function lastKnownEnergySaver(): boolean | null {
  if (!cached || Date.now() - cached.at >= CACHE_MS) void energySaverOn();
  return cached?.value ?? null;
}

export const ENERGY_SAVER_HINT =
  "Windows energy saver is on (laptop on battery). It holds back the task that adds a seat for another phone. Plug in the charger and try again.";
