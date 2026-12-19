import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Plain-text log files for debugging on real hardware.
 * One file per day in %LOCALAPPDATA%\KIP-Bridge\logs (or ~/.kip-bridge/logs elsewhere),
 * kept for KEEP_DAYS days. Everything printed with console.log / console.error is copied
 * there with a timestamp, plus the per-session protocol trace written with logLine().
 * Problems also go to bledy-YYYY-MM-DD.log together with the lines just before them.
 */
const KEEP_DAYS = 14;

let logDir: string | null = null;
let installed = false;

export function defaultLogDir(): string {
  const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), ".kip-bridge");
  return path.join(base, "KIP-Bridge", "logs");
}

export function currentLogDir(): string | null {
  return logDir;
}

function stamp(date = new Date()): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

function fileFor(date = new Date()): string | null {
  if (!logDir) return null;
  return path.join(logDir, `bridge-${stamp(date).slice(0, 10)}.log`);
}

/** Last lines of every kind, copied next to each problem in the problems file as context. */
const CONTEXT_LINES = 25;
const recent: string[] = [];
let lastProblem = "";
let lastProblemAt = 0;
let repeats = 0;

/** Lines that go to the short problems file as well as the full log. */
const PROBLEM = /\b(error|fatal|refused|timeout|crash|nack|closed|bad_\w+)\b/i;

function problemsFileFor(date = new Date()): string | null {
  if (!logDir) return null;
  return path.join(logDir, `bledy-${stamp(date).slice(0, 10)}.log`);
}

function write(file: string, text: string): void {
  try {
    fs.appendFileSync(file, text, "utf8");
  } catch {
    // A log write must never break the bridge.
  }
}

export interface FeedLine {
  /** Increasing number, for "give me what is new since n". */
  n: number;
  time: string;
  level: "INFO" | "TRACE" | "ERROR" | "FATAL";
  text: string;
}

/** Last lines for the log view on the PC page (/host). Kept in memory only. */
const FEED_SIZE = 1500;
const feed: FeedLine[] = [];
let feedCounter = 0;

function remember(level: string, text: string): void {
  const time = stamp().slice(11, 19);
  const kind = level.trim() as FeedLine["level"];
  for (const line of text.split(/\r?\n/)) {
    feedCounter += 1;
    feed.push({ n: feedCounter, time, level: kind, text: line });
  }
  while (feed.length > FEED_SIZE) feed.shift();
}

/** Lines newer than `since`, oldest first. */
export function feedSince(since = 0): FeedLine[] {
  if (since <= 0) return feed.slice();
  return feed.filter((line) => line.n > since);
}

function append(level: string, text: string): void {
  remember(level, text);
  const file = fileFor();
  if (!file) return;
  const lines = text.split(/\r?\n/).map((line) => `${stamp()} ${level} ${line}`);
  write(file, lines.join("\n") + "\n");

  const isProblem = level.trim() !== "TRACE" && (level.trim() !== "INFO" || PROBLEM.test(text));
  if (isProblem) {
    noteProblem(level, text, lines);
    return;
  }
  for (const line of lines) {
    recent.push(line);
    if (recent.length > CONTEXT_LINES) recent.shift();
  }
}

/**
 * bledy-YYYY-MM-DD.log: only problems, each with the lines that led up to it, so a crash
 * (e.g. CE-34878-0) can be read without searching the full protocol trace.
 */
function noteProblem(level: string, text: string, lines: string[]): void {
  const file = problemsFileFor();
  if (!file) return;
  const key = text.replace(/\d+/g, "#");
  const now = Date.now();
  if (key === lastProblem && now - lastProblemAt < 10_000) {
    repeats += 1;
    lastProblemAt = now;
    return;
  }
  let out = "";
  if (repeats > 0) out += `${stamp()} (poprzedni błąd powtórzył się jeszcze ${repeats}x)\n`;
  repeats = 0;
  lastProblem = key;
  lastProblemAt = now;
  out += `\n======== BŁĄD ${stamp()} ========\n`;
  if (recent.length > 0) out += "-- co działo się wcześniej --\n" + recent.join("\n") + "\n-- błąd --\n";
  out += lines.join("\n") + "\n";
  write(file, out);
  recent.length = 0;
}

/** A problem worth a look: bridge window, full log and problems file. */
export function logWarn(tag: string, message: string): void {
  console.log(`[${tag}] ${message}`);
}

function prune(): void {
  if (!logDir) return;
  const cutoff = Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000;
  try {
    for (const name of fs.readdirSync(logDir)) {
      if (!/^bridge-\d{4}-\d{2}-\d{2}\.log$/.test(name)) continue;
      const full = path.join(logDir, name);
      if (fs.statSync(full).mtimeMs < cutoff) fs.rmSync(full, { force: true });
    }
  } catch {
    // ignore
  }
}

function format(args: unknown[]): string {
  return args
    .map((arg) => {
      if (typeof arg === "string") return arg;
      if (arg instanceof Error) return arg.stack ?? arg.message;
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(" ");
}

/** Copy console output into the daily log file. Safe to call more than once. */
export function installFileLog(dir: string = defaultLogDir()): string | null {
  if (installed) return logDir;
  try {
    fs.mkdirSync(dir, { recursive: true });
    logDir = dir;
  } catch {
    logDir = null;
    return null;
  }
  installed = true;
  prune();
  const originalLog = console.log.bind(console);
  const originalError = console.error.bind(console);
  console.log = (...args: unknown[]) => {
    originalLog(...args);
    append("INFO ", format(args));
  };
  console.error = (...args: unknown[]) => {
    originalError(...args);
    append("ERROR", format(args));
  };
  process.on("uncaughtException", (error) => {
    append("FATAL", format(["uncaughtException", error]));
    originalError(error);
    process.exit(1);
  });
  process.on("unhandledRejection", (reason) => {
    append("ERROR", format(["unhandledRejection", reason]));
  });
  append("INFO ", `---- bridge start, node ${process.version}, ${os.platform()} ${os.release()} ----`);
  return logDir;
}

/** Detailed trace line: file only, not the bridge window. */
export function logLine(tag: string, message: string): void {
  append("TRACE", `[${tag}] ${message}`);
}
