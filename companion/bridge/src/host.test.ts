import assert from "node:assert/strict";
import dgram from "node:dgram";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { isLoopbackAddress } from "./playlink/access.ts";
import { qrAscii, qrMatrix } from "./qr.ts";
import { createBridge } from "./server.ts";
import { explainListenError, listenBridge } from "./startup.ts";
import { PLAYLINK_CLIENT_PORT } from "./config.ts";
import { renderHostPage } from "./host-page.ts";
import { bridgeStatus } from "./status.ts";

const JOIN = "ABCD2345";

test("host page warns to plug in the charger only while energy saver is on", () => {
  const base = { joinCode: JOIN, urls: ["http://192.168.1.20:8787/#k=ABCD2345"], status: bridgeStatus() };
  assert.match(renderHostPage({ ...base, energySaver: true }), /id="energySaver"[\s\S]*Podłącz ładowarkę/);
  assert.doesNotMatch(renderHostPage({ ...base, energySaver: false }), /id="energySaver"/);
  assert.doesNotMatch(renderHostPage({ ...base, energySaver: null }), /id="energySaver"/);
});

test("loopback check ignores the IPv4-mapped prefix", () => {
  assert.equal(isLoopbackAddress("127.0.0.1"), true);
  assert.equal(isLoopbackAddress("::ffff:127.0.0.1"), true);
  assert.equal(isLoopbackAddress("::1"), true);
  assert.equal(isLoopbackAddress("192.168.1.20"), false);
});

test("QR matrix has finder cores and a quiet-sized version for a LAN URL", () => {
  const url = "http://192.168.1.20:8787/";
  const matrix = qrMatrix(url);
  assert.equal(matrix.length, 25);
  assert.equal(matrix[0][0], true);
  assert.equal(matrix[3][3], true);
  assert.equal(matrix[0][1], true);
  const picture = qrAscii(url);
  assert.ok(picture.includes("██"));
  assert.equal(qrMatrix(url).length, matrix.length);
  // The longest phone URL (join code in the fragment) still fits this encoder.
  assert.ok(qrMatrix("http://192.168.100.200:8787/#k=ABCD2345").length >= 25);
});

test("host page shows the join code and status JSON does not", async () => {
  const bridge = createBridge({ endpoints: ["127.0.0.1"], joinCode: JOIN, disableUpdateCheck: true });
  await listenBridge(bridge, "127.0.0.1", 0);
  const port = (bridge.server.address() as AddressInfo).port;
  try {
    const status = await fetch(`http://127.0.0.1:${port}/api/status`);
    const statusText = await status.text();
    assert.equal(status.status, 200);
    assert.equal(statusText.includes(JOIN), false);
    const parsed = JSON.parse(statusText) as { playlink: { bound: boolean }; update?: { currentVersion: string } };
    assert.equal(parsed.playlink.bound, false);
    assert.ok(parsed.update?.currentVersion);

    const host = await fetch(`http://127.0.0.1:${port}/host`);
    const html = await host.text();
    assert.equal(host.status, 200);
    assert.equal(html.includes(JOIN), true);
    assert.equal(html.includes("<svg"), true);
    assert.equal(html.includes("Zeskanuj kod telefonem"), true);
    assert.equal(html.includes("Check for Updates"), true);
    // The address shown under the QR never includes the code; the QR itself carries it.
    assert.equal(html.includes(`#k=${JOIN}`), false);

    const page = await fetch(`http://127.0.0.1:${port}/`);
    const pageHtml = await page.text();
    assert.equal(page.status, 200);
    assert.match(pageHtml, /<html/i);

    await new Promise<void>((resolve, reject) => {
      const probe = dgram.createSocket("udp4");
      probe.once("error", (error) => {
        probe.close();
        reject(error);
      });
      probe.bind(PLAYLINK_CLIENT_PORT, "127.0.0.1", () => {
        probe.close();
        resolve();
      });
    });
  } finally {
    await bridge.close();
  }
});

test("a taken HTTP port is reported without changing network settings", async () => {
  const first = createBridge({ endpoints: ["127.0.0.1"], joinCode: JOIN, disableUpdateCheck: true });
  await listenBridge(first, "127.0.0.1", 0);
  const port = (first.server.address() as AddressInfo).port;
  const second = createBridge({ endpoints: ["127.0.0.1"], joinCode: "ZZZZZZZZ", disableUpdateCheck: true });
  try {
    await assert.rejects(() => listenBridge(second, "127.0.0.1", port), (error: NodeJS.ErrnoException) => {
      assert.equal(error.code, "EADDRINUSE");
      assert.match(explainListenError(error, port), /already in use/);
      assert.match(explainListenError(error, port), /were not changed|start this one again/);
      return true;
    });
  } finally {
    await first.close();
    await second.close();
  }
});
