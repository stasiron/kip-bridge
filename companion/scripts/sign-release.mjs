/**
 * Build a signed update manifest for a Windows zip.
 *
 * Private key resolution (never logged):
 *   1. KIP_UPDATE_PRIVATE_KEY_PKCS8_B64 env
 *   2. %LOCALAPPDATA%\KIP-Bridge-Publisher\update-signing-key.pkcs8.b64
 *
 * Usage:
 *   node scripts/sign-release.mjs --zip release/KIP-Bridge-windows.zip --version 1.0.4 --out release/
 *
 * Does not publish. Upload the zip, manifest, and .sig as GitHub Release assets.
 */
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EMBEDDED_PUBLIC_SPKI_B64 = "MCowBQYDK2VwAyEA9og+hVv0IPxdtjSigTaeUL5m3yEl5wbv36rReh2TySw=";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOCAL_KEY = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
  "KIP-Bridge-Publisher",
  "update-signing-key.pkcs8.b64",
);

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function loadPrivateKeyB64() {
  const fromEnv = process.env.KIP_UPDATE_PRIVATE_KEY_PKCS8_B64?.trim();
  if (fromEnv) return { source: "env", material: fromEnv };
  if (fs.existsSync(LOCAL_KEY)) {
    return { source: "localappdata", material: fs.readFileSync(LOCAL_KEY, "utf8").trim() };
  }
  return null;
}

const zipPath = path.resolve(arg("--zip") ?? path.join(root, "release", "KIP-Bridge-windows.zip"));
const version = (arg("--version") ?? "").replace(/^v/, "");
const outDir = path.resolve(arg("--out") ?? path.join(root, "release"));
const loaded = loadPrivateKeyB64();

if (!version) {
  console.error("Pass --version X.Y.Z");
  process.exit(1);
}
if (!loaded) {
  console.error("No publisher private key found.");
  console.error("Set KIP_UPDATE_PRIVATE_KEY_PKCS8_B64 or run: node scripts/persist-update-key.mjs");
  process.exit(1);
}
if (!fs.existsSync(zipPath)) {
  console.error(`Zip not found: ${zipPath}`);
  process.exit(1);
}

const privateKey = createPrivateKey({
  key: Buffer.from(loaded.material, "base64"),
  format: "der",
  type: "pkcs8",
});
const derivedSpki = createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64");
if (derivedSpki !== EMBEDDED_PUBLIC_SPKI_B64) {
  console.error("REFUSED: signing key does not match the embedded client public key.");
  process.exit(1);
}

const zipBytes = fs.readFileSync(zipPath);
const sha256 = createHash("sha256").update(zipBytes).digest("hex");
const asset = `KIP-Bridge-windows-v${version}.zip`;
const manifest = {
  version,
  asset,
  sha256,
  releasedAt: new Date().toISOString(),
};
const canonical = `${JSON.stringify({
  version: manifest.version,
  asset: manifest.asset,
  sha256: manifest.sha256,
  releasedAt: manifest.releasedAt,
})}\n`;

const signature = sign(null, Buffer.from(canonical, "utf8"), privateKey).toString("base64");

fs.mkdirSync(outDir, { recursive: true });
const versionedZip = path.join(outDir, asset);
if (path.resolve(zipPath) !== path.resolve(versionedZip)) {
  fs.copyFileSync(zipPath, versionedZip);
}
const manifestPath = path.join(outDir, `KIP-Bridge-v${version}.manifest.json`);
const sigPath = `${manifestPath}.sig`;
fs.writeFileSync(manifestPath, canonical);
fs.writeFileSync(sigPath, `${signature}\n`);

console.log(`key_source=${loaded.source}`);
console.log(`Wrote ${versionedZip}`);
console.log(`Wrote ${manifestPath}`);
console.log(`Wrote ${sigPath}`);
console.log("Upload all three as GitHub Release assets. Do not publish the private key.");
