import { randomInt, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { PLAYLINK_CLIENT_PORT, PLAYLINK_SERVER_PORT, SESSION_PATH } from "./config.ts";
import { renderHostPage } from "./host-page.ts";
import { isDottedIpv4, isLocalNetworkAddress, isLoopbackAddress, normalizeIp } from "./playlink/access.ts";
import { discoverConsoles } from "./playlink/discovery.ts";
import { EndpointPool, lanIpv4Addresses, lanIpv4Endpoints, type AcquireHints, type PoolDiagnostics } from "./playlink/pool.ts";
import { PlayLinkSession, type SessionEvent } from "./playlink/session.ts";
import { WindowsSlotProvisioner, type SlotProvisioner } from "./playlink/slots.ts";
import { MESSAGE_CATALOG } from "./protocol/catalog.ts";
import { MESSAGE_FIELDS } from "./protocol/schema.ts";
import { bridgeStatus, type BridgeStatus } from "./status.ts";
import { contentType, resolveStatic } from "./static-files.ts";
import { UpdateManager } from "./update/manager.ts";
import { resolveWebRoot } from "./web-root.ts";
import { currentLogDir, feedSince, logLine, logWarn } from "./logger.ts";
import { defaultSettingsFile, loadRoomSettings, saveRoomSettings } from "./room-settings.ts";
import { ENERGY_SAVER_HINT, energySaverOn, lastKnownEnergySaver } from "./energy-saver.ts";

const PORTRAIT_LIMIT = 400_000;
const JOIN_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** One real LAN address plus up to five temporary ones (kip-net.ps1 enforces the same limit). */
const MAX_PLAYERS = 6;
const EADDRNOTAVAIL_RETRIES = 3;

export interface BridgeOptions {
  endpoints?: string[];
  joinCode?: string;
  probeIntervalMs?: number;
  connectTimeoutMs?: number;
  ackTimeoutMs?: number;
  detachGraceMs?: number;
  discoverTimeoutMs?: number;
  webRoot?: string;
  /** Skip background GitHub check (tests). */
  disableUpdateCheck?: boolean;
  updateManager?: UpdateManager;
  installDir?: string;
  /** Adds and removes extra host addresses (tests inject a fake). */
  slots?: SlotProvisioner;
  /** How long a join waits for a new address after addSlot. */
  slotWaitMs?: number;
  slotPollMs?: number;
  /** Pause before retrying a bind that failed with EADDRNOTAVAIL (address still tentative). */
  bindRetryMs?: number;
  /** Where the PC page's options are saved; null keeps them in memory only (tests). */
  settingsFile?: string | null;
  /** With auto reset on: how long after the game ends the room is cleared. */
  autoResetDelayMs?: number;
}

/** One phone in the room, as the PC page shows it. */
export interface RoomPlayer {
  uid: string;
  playerId: number | null;
  name: string;
  avatar: string | null;
  address: string;
  connection: string;
  /** The phone page is open right now (false: it went away and has a few minutes to come back). */
  online: boolean;
}

export interface BridgeHandle {
  server: http.Server;
  joinCode: string;
  updates: UpdateManager;
  slots: SlotProvisioner;
  close: () => Promise<void>;
}

interface ManagedSession {
  session: PlayLinkSession;
  sockets: Set<WebSocket>;
  consoleHost: string;
  consolePort: number;
  retired: boolean;
  detachTimer: NodeJS.Timeout | null;
}

/**
 * The phone URL inside the QR. The join code rides in the fragment (#k=...), which the browser
 * never sends to any server; the phone page reads it, remembers it and removes it from the address.
 */
export function phoneUrl(address: string, port: number, joinCode: string): string {
  return `http://${address}:${port}/#k=${joinCode}`;
}

export function createJoinCode(): string {
  return Array.from({ length: 8 }, () => JOIN_ALPHABET[randomInt(JOIN_ALPHABET.length)]).join("");
}

export function createBridge(options: BridgeOptions = {}): BridgeHandle {
  const fixedEndpoints = options.endpoints;
  const slots = options.slots ?? new WindowsSlotProvisioner();
  // Only the real Windows provisioner depends on the scheduled task that energy saver holds back.
  const checkEnergySaver = !options.slots;
  if (checkEnergySaver) void energySaverOn();
  const pool = new EndpointPool(fixedEndpoints ?? lanIpv4Endpoints());
  const webOut = options.webRoot ?? resolveWebRoot();
  const joinCode = options.joinCode ?? createJoinCode();
  const sessions = new Map<string, ManagedSession>();
  const socketSession = new WeakMap<WebSocket, ManagedSession>();
  const socketLocalAddress = new WeakMap<WebSocket, string>();
  let joinChain: Promise<void> = Promise.resolve();
  let activeSessions = 0;
  const settingsFile = options.settingsFile === undefined ? defaultSettingsFile() : options.settingsFile;
  let roomSettings = loadRoomSettings(settingsFile);
  let autoResetTimer: NodeJS.Timeout | null = null;
  let lastPoolLog = "";
  const updates =
    options.updateManager ??
    new UpdateManager({
      installDir: options.installDir,
      activeSessions: () => activeSessions,
    });

  const refreshPool = (): PoolDiagnostics => {
    pool.resync(fixedEndpoints ?? lanIpv4Endpoints());
    const diag = pool.diagnostics();
    const summary = `playable=${diag.playable.join(",") || "-"} used=${diag.used.join(",") || "-"} free=${diag.free.join(",") || "-"} skippedLinkLocal=${diag.skippedLinkLocal.join(",") || "-"}`;
    if (!fixedEndpoints && summary !== lastPoolLog) {
      lastPoolLog = summary;
      console.log(`[playlink] endpoints ${summary}`);
    }
    return diag;
  };

  const status = (): BridgeStatus => {
    const diag = refreshPool();
    return bridgeStatus({
      activeSessions,
      endpointCount: pool.size,
      freeEndpoints: pool.free(),
      endpoints: diag,
      update: updates.status(),
    });
  };

  if (!options.disableUpdateCheck) {
    void updates.checkInBackground();
  }

  const server = http.createServer((req, res) => {
    const remote = req.socket.remoteAddress ?? "";
    if (!isLocalNetworkAddress(remote)) {
      sendJson(res, 403, { error: "not_private_network" });
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/status") {
      sendJson(res, 200, status());
      return;
    }
    if (isLoopbackAddress(remote) && url.pathname.startsWith("/api/update")) {
      void handleUpdateApi(req, res, url.pathname);
      return;
    }
    if (url.pathname.startsWith("/api/host/")) {
      // The room controls are for the PC itself, never for phones.
      if (!isLoopbackAddress(remote)) {
        sendJson(res, 404, { error: "not_found" });
        return;
      }
      void handleHostApi(req, res, url);
      return;
    }
    if ((req.method === "GET" || req.method === "HEAD") && url.pathname === "/host") {
      if (!isLoopbackAddress(remote)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
        res.end(req.method === "HEAD" ? undefined : "Not found\n");
        return;
      }
      const port = req.socket.localPort ?? 0;
      const html = renderHostPage({
        joinCode,
        urls: lanIpv4Addresses().map((address) => phoneUrl(address, port, joinCode)),
        status: status(),
        logDir: currentLogDir(),
        energySaver: checkEnergySaver ? lastKnownEnergySaver() : null,
      });
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(req.method === "HEAD" ? undefined : html);
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendJson(res, 405, { error: "method_not_allowed" });
      return;
    }
    if (!fs.existsSync(webOut)) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("Frontend export is missing. From the companion directory run: npm run build\n");
      return;
    }
    const file = locateFile(webOut, url.pathname);
    if (!file) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found\n");
      return;
    }
    res.writeHead(200, {
      "Content-Type": contentType(file),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(file).pipe(res);
  });

  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const remote = req.socket.remoteAddress ?? "";
    if (!isLocalNetworkAddress(remote)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== SESSION_PATH) {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      sockets.emit("connection", ws, req);
    });
  });

  sockets.on("connection", (ws: WebSocket, req) => {
    const local = normalizeIp(req.socket.localAddress ?? "");
    if (isDottedIpv4(local)) socketLocalAddress.set(ws, local);
    send(ws, { type: "bridge.status", ...status() });
    ws.on("message", (data) => {
      void onClientMessage(ws, data.toString());
    });
    ws.on("close", () => detach(ws));
  });

  function enqueue(task: () => Promise<void>): Promise<void> {
    const run = joinChain.then(task, task);
    joinChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function onClientMessage(ws: WebSocket, raw: string): Promise<void> {
    let frame: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("object required");
      frame = parsed as Record<string, unknown>;
    } catch (error) {
      send(ws, { type: "bridge.error", code: "bad_json", detail: error instanceof Error ? error.message : String(error) });
      return;
    }
    switch (frame.type) {
      case "bridge.join":
        await enqueue(() => join(ws, frame));
        return;
      case "bridge.discover":
        await discover(ws);
        return;
      case "bridge.command":
        command(ws, frame.message);
        return;
      case "bridge.portrait":
        portrait(ws, frame);
        return;
      case "bridge.requestImage":
        requestImage(ws, frame.guid);
        return;
      case "bridge.disconnect":
        await enqueue(() => disconnect(ws));
        return;
      case "bridge.clientLog":
        clientLog(ws, frame);
        return;
      default:
        send(ws, { type: "bridge.rejected", reason: "not_joined" });
    }
  }

  async function join(ws: WebSocket, frame: Record<string, unknown>): Promise<void> {
    if (socketSession.has(ws)) {
      send(ws, { type: "bridge.error", code: "already_joined", detail: "this socket already has a session" });
      return;
    }
    if (typeof frame.code !== "string" || !codesMatch(frame.code, joinCode)) {
      send(ws, { type: "bridge.error", code: "bad_join_code", detail: "join code does not match the bridge" });
      return;
    }
    if (typeof frame.uid !== "string" || !/^[0-9a-fA-F]{32}$/.test(frame.uid)) {
      send(ws, { type: "bridge.error", code: "bad_uid", detail: "uid must be 32 hexadecimal characters" });
      return;
    }
    if (typeof frame.consoleHost !== "string" || !isDottedIpv4(frame.consoleHost) || !isLocalNetworkAddress(frame.consoleHost)) {
      send(ws, { type: "bridge.error", code: "bad_console_address", detail: "console host must be a private IPv4 address" });
      return;
    }
    const consolePort = frame.consolePort === undefined ? PLAYLINK_SERVER_PORT : Number(frame.consolePort);
    if (!Number.isInteger(consolePort) || consolePort < 1 || consolePort > 65535) {
      send(ws, { type: "bridge.error", code: "bad_console_address", detail: "console port is out of range" });
      return;
    }
    const uid = frame.uid.toLowerCase();
    const existing = sessions.get(uid);
    if (existing && !existing.retired) {
      if (existing.consoleHost !== frame.consoleHost || existing.consolePort !== consolePort) {
        send(ws, { type: "bridge.error", code: "session_conflict", detail: "this uid is already joined to another console" });
        return;
      }
      if (existing.detachTimer) clearTimeout(existing.detachTimer);
      existing.detachTimer = null;
      existing.sockets.add(ws);
      socketSession.set(ws, existing);
      send(ws, snapshot(existing.session));
      return;
    }

    const diag = refreshPool();
    if (pool.size === 0) {
      const skipped = diag.skippedLinkLocal.length
        ? ` link-local skipped: ${diag.skippedLinkLocal.join(", ")}.`
        : "";
      send(ws, {
        type: "bridge.error",
        code: "no_lan_address",
        detail: `the bridge has no RFC1918 IPv4 address for PlayLink UDP 9060.${skipped} Connect this PC to the same Wi-Fi as the PlayStation, then join again.`,
      });
      return;
    }

    const preferred = socketLocalAddress.get(ws);
    const failedBinds = new Set<string>();
    let lastBindError = "";
    let notAvailableRetries = 0;
    const hints = (): AcquireHints => ({ preferred, consoleHost: frame.consoleHost as string, exclude: failedBinds });

    while (true) {
      let localAddress = pool.acquire(hints());
      if (!localAddress) {
        if (failedBinds.size > 0) {
          send(ws, {
            type: "bridge.error",
            code: "udp_bind_failed",
            detail: lastBindError || `UDP 9060 could not bind on any host address (tried ${[...failedBinds].join(", ")})`,
          });
          return;
        }
        localAddress = await provisionSlot(ws, frame.consoleHost, hints, diag);
        if (!localAddress) return;
      }

      console.log(
        `[playlink] join uid=${uid.slice(0, 8)}… allocate ${localAddress} preferred=${preferred ?? "-"} console=${frame.consoleHost}`,
      );

      const session = new PlayLinkSession({
        uid,
        localAddress,
        consoleHost: frame.consoleHost,
        consolePort,
        probeIntervalMs: options.probeIntervalMs,
        connectTimeoutMs: options.connectTimeoutMs,
        ackTimeoutMs: options.ackTimeoutMs,
      });
      const managed: ManagedSession = {
        session,
        sockets: new Set([ws]),
        consoleHost: frame.consoleHost,
        consolePort,
        retired: false,
        detachTimer: null,
      };
      session.onEvent = (event) => publish(managed, event);
      sessions.set(uid, managed);
      socketSession.set(ws, managed);
      activeSessions += 1;
      try {
        await session.open();
      } catch (error) {
        lastBindError = error instanceof Error ? error.message : String(error);
        console.log(`[playlink] bind failed on ${localAddress}: ${lastBindError}`);
        await abandonJoin(managed);
        // A freshly added address stays "tentative" for a moment and refuses binds with EADDRNOTAVAIL.
        if (lastBindError.includes("EADDRNOTAVAIL") && notAvailableRetries < EADDRNOTAVAIL_RETRIES) {
          notAvailableRetries += 1;
          await sleep(options.bindRetryMs ?? 1000);
          continue;
        }
        failedBinds.add(localAddress);
        continue;
      }
      if (ws.readyState !== ws.OPEN) {
        console.log(`[playlink] socket closed during open on ${localAddress}; releasing`);
        await abandonJoin(managed);
        return;
      }
      console.log(`[playlink] listening on ${localAddress}:${PLAYLINK_CLIENT_PORT}`);
      return;
    }
  }

  /**
   * Nothing free on the console's subnet: ask the privileged task for one more address and wait for it.
   * Joins are already serialized by `enqueue`, so two phones never add addresses for one seat.
   * Returns the acquired address, or null after sending the error to the phone.
   */
  async function provisionSlot(
    ws: WebSocket,
    consoleHost: string,
    hints: () => AcquireHints,
    diag: PoolDiagnostics,
  ): Promise<string | null> {
    if (activeSessions >= MAX_PLAYERS) {
      send(ws, {
        type: "bridge.error",
        code: "endpoint_exhausted",
        detail: `the bridge supports at most ${MAX_PLAYERS} players (${diag.used.join(", ") || "none free"}; free=${pool.free()})`,
      });
      return null;
    }
    if (!slots.available()) {
      send(ws, {
        type: "bridge.error",
        code: "slots_unavailable",
        detail:
          "Every host address already has a player. Adding more players needs the KIP-Bridge-Setup.exe installer, which lets the bridge add extra addresses.",
      });
      return null;
    }
    send(ws, { type: "bridge.progress", code: "adding_slot" });
    try {
      await slots.addSlot(consoleHost);
    } catch (error) {
      send(ws, {
        type: "bridge.error",
        code: "slot_add_failed",
        detail: slots.lastError() ?? (error instanceof Error ? error.message : String(error)),
      });
      return null;
    }
    const deadline = Date.now() + (options.slotWaitMs ?? 15_000);
    while (true) {
      refreshPool();
      const address = pool.acquire(hints());
      if (address) return address;
      if (Date.now() >= deadline) break;
      await sleep(options.slotPollMs ?? 500);
    }
    const saver = checkEnergySaver ? await energySaverOn() : null;
    const detail = slots.lastError() ?? (saver ? ENERGY_SAVER_HINT : "no new host address appeared on the console's network");
    // "error" keeps it in the bledy-*.log problem file as well.
    if (saver) logWarn("playlink", `slot error: no seat added while Windows energy saver is on. ${ENERGY_SAVER_HINT}`);
    send(ws, {
      type: "bridge.error",
      code: "slot_add_failed",
      detail,
    });
    return null;
  }

  async function abandonJoin(managed: ManagedSession): Promise<void> {
    await managed.session.close();
    if (!managed.retired) retire(managed);
  }

  function command(ws: WebSocket, message: unknown): void {
    const managed = socketSession.get(ws);
    if (!managed) {
      send(ws, { type: "bridge.rejected", reason: "not_joined" });
      return;
    }
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      send(ws, { type: "bridge.error", code: "bad_json", detail: "command message must be an object" });
      return;
    }
    const record = message as Record<string, unknown>;
    const typeString = record.TypeString;
    if (typeof typeString !== "string" || !MESSAGE_FIELDS[typeString]) {
      send(ws, { type: "bridge.error", code: "unknown_type", detail: String(typeString) });
      return;
    }
    const origin = MESSAGE_CATALOG.find((entry) => entry.typeString === typeString)?.origin;
    if (origin === "server") {
      send(ws, { type: "bridge.error", code: "server_message", detail: typeString });
      return;
    }
    managed.session.sendCommand(record);
  }

  /** A phone reports its own error or a step it took, so one log file shows both sides. */
  function clientLog(ws: WebSocket, frame: Record<string, unknown>): void {
    const level = frame.level === "error" ? "error" : "info";
    const text = typeof frame.message === "string" ? frame.message.slice(0, 2000) : "";
    if (!text) return;
    const managed = socketSession.get(ws);
    const who = managed
      ? `P${managed.session.playerId ?? "?"} ${managed.session.uid.slice(0, 8)}`
      : `phone ${socketLocalAddress.get(ws) ?? "?"}`;
    if (level === "error") console.log(`[phone] ${who} ${text}`);
    else logLine(`phone ${who}`, text);
  }

  function portrait(ws: WebSocket, frame: Record<string, unknown>): void {
    const managed = socketSession.get(ws);
    if (!managed) {
      send(ws, { type: "bridge.rejected", reason: "not_joined" });
      return;
    }
    if (typeof frame.playerName !== "string" || frame.playerName.length === 0) {
      send(ws, { type: "bridge.error", code: "bad_json", detail: "portrait requires playerName" });
      return;
    }
    if (typeof frame.imageBase64 !== "string") {
      send(ws, { type: "bridge.error", code: "bad_json", detail: "portrait requires imageBase64" });
      return;
    }
    const jpeg = Buffer.from(frame.imageBase64, "base64");
    if (jpeg.length > PORTRAIT_LIMIT) {
      send(ws, { type: "bridge.error", code: "image_too_large", detail: `${jpeg.length} bytes exceeds ${PORTRAIT_LIMIT}` });
      return;
    }
    const guid = typeof frame.imageGuid === "string" ? frame.imageGuid : undefined;
    console.log(
      `[playlink] P${managed.session.playerId ?? "?"} portrait ${jpeg.length} bytes ${jpegSize(jpeg)} name="${frame.playerName}" avatar=${managed.session.selectedAvatarId ?? "-"}`,
    );
    managed.session.sendPortrait(jpeg, frame.playerName, guid);
  }

  function requestImage(ws: WebSocket, guid: unknown): void {
    const managed = socketSession.get(ws);
    if (!managed) {
      send(ws, { type: "bridge.rejected", reason: "not_joined" });
      return;
    }
    if (typeof guid !== "string") {
      send(ws, { type: "bridge.error", code: "bad_json", detail: "guid must be a string" });
      return;
    }
    const jpeg = managed.session.images.get(guid);
    if (!jpeg) {
      send(ws, { type: "bridge.error", code: "unknown_image", detail: guid });
      return;
    }
    send(ws, { type: "bridge.image", guid, imageBase64: jpeg.toString("base64") });
  }

  async function discover(ws: WebSocket): Promise<void> {
    try {
      const consoles = await discoverConsoles({ timeoutMs: options.discoverTimeoutMs ?? 1200 });
      send(ws, { type: "bridge.consoles", consoles });
    } catch (error) {
      send(ws, {
        type: "bridge.error",
        code: "discover_failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function disconnect(ws: WebSocket): Promise<void> {
    const managed = socketSession.get(ws);
    if (!managed) {
      send(ws, { type: "bridge.rejected", reason: "not_joined" });
      return;
    }
    if (managed.detachTimer) clearTimeout(managed.detachTimer);
    await managed.session.close();
  }

  function detach(ws: WebSocket): void {
    const managed = socketSession.get(ws);
    if (!managed) return;
    socketSession.delete(ws);
    managed.sockets.delete(ws);
    if (managed.retired || managed.sockets.size > 0) return;
    managed.detachTimer = setTimeout(() => {
      void managed.session.close();
      // 5 minutes: a phone that reloads the page (camera app, crash, screen lock) gets its seat back.
    }, options.detachGraceMs ?? 300_000);
  }

  function roomPlayers(): RoomPlayer[] {
    return [...sessions.values()]
      .filter((managed) => !managed.retired)
      .map((managed) => {
        const s = managed.session;
        return {
          uid: s.uid,
          playerId: s.playerId,
          name: s.playerName ?? s.displayName ?? "(jeszcze bez imienia)",
          avatar: s.selectedAvatarId,
          address: s.localAddress,
          connection: s.connection,
          online: managed.sockets.size > 0,
        };
      })
      .sort((a, b) => (a.playerId ?? 99) - (b.playerId ?? 99));
  }

  /**
   * Sends one phone out of the room: its page goes back to the waiting room and does not rejoin
   * by itself, and the console sees the player leave.
   */
  async function kick(managed: ManagedSession, reason: "kicked" | "room_reset"): Promise<void> {
    if (managed.retired) return;
    console.log(
      `[room] ${reason === "kicked" ? "kick" : "reset"} P${managed.session.playerId ?? "?"} ${managed.session.uid.slice(0, 8)} "${managed.session.playerName ?? managed.session.displayName ?? "-"}"`,
    );
    for (const socket of managed.sockets) send(socket, { type: "bridge.kicked", reason });
    if (managed.detachTimer) clearTimeout(managed.detachTimer);
    await managed.session.close();
  }

  async function resetRoom(reason: "manual" | "after_game"): Promise<number> {
    if (autoResetTimer) clearTimeout(autoResetTimer);
    autoResetTimer = null;
    const everyone = [...sessions.values()].filter((managed) => !managed.retired);
    console.log(`[room] room cleared (${reason === "manual" ? "button Nowa gra" : "auto reset after the game"}): ${everyone.length} phone(s)`);
    for (const managed of everyone) await kick(managed, "room_reset");
    return everyone.length;
  }

  /** Quiz action 15: the console ended the game. With auto reset on, clear the room a bit later. */
  function noteGameEnd(event: SessionEvent): void {
    if (event.type !== "event" || event.message?.TypeString !== "ClientQuizCommandMessage") return;
    if (Number(event.message.action) !== 15) return;
    if (!roomSettings.autoReset || autoResetTimer) return;
    const delay = options.autoResetDelayMs ?? 20_000;
    console.log(`[room] game over; auto reset clears the room in ${Math.round(delay / 1000)} s`);
    autoResetTimer = setTimeout(() => {
      autoResetTimer = null;
      void resetRoom("after_game");
    }, delay);
  }

  async function handleHostApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const pathname = url.pathname;
    if (req.method === "GET" && pathname === "/api/host/room") {
      sendJson(res, 200, { players: roomPlayers(), settings: roomSettings, autoResetPending: autoResetTimer !== null });
      return;
    }
    if (req.method === "GET" && pathname === "/api/host/log") {
      sendJson(res, 200, { lines: feedSince(Number(url.searchParams.get("since") ?? 0) || 0) });
      return;
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "method_not_allowed" });
      return;
    }
    // A page on another site may POST to 127.0.0.1 too; it cannot add this header without a CORS
    // preflight, which this server never grants.
    if (req.headers["x-kip-host"] !== "1") {
      sendJson(res, 403, { error: "host_header_required" });
      return;
    }
    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      sendJson(res, 400, { error: "bad_json", detail: error instanceof Error ? error.message : String(error) });
      return;
    }
    if (pathname === "/api/host/kick") {
      const managed = typeof body.uid === "string" ? sessions.get(body.uid.toLowerCase()) : undefined;
      if (!managed || managed.retired) {
        sendJson(res, 404, { error: "unknown_player" });
        return;
      }
      await kick(managed, "kicked");
      sendJson(res, 200, { ok: true, players: roomPlayers() });
      return;
    }
    if (pathname === "/api/host/reset") {
      const removed = await resetRoom("manual");
      sendJson(res, 200, { ok: true, removed, players: roomPlayers() });
      return;
    }
    if (pathname === "/api/host/settings") {
      if (typeof body.autoReset === "boolean") {
        roomSettings = { ...roomSettings, autoReset: body.autoReset };
        saveRoomSettings(settingsFile, roomSettings);
        console.log(`[room] auto reset after each game: ${roomSettings.autoReset ? "on" : "off"}`);
        if (!roomSettings.autoReset && autoResetTimer) {
          clearTimeout(autoResetTimer);
          autoResetTimer = null;
        }
      }
      sendJson(res, 200, { ok: true, settings: roomSettings });
      return;
    }
    sendJson(res, 404, { error: "not_found" });
  }

  function publish(managed: ManagedSession, event: SessionEvent): void {
    traceEvent(managed.session, event);
    noteGameEnd(event);
    if (event.type === "closed") retire(managed);
    const frame = toFrame(event);
    if (!frame) return;
    for (const socket of managed.sockets) send(socket, frame);
  }

  function retire(managed: ManagedSession): void {
    if (managed.retired) return;
    managed.retired = true;
    if (managed.detachTimer) clearTimeout(managed.detachTimer);
    pool.release(managed.session.localAddress);
    if (sessions.get(managed.session.uid) === managed) sessions.delete(managed.session.uid);
    activeSessions = Math.max(0, activeSessions - 1);
    for (const socket of managed.sockets) socketSession.delete(socket);
  }

  async function handleUpdateApi(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): Promise<void> {
    try {
      if (req.method === "GET" && pathname === "/api/update") {
        sendJson(res, 200, updates.status());
        return;
      }
      if (req.method === "POST" && pathname === "/api/update/check") {
        sendJson(res, 200, await updates.check());
        return;
      }
      if (req.method === "POST" && pathname === "/api/update/later") {
        sendJson(res, 200, updates.later());
        return;
      }
      if (req.method === "POST" && pathname === "/api/update/download") {
        const body = await readJsonBody(req);
        sendJson(res, 200, await updates.download(body.confirm === true));
        return;
      }
      if (req.method === "POST" && pathname === "/api/update/install") {
        const body = await readJsonBody(req);
        sendJson(res, 200, await updates.install(body.confirm === true));
        return;
      }
      sendJson(res, 404, { error: "not_found" });
    } catch (error) {
      sendJson(res, 500, {
        error: "update_api_failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }

  let socketsClosed = false;
  const closeSockets = () => {
    if (socketsClosed) return;
    socketsClosed = true;
    sockets.close();
  };
  server.on("close", closeSockets);

  return {
    server,
    joinCode,
    updates,
    slots,
    close: async () => {
      if (autoResetTimer) clearTimeout(autoResetTimer);
      autoResetTimer = null;
      for (const managed of [...sessions.values()]) {
        if (managed.detachTimer) clearTimeout(managed.detachTimer);
        await managed.session.close();
      }
      for (const client of sockets.clients) client.terminate();
      closeSockets();
      if (server.listening) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  };
}

function snapshot(session: PlayLinkSession): Record<string, unknown> {
  return {
    type: "bridge.snapshot",
    connection: session.connection,
    playerId: session.playerId,
    slotId: session.slotId,
    displayName: session.displayName,
    localAddress: session.localAddress,
    decades: session.decades,
    gameId: session.gameId,
    selectedAvatarId: session.selectedAvatarId,
    avatarConfirmed: session.avatarConfirmed,
    playerName: session.playerName,
    avatars: session.avatars,
    images: [...session.images.entries()].map(([guid, jpeg]) => ({ guid, bytes: jpeg.length })),
    lastScreen: session.lastScreen,
  };
}

function toFrame(event: SessionEvent): Record<string, unknown> | null {
  switch (event.type) {
    case "state":
      return {
        type: "bridge.state",
        connection: event.connection,
        playerId: event.playerId,
        slotId: event.slotId,
        displayName: event.displayName,
        decades: event.decades,
        localAddress: event.localAddress,
      };
    case "event":
      return { type: "bridge.event", message: event.message };
    case "sent":
      return { type: "bridge.sent", messageId: event.messageId, message: event.message };
    case "image":
      return { type: "bridge.image", guid: event.guid, imageBase64: event.jpeg.toString("base64") };
    case "error":
      return { type: "bridge.error", code: event.code, detail: event.detail };
    case "notice":
      return { type: "bridge.notice", code: event.code, detail: event.detail };
    case "ack":
      return { type: "bridge.ack", messageId: event.messageId };
    case "closed":
      return { type: "bridge.state", connection: "closed" };
    default:
      return null;
  }
}

/** Names of the categories each session was offered last, for readable log lines. */
const lastCategories = new WeakMap<PlayLinkSession, string[]>();

/** Protocol trace for the log file. Never includes image bytes. */
function traceEvent(session: PlayLinkSession, event: SessionEvent): void {
  const tag = `P${session.playerId ?? "?"} ${session.uid.slice(0, 8)} ${session.localAddress}`;
  switch (event.type) {
    case "state":
      logLine(tag, `state ${event.connection} player=${event.playerId ?? "-"} slot=${event.slotId ?? "-"}`);
      return;
    case "event": {
      logLine(tag, `console -> ${describeMessage(event.message)}`);
      const choices = event.message?.CategoryChoices;
      if (event.message?.TypeString === "KnowledgeIsPower.ServerCategorySelectChoices" && Array.isArray(choices)) {
        lastCategories.set(session, choices.map((c) => String((c as { DisplayText?: unknown }).DisplayText ?? "?")));
        logLine(
          tag,
          `GRA kategorie: ${choices
            .map((c, i) => `#${i} "${(c as { DisplayText?: unknown }).DisplayText}" (drzwi ${(c as { DoorIndex?: unknown }).DoorIndex})`)
            .join(", ")}`,
        );
      }
      return;
    }
    case "sent": {
      logLine(tag, `phone  -> ${describeMessage(event.message)} (msg ${event.messageId})`);
      if (event.message?.TypeString === "KnowledgeIsPower.ClientCategorySelectChoice") {
        const index = Number(event.message.ChosenCategoryIndex);
        const names = lastCategories.get(session) ?? [];
        logLine(tag, `GRA wybór kategorii #${index} = ${index === -1 ? "(brak)" : `"${names[index] ?? "POZA LISTĄ"}"`}`);
      }
      return;
    }
    case "image":
      logLine(tag, `console -> image ${event.guid} ${event.jpeg.length} bytes`);
      return;
    case "error":
      console.log(`[playlink] ${tag} error ${event.code}: ${event.detail}`);
      return;
    case "notice":
      // A resend means the Wi-Fi lost part of a message: worth seeing in the bridge window.
      if (event.code === "nack_resent") console.log(`[playlink] ${tag} notice ${event.code}: ${event.detail}`);
      else logLine(tag, `notice ${event.code}: ${event.detail}`);
      return;
    case "closed":
      console.log(`[playlink] ${tag} session closed`);
      return;
    default:
      return;
  }
}

/** "WxH" from the first JPEG SOF marker, for the log. */
function jpegSize(jpeg: Buffer): string {
  let i = 2;
  while (i + 9 < jpeg.length) {
    if (jpeg[i] !== 0xff) return "?x?";
    const marker = jpeg[i + 1];
    const length = jpeg.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return `${jpeg.readUInt16BE(i + 7)}x${jpeg.readUInt16BE(i + 5)}${marker === 0xc2 ? " progressive" : ""}`;
    }
    i += 2 + length;
  }
  return "?x?";
}

function describeMessage(message: Record<string, unknown> | undefined): string {
  if (!message) return "(none)";
  const { TypeString: type, ...rest } = message;
  let body = "";
  try {
    body = JSON.stringify(rest);
  } catch {
    body = "";
  }
  if (body.length > 4000) body = body.slice(0, 4000) + "…";
  return `${String(type)} ${body}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function codesMatch(given: string, expected: string): boolean {
  const left = Buffer.from(given);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function send(ws: WebSocket, body: unknown): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(body));
}

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(payload);
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 64_000) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(new Error("JSON object required"));
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function locateFile(root: string, urlPath: string): string | null {
  const resolved = resolveStatic(root, urlPath);
  if (!resolved || !fs.existsSync(resolved)) return null;
  const stat = fs.statSync(resolved);
  if (stat.isDirectory()) {
    const index = resolveStatic(root, `${urlPath.replace(/\/?$/, "/")}`);
    if (!index || !fs.existsSync(index) || !fs.statSync(index).isFile()) return null;
    return index;
  }
  if (!stat.isFile()) return null;
  return resolved;
}
