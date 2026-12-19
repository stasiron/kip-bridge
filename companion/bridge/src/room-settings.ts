import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Options the operator sets on the PC page (/host). Saved next to the logs, survives restarts. */
export interface RoomSettings {
  /** After every game (console sends quiz action 15) send all phones out of the room. */
  autoReset: boolean;
}

export const DEFAULT_ROOM_SETTINGS: RoomSettings = { autoReset: false };

export function defaultSettingsFile(): string {
  const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), ".kip-bridge");
  return path.join(base, "KIP-Bridge", "settings.json");
}

export function loadRoomSettings(file: string | null): RoomSettings {
  if (!file) return { ...DEFAULT_ROOM_SETTINGS };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<RoomSettings>;
    return { autoReset: parsed.autoReset === true };
  } catch {
    return { ...DEFAULT_ROOM_SETTINGS };
  }
}

export function saveRoomSettings(file: string | null, settings: RoomSettings): void {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(settings, null, 2) + "\n", "utf8");
  } catch {
    // A settings write must never break the bridge; the choice still holds until restart.
  }
}
