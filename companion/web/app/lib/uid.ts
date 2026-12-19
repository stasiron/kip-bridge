const STORAGE_KEY = "kip.deviceUid";

function randomHex(bytes: number): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return [...buffer].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Stable 32-hex device UID for reconnect identity. */
export function getOrCreateDeviceUid(): string {
  try {
    const existing = localStorage.getItem(STORAGE_KEY);
    if (existing && /^[0-9a-f]{32}$/i.test(existing)) return existing.toLowerCase();
    const created = randomHex(16);
    localStorage.setItem(STORAGE_KEY, created);
    return created;
  } catch {
    return randomHex(16);
  }
}

const JOIN_CODE_KEY = "kip.joinCode";
const CONSOLE_KEY = "kip.console";

export interface SavedConsole {
  host: string;
  port: number;
}

/**
 * The bridge's QR opens http://<pc>:8787/#k=<JOINCODE>. Take the code from the address,
 * remember it, and strip it from the address bar so it is not shared by accident.
 */
export function takeJoinCodeFromUrl(): string | null {
  try {
    const match = /(?:^#|&)k=([A-Za-z0-9]{8})/.exec(window.location.hash);
    if (!match) return null;
    const code = match[1].toUpperCase();
    localStorage.setItem(JOIN_CODE_KEY, code);
    history.replaceState(null, "", window.location.pathname + window.location.search);
    return code;
  } catch {
    return null;
  }
}

export function savedJoinCode(): string {
  try {
    return localStorage.getItem(JOIN_CODE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function rememberJoinCode(code: string): void {
  try {
    localStorage.setItem(JOIN_CODE_KEY, code);
  } catch {
    /* ignore */
  }
}

export function forgetJoinCode(): void {
  try {
    localStorage.removeItem(JOIN_CODE_KEY);
  } catch {
    /* ignore */
  }
}

export function savedConsole(): SavedConsole | null {
  try {
    const raw = localStorage.getItem(CONSOLE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedConsole>;
    if (typeof parsed.host !== "string" || !/^\d{1,3}(\.\d{1,3}){3}$/.test(parsed.host)) return null;
    return { host: parsed.host, port: typeof parsed.port === "number" ? parsed.port : 9066 };
  } catch {
    return null;
  }
}

export function rememberConsole(value: SavedConsole): void {
  try {
    localStorage.setItem(CONSOLE_KEY, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

export function forgetConsole(): void {
  try {
    localStorage.removeItem(CONSOLE_KEY);
  } catch {
    /* ignore */
  }
}

export function rememberPlayerName(name: string): void {
  try {
    localStorage.setItem("kip.playerName", name);
  } catch {
    /* ignore */
  }
}

export function recalledPlayerName(): string {
  try {
    return localStorage.getItem("kip.playerName") ?? "";
  } catch {
    return "";
  }
}
