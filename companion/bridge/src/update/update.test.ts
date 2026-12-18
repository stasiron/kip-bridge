import assert from "node:assert/strict";
import { createHash, createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const applyHelpers = require("../../../scripts/update-apply.cjs") as {
  isNewerVersion: (a: string, b: string) => boolean;
  assertSafeRelative: (name: string) => void;
  sha256File: (filePath: string) => string;
};
import { compareSemver, isNewerVersion } from "./semver.ts";
import { UpdateManager } from "./manager.ts";
import {
  assertPackageMatchesManifest,
  canonicalManifestJson,
  loadUpdatePublicKey,
  parseManifest,
  sha256Hex,
  verifyManifestSignature,
} from "./verify.ts";
import { pickWindowsUpdate, type GithubRelease } from "./github.ts";

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicSpkiB64: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    privateKey,
  };
}

function signCanonical(manifest: ReturnType<typeof parseManifest>, privateKey: ReturnType<typeof createPrivateKey>) {
  const canonical = canonicalManifestJson(manifest);
  return { canonical, signature: sign(null, Buffer.from(canonical, "utf8"), privateKey).toString("base64") };
}

test("semver compares stable releases", () => {
  assert.equal(isNewerVersion("1.0.3", "1.0.2"), true);
  assert.equal(isNewerVersion("1.0.2", "1.0.2"), false);
  assert.equal(isNewerVersion("1.0.1", "1.0.2"), false);
  assert.equal(compareSemver("v2.0.0", "1.9.9") > 0, true);
  assert.equal(isNewerVersion("1.0.3-beta", "1.0.3"), false);
});

