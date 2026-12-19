import assert from "node:assert/strict";
import type http from "node:http";
import test, { describe } from "node:test";
import { createBridge } from "./server.ts";
import { ConsoleSimulator } from "./playlink/simulator.ts";
import type { SlotProvisioner } from "./playlink/slots.ts";
import { ROOM_SCRIPT, renderHostPage } from "./host-page.ts";
import { feedSince, logLine } from "./logger.ts";

const UID_A = "a".repeat(32);
const UID_B = "b".repeat(32);

const noSlots: SlotProvisioner = {
  available: () => false,
  addSlot: async () => {
    throw new Error("tests never add addresses");
  },
  removeAll: () => {},
  lastError: () => undefined,
};

function options(extra: Record<string, unknown> = {}) {
  return {
    endpoints: ["127.0.0.1", "127.0.0.2"],
    slots: noSlots,
    joinCode: "TABLE01",
    probeIntervalMs: 40,
    connectTimeoutMs: 1200,
    ackTimeoutMs: 600,
    detachGraceMs: 250,
    disableUpdateCheck: true,
    settingsFile: null,
    ...extra,
  };
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("no port");
      resolve(address.port);
    });
  });
}

async function waitFor(check: () => boolean | Promise<boolean>, label: string, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function join(port: number, uid: string, consolePort: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/session`);
  const frames: Record<string, unknown>[] = [];
  ws.addEventListener("message", (event) => frames.push(JSON.parse(String(event.data)) as Record<string, unknown>));
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new Error("websocket failed")), { once: true });
  });
  ws.send(JSON.stringify({ type: "bridge.join", code: "TABLE01", uid, consoleHost: "127.0.0.1", consolePort }));
  await waitFor(() => frames.some((f) => f.type === "bridge.state" && f.connection === "assigned"), `assignment for ${uid}`);
  return { ws, frames };
}

function hostPost(port: number, path: string, body: unknown = {}, withHeader = true) {
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: withHeader ? { "Content-Type": "application/json", "X-KIP-Host": "1" } : { "Content-Type": "text/plain" },
    body: JSON.stringify(body),
  });
}

async function room(port: number) {
  const response = await fetch(`http://127.0.0.1:${port}/api/host/room`);
  return (await response.json()) as {
    players: { uid: string; playerId: number | null; name: string; online: boolean }[];
    settings: { autoReset: boolean };
    autoResetPending: boolean;
  };
}

/** A JPEG-shaped buffer as big as a phone selfie (89 KB = 91 fragments of 1002 bytes). */
function selfie(bytes = 89_000): Buffer {
  const jpeg = Buffer.alloc(bytes, 0x11);
  jpeg[0] = 0xff;
  jpeg[1] = 0xd8;
  jpeg[2] = 0xff;
  jpeg[3] = 0xe0;
  return jpeg;
}

async function confirmAvatar(sim: ConsoleSimulator, ws: WebSocket, frames: Record<string, unknown>[]) {
  ws.send(JSON.stringify({
    type: "bridge.command",
    message: { TypeString: "KnowledgeIsPower.ClientRequestAvatarMessage", RequestID: "1", AvatarID: "SPACEMAN", Request: true },
  }));
  await waitFor(() => sim.client("127.0.0.1")?.messages.some((m) => m.AvatarID === "SPACEMAN") === true, "avatar request");
  sim.sendMessage("127.0.0.1", {
    TypeString: "KnowledgeIsPower.ServerAvatarRequestResponseMessage",
    RequestID: "1",
    AvatarID: "SPACEMAN",
    Available: true,
  });
  await waitFor(
    () => frames.some((f) => f.type === "bridge.event" && (f.message as { TypeString?: string })?.TypeString === "KnowledgeIsPower.ServerAvatarRequestResponseMessage"),
    "avatar confirmed",
  );
}

describe("lost selfie fragments (live bug 2026-12-19: the game waited minutes for one photo)", () => {
  test("fragments the console NACKs are sent again and the selfie arrives whole", async () => {
    const sim = await ConsoleSimulator.listen();
    const bridge = createBridge(options({ endpoints: ["127.0.0.1"] }));
    const port = await listen(bridge.server);
    try {
      const { ws, frames } = await join(port, UID_A, sim.port);
      await confirmAvatar(sim, ws, frames);
      // Like the PS4: everything from fragment 29 on got lost, apart from the last one.
      sim.loseFragments = Array.from({ length: 52 }, (_, i) => 29 + i);
      const jpeg = selfie();
      ws.send(JSON.stringify({ type: "bridge.portrait", playerName: "Iroh", imageBase64: jpeg.toString("base64") }));
      await waitFor(() => sim.nacksSent.length === 1, "console NACK");
      assert.equal(sim.nacksSent[0].missing.length, 52);
      await waitFor(() => (sim.client("127.0.0.1")?.jpegs.length ?? 0) >= 2, "both portrait copies arrive", 5000);
      const received = sim.client("127.0.0.1")?.jpegs ?? [];
      assert.ok(received.every((copy) => copy.equals(jpeg)), "the console got the same bytes the phone sent");
      assert.equal(frames.some((f) => f.type === "bridge.error" && f.code === "nack"), false, "no error reaches the phone");
      assert.equal(frames.some((f) => f.type === "bridge.notice" && f.code === "nack_resent"), true);
    } finally {
      await bridge.close();
      await sim.close();
    }
  });
});

describe("PC page room controls", () => {
  test("the room lists players; Wyrzuć sends one phone to the waiting room without touching the other", async () => {
    const sim = await ConsoleSimulator.listen();
    const bridge = createBridge(options());
    const port = await listen(bridge.server);
    try {
      const a = await join(port, UID_A, sim.port);
      const b = await join(port, UID_B, sim.port);
      await waitFor(async () => (await room(port)).players.length === 2, "two players listed");
      const before = await room(port);
      assert.ok(before.players.every((p) => p.online && p.playerId !== null));

      const kicked = await hostPost(port, "/api/host/kick", { uid: UID_A });
      assert.equal(kicked.status, 200);
      await waitFor(() => a.frames.some((f) => f.type === "bridge.kicked" && f.reason === "kicked"), "kicked frame");
      await waitFor(() => a.frames.some((f) => f.type === "bridge.state" && f.connection === "closed"), "phone A closed");
      const after = await room(port);
      assert.deepEqual(after.players.map((p) => p.uid), [UID_B]);
      assert.equal(b.frames.some((f) => f.type === "bridge.kicked"), false);

      const unknown = await hostPost(port, "/api/host/kick", { uid: "c".repeat(32) });
      assert.equal(unknown.status, 404);
    } finally {
      await bridge.close();
      await sim.close();
    }
  });

  test("Nowa gra clears the whole room and frees every address", async () => {
    const sim = await ConsoleSimulator.listen();
    const bridge = createBridge(options());
    const port = await listen(bridge.server);
    try {
      const a = await join(port, UID_A, sim.port);
      const b = await join(port, UID_B, sim.port);
      const response = await hostPost(port, "/api/host/reset");
      const body = (await response.json()) as { removed: number };
      assert.equal(body.removed, 2);
      for (const phone of [a, b]) {
        await waitFor(() => phone.frames.some((f) => f.type === "bridge.kicked" && f.reason === "room_reset"), "room_reset frame");
      }
      assert.equal((await room(port)).players.length, 0);
      const status = (await (await fetch(`http://127.0.0.1:${port}/api/status`)).json()) as { sessions: { active: number; free: number } };
      assert.equal(status.sessions.active, 0);
      assert.equal(status.sessions.free, 2);
      // The same phone can come straight back in.
      await join(port, UID_A, sim.port);
    } finally {
      await bridge.close();
      await sim.close();
    }
  });

  test("room buttons need the page's own header, so another website cannot press them", async () => {
    const sim = await ConsoleSimulator.listen();
    const bridge = createBridge(options());
    const port = await listen(bridge.server);
    try {
      await join(port, UID_A, sim.port);
      const forged = await hostPost(port, "/api/host/reset", {}, false);
      assert.equal(forged.status, 403);
      assert.equal((await room(port)).players.length, 1);
    } finally {
      await bridge.close();
      await sim.close();
    }
  });

  test("auto reset: after the console ends the game, the room empties by itself", async () => {
    const sim = await ConsoleSimulator.listen();
    const bridge = createBridge(options({ autoResetDelayMs: 150 }));
    const port = await listen(bridge.server);
    try {
      const a = await join(port, UID_A, sim.port);
      const b = await join(port, UID_B, sim.port);
      const set = await hostPost(port, "/api/host/settings", { autoReset: true });
      assert.deepEqual(((await set.json()) as { settings: unknown }).settings, { autoReset: true });
      // A normal "continue" does nothing.
      sim.sendMessage("127.0.0.1", { TypeString: "ClientQuizCommandMessage", action: 4, time: 0 });
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal((await room(port)).players.length, 2);
      // Game over (quiz action 15), sent to every phone.
      for (const address of sim.addresses()) sim.sendMessage(address, { TypeString: "ClientQuizCommandMessage", action: 15, time: 0 });
      await waitFor(async () => (await room(port)).autoResetPending || (await room(port)).players.length === 0, "reset scheduled");
      await waitFor(async () => (await room(port)).players.length === 0, "room cleared");
      for (const phone of [a, b]) assert.ok(phone.frames.some((f) => f.type === "bridge.kicked" && f.reason === "room_reset"));
    } finally {
      await bridge.close();
      await sim.close();
    }
  });

  test("auto reset off (the default): players stay after the game", async () => {
    const sim = await ConsoleSimulator.listen();
    const bridge = createBridge(options({ autoResetDelayMs: 100 }));
    const port = await listen(bridge.server);
    try {
      await join(port, UID_A, sim.port);
      sim.sendMessage("127.0.0.1", { TypeString: "ClientQuizCommandMessage", action: 15, time: 0 });
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal((await room(port)).players.length, 1);
    } finally {
      await bridge.close();
      await sim.close();
    }
  });
});

describe("PC page log view", () => {
  test("the log feed returns only new lines", () => {
    logLine("test", "first line");
    const all = feedSince(0);
    const last = all[all.length - 1];
    assert.equal(last.text, "[test] first line");
    logLine("test", "second line");
    assert.deepEqual(feedSince(last.n).map((line) => line.text), ["[test] second line"]);
  });

  test("the page carries the room table, the filters and the explanations", () => {
    const html = renderHostPage({
      joinCode: "TABLE01",
      urls: ["http://192.168.1.147:8787/#k=TABLE01"],
      status: {
        sessions: { active: 0, endpoints: 1, free: 1, playable: ["192.168.1.147"], used: [], skippedLinkLocal: [] },
        playlink: { bound: false },
      } as never,
    });
    for (const needle of ["playerRows", "resetRoom", "autoReset", 'data-filter="problems"', "Co jest od czego"]) {
      assert.ok(html.includes(needle), needle);
    }
    // The script is copied verbatim: its regular expressions keep their backslashes.
    assert.ok(html.includes(String.raw`/\[room\] room cleared/`));
  });

  test("log lines get a Polish explanation and the right filter", () => {
    const explain = loadExplain();
    const cases: [string, string, RegExp][] = [
      ["[playlink] P5 fc12539a 192.168.1.248 error nack: console nacked message 12 payload 00", "problem", /zgubiła/],
      ["[phone] phone 192.168.1.147 error bad_join_code: join code does not match the bridge", "problem", /stary kod QR/],
      ["[playlink] P? fc12539a 192.168.1.248 error connect_timeout: no connection ack", "problem", /nie odpowiada/],
      ["[playlink] join uid=fc12539a… allocate 192.168.1.248 preferred=- console=192.168.1.29", "player", /192\.168\.1\.248/],
      ['[playlink] P5 portrait 90823 bytes 512x512 name="Iroh" avatar=SPACEMAN', "player", /Iroh/],
      ['[P5 fc12539a 192.168.1.248] console -> ClientQuizCommandMessage {"action":15,"time":0}', "game", /KONIEC GRY/],
      ['[P6 8ee0dc19 192.168.1.250] console -> ClientEndOfGameFactCommandMessage {"action":32}', "game", /ciekawostka/],
      ['[room] kick P5 fc12539a "Iroh"', "player", /Iroh/],
    ];
    for (const [text, kind, pattern] of cases) {
      const info = explain({ text, level: "INFO" });
      assert.ok(info, text);
      assert.equal(info.kind, kind, text);
      assert.match(info.text, pattern, text);
    }
  });
});

/** Runs the page script against a tiny fake DOM and returns its explain(). */
function loadExplain(): (line: { text: string; level: string }) => { kind: string; text: string } | null {
  const node = () => ({
    textContent: "",
    value: "",
    checked: false,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild(child: unknown) {
      return child;
    },
    setAttribute() {},
    getAttribute: () => "important",
    scrollTop: 0,
    clientHeight: 0,
    scrollHeight: 0,
  });
  const nodes = new Map<string, ReturnType<typeof node>>();
  const fakeWindow: Record<string, unknown> = {};
  const fakeDocument = {
    getElementById: (id: string) => {
      if (!nodes.has(id)) nodes.set(id, node());
      return nodes.get(id);
    },
    createElement: () => node(),
    querySelectorAll: () => [],
    activeElement: null,
  };
  const fakeFetch = () => new Promise(() => {});
  const run = new Function("window", "document", "fetch", "setInterval", "setTimeout", "clearTimeout", ROOM_SCRIPT);
  run(fakeWindow, fakeDocument, fakeFetch, () => 0, () => 0, () => {});
  return fakeWindow.kipExplain as ReturnType<typeof loadExplain>;
}