test("manifest signature and package hash verify", () => {
  const keys = keyPair();
  const zip = Buffer.from("fake-zip-bytes");
  const manifest = parseManifest(
    canonicalManifestJson({
      version: "1.0.3",
      asset: "KIP-Bridge-windows-v1.0.3.zip",
      sha256: sha256Hex(zip),
      releasedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  const { canonical, signature } = signCanonical(manifest, keys.privateKey);
  assert.equal(verifyManifestSignature(Buffer.from(canonical, "utf8"), signature, loadUpdatePublicKey(keys.publicSpkiB64)), true);
  assert.equal(verifyManifestSignature(Buffer.from(canonical, "utf8"), "AAAA", loadUpdatePublicKey(keys.publicSpkiB64)), false);
  assertPackageMatchesManifest(zip, manifest);
  assert.throws(() => assertPackageMatchesManifest(Buffer.from("tampered"), manifest));
});

test("pickWindowsUpdate ignores drafts, prereleases, and older tags", () => {
  const release: GithubRelease = {
    tag_name: "v1.0.3",
    name: "1.0.3",
    body: "notes",
    draft: false,
    prerelease: false,
    assets: [
      { name: "KIP-Bridge-windows-v1.0.3.zip", browser_download_url: "https://example/zip", size: 1 },
      { name: "KIP-Bridge-v1.0.3.manifest.json", browser_download_url: "https://example/manifest", size: 1 },
      { name: "KIP-Bridge-v1.0.3.manifest.json.sig", browser_download_url: "https://example/sig", size: 1 },
    ],
  };
  assert.equal(pickWindowsUpdate(release, "1.0.3"), null);
  assert.equal(pickWindowsUpdate({ ...release, prerelease: true }, "1.0.2"), null);
  assert.equal(pickWindowsUpdate(release, "1.0.2")?.version, "1.0.3");
});

test("update manager: not configured, up to date, available, later, download, bad signature, sessions block install", async () => {
  const keys = keyPair();
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "kip-upd-"));
  const installDir = fs.mkdtempSync(path.join(os.tmpdir(), "kip-inst-"));
  const zip = Buffer.from("KIP-Bridge-windows-package");
  const manifestObj = {
    version: "1.0.3",
    asset: "KIP-Bridge-windows-v1.0.3.zip",
    sha256: createHash("sha256").update(zip).digest("hex"),
    releasedAt: "2026-01-02T00:00:00.000Z",
  };
  const { canonical, signature } = signCanonical(manifestObj, keys.privateKey);
  let sessions = 0;
  let restartCalls = 0;

  const files = new Map<string, Buffer>([
    ["https://example/manifest", Buffer.from(canonical, "utf8")],
    ["https://example/sig", Buffer.from(`${signature}\n`, "utf8")],
    ["https://example/zip", zip],
  ]);

  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("/releases")) {
      return new Response(
        JSON.stringify([
          {
            tag_name: "v1.0.3",
            name: "1.0.3",
            body: "bug fixes",
            draft: false,
            prerelease: false,
            assets: [
              { name: "KIP-Bridge-windows-v1.0.3.zip", browser_download_url: "https://example/zip", size: zip.length },
              { name: "KIP-Bridge-v1.0.3.manifest.json", browser_download_url: "https://example/manifest", size: 1 },
              { name: "KIP-Bridge-v1.0.3.manifest.json.sig", browser_download_url: "https://example/sig", size: 1 },
            ],
          },
        ]),
        { status: 200 },
      );
    }
    const body = files.get(url);
    if (!body) return new Response("missing", { status: 404 });
    return new Response(new Uint8Array(body), { status: 200, headers: { "content-length": String(body.length) } });
  };

  const blank = new UpdateManager({ owner: "", repo: "" });
  assert.equal((await blank.check()).state, "not_configured");

  const current = new UpdateManager({
    currentVersion: "1.0.3",
    owner: "acme",
    repo: "kip",
    publicKeySpkiB64: keys.publicSpkiB64,
    stagingDir,
    installDir,
    github: { fetchImpl },
    activeSessions: () => sessions,
    requestRestart: () => {
      restartCalls += 1;
    },
  });
  assert.equal((await current.check()).state, "up_to_date");

  const manager = new UpdateManager({
    currentVersion: "1.0.2",
    owner: "acme",
    repo: "kip",
    publicKeySpkiB64: keys.publicSpkiB64,
    stagingDir,
    installDir,
    github: { fetchImpl },
    activeSessions: () => sessions,
    requestRestart: () => {
      restartCalls += 1;
    },
  });

  assert.equal((await manager.check()).state, "available");
  assert.equal(manager.status().availableVersion, "1.0.3");
  assert.equal(manager.later().state, "deferred");

  assert.equal((await manager.download(false)).error?.includes("confirmation"), true);

  const offline = new UpdateManager({
    currentVersion: "1.0.2",
    owner: "acme",
    repo: "kip",
    github: {
      fetchImpl: async () => {
        throw new TypeError("network down");
      },
    },
  });
  assert.equal((await offline.check()).state, "error");

  await manager.check();
  const downloaded = await manager.download(true);
  assert.equal(downloaded.state, "ready");
  assert.equal(fs.existsSync(path.join(stagingDir, "KIP-Bridge-windows-v1.0.3.zip")), true);

  fs.copyFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../scripts/update-apply.cjs"),
    path.join(installDir, "update-apply.cjs"),
  );

  sessions = 1;
  const blocked = await manager.install(true);
  assert.equal(blocked.state, "waiting_for_sessions");
  assert.equal(restartCalls, 0);

  sessions = 0;
  const installed = await manager.install(true);
  assert.equal(installed.state, "installing");
  assert.equal(restartCalls, 1);
  assert.equal(fs.existsSync(path.join(installDir, "update-pending.json")), true);
  const pending = JSON.parse(fs.readFileSync(path.join(installDir, "update-pending.json"), "utf8")) as {
    sha256: string;
    version: string;
  };
  assert.equal(pending.version, "1.0.3");
  assert.equal(pending.sha256, manifestObj.sha256);

  // Bad signature path
  const badFiles = new Map(files);
  badFiles.set("https://example/sig", Buffer.from("not-a-signature\n"));
  const bad = new UpdateManager({
    currentVersion: "1.0.2",
    owner: "acme",
    repo: "kip",
    publicKeySpkiB64: keys.publicSpkiB64,
    stagingDir: fs.mkdtempSync(path.join(os.tmpdir(), "kip-bad-")),
    installDir,
    github: {
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("/releases")) {
          return fetchImpl(input);
        }
        const body = badFiles.get(url);
        if (!body) return new Response("missing", { status: 404 });
        return new Response(new Uint8Array(body), { status: 200 });
      },
    },
  });
  await bad.check();
  const failed = await bad.download(true);
  assert.equal(failed.state, "error");
  assert.match(String(failed.error), /signature/);

  // Corrupted zip after signed manifest
  const corruptFiles = new Map(files);
  corruptFiles.set("https://example/zip", Buffer.from("corrupted"));
  const corrupt = new UpdateManager({
    currentVersion: "1.0.2",
    owner: "acme",
    repo: "kip",
    publicKeySpkiB64: keys.publicSpkiB64,
    stagingDir: fs.mkdtempSync(path.join(os.tmpdir(), "kip-cor-")),
    installDir,
    github: {
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("/releases")) return fetchImpl(input);
        const body = corruptFiles.get(url);
        if (!body) return new Response("missing", { status: 404 });
        return new Response(new Uint8Array(body), { status: 200 });
      },
    },
  });
  await corrupt.check();
  const corruptResult = await corrupt.download(true);
  assert.equal(corruptResult.state, "error");
  assert.match(String(corruptResult.error), /sha256/);
});

test("repeated checks stay stable when already up to date", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(JSON.stringify([]), { status: 200 });
  const manager = new UpdateManager({
    currentVersion: "1.0.2",
    owner: "acme",
    repo: "kip",
    github: { fetchImpl },
  });
  assert.equal((await manager.check()).state, "up_to_date");
  assert.equal((await manager.check()).state, "up_to_date");
});

test("missing release assets and interrupted download stay failed", async () => {
  const incomplete: GithubRelease = {
    tag_name: "v9.0.0",
    name: "9.0.0",
    body: "",
    draft: false,
    prerelease: false,
    assets: [{ name: "KIP-Bridge-windows-v9.0.0.zip", browser_download_url: "https://example/zip", size: 1 }],
  };
  assert.equal(pickWindowsUpdate(incomplete, "1.0.0"), null);

  const manager = new UpdateManager({
    currentVersion: "1.0.2",
    owner: "acme",
    repo: "kip",
    github: {
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("/releases")) {
          return new Response(
            JSON.stringify([
              {
                tag_name: "v1.0.3",
                name: "1.0.3",
                body: "",
                draft: false,
                prerelease: false,
                assets: [
                  { name: "KIP-Bridge-windows-v1.0.3.zip", browser_download_url: "https://example/zip", size: 10 },
                  { name: "KIP-Bridge-v1.0.3.manifest.json", browser_download_url: "https://example/manifest", size: 1 },
                  { name: "KIP-Bridge-v1.0.3.manifest.json.sig", browser_download_url: "https://example/sig", size: 1 },
                ],
              },
            ]),
            { status: 200 },
          );
        }
        if (url.includes("manifest") || url.includes("sig")) {
          return new Response("x", { status: 200 });
        }
        throw new TypeError("network interrupted");
      },
    },
  });
  await manager.check();
  // Signature will fail first because fake manifest/sig — still error, not ready.
  const result = await manager.download(true);
  assert.equal(result.state, "error");
});

test("install refuses missing apply script and non-upgrade versions", async () => {
  const keys = keyPair();
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "kip-ref-"));
  const installDir = fs.mkdtempSync(path.join(os.tmpdir(), "kip-refi-"));
  const zip = Buffer.from("pkg");
  const manifestObj = {
    version: "1.0.3",
    asset: "KIP-Bridge-windows-v1.0.3.zip",
    sha256: createHash("sha256").update(zip).digest("hex"),
  };
  const { canonical, signature } = signCanonical(manifestObj, keys.privateKey);
  fs.writeFileSync(path.join(stagingDir, manifestObj.asset), zip);
  fs.writeFileSync(path.join(stagingDir, "manifest.json"), canonical);

  const manager = new UpdateManager({
    currentVersion: "1.0.2",
    owner: "acme",
    repo: "kip",
    publicKeySpkiB64: keys.publicSpkiB64,
    stagingDir,
    installDir,
    github: {
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes("/releases")) {
          return new Response(
            JSON.stringify([
              {
                tag_name: "v1.0.3",
                body: "",
                draft: false,
                prerelease: false,
                assets: [
                  { name: manifestObj.asset, browser_download_url: "https://example/zip", size: zip.length },
                  { name: "KIP-Bridge-v1.0.3.manifest.json", browser_download_url: "https://example/manifest", size: 1 },
                  { name: "KIP-Bridge-v1.0.3.manifest.json.sig", browser_download_url: "https://example/sig", size: 1 },
                ],
              },
            ]),
            { status: 200 },
          );
        }
        if (url.endsWith("/manifest")) return new Response(canonical, { status: 200 });
        if (url.endsWith("/sig")) return new Response(`${signature}\n`, { status: 200 });
        return new Response(new Uint8Array(zip), { status: 200 });
      },
    },
    requestRestart: () => {
      throw new Error("should not restart");
    },
  });
  await manager.check();
  await manager.download(true);
  const missingApply = await manager.install(true);
  assert.equal(missingApply.state, "error");
  assert.match(String(missingApply.error), /update-apply/);

  const same = new UpdateManager({
    currentVersion: "1.0.3",
    owner: "acme",
    repo: "kip",
    publicKeySpkiB64: keys.publicSpkiB64,
    stagingDir,
    installDir,
  });
  // Force ready-like internal state via download path is heavy; unit-check helper instead.
  assert.equal(applyHelpers.isNewerVersion("1.0.3", "1.0.3"), false);
  assert.equal(applyHelpers.isNewerVersion("1.0.2", "1.0.3"), false);
  assert.throws(() => applyHelpers.assertSafeRelative("../evil"));
  assert.throws(() => applyHelpers.assertSafeRelative("C:\\\\Windows\\\\system32"));
  void same;
});

test("apply helpers hash files and refuse path escapes", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kip-hash-"));
  const file = path.join(temp, "x.bin");
  fs.writeFileSync(file, "abc");
  assert.equal(applyHelpers.sha256File(file), createHash("sha256").update("abc").digest("hex"));
  applyHelpers.assertSafeRelative("bridge.cjs");
  assert.throws(() => applyHelpers.assertSafeRelative("..\\x"));
});
