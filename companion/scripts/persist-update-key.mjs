/**
 * Persist the publisher signing key outside the repo (LocalAppData).
 * Never prints the key. Does not upload GitHub secrets unless --github-secret
 * is passed (explicit).
 *
 * Source (first match):
 *   1. KIP_UPDATE_PRIVATE_KEY_PKCS8_B64 env
 *   2. --from <file>
 *
 * Verifies the private key derives the embedded client public key before save.
 */
import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const EMBEDDED_PUBLIC_SPKI_B64 = "MCowBQYDK2VwAyEA9og+hVv0IPxdtjSigTaeUL5m3yEl5wbv36rReh2TySw=";
const STORE_DIR = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
  "KIP-Bridge-Publisher",
);
const STORE_FILE = path.join(STORE_DIR, "update-signing-key.pkcs8.b64");

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function fingerprint(spkiB64) {
  return createHash("sha256").update(Buffer.from(spkiB64, "base64")).digest("hex").slice(0, 16);
}

function readKeyMaterial() {
  const fromFile = arg("--from");
  if (fromFile) {
    return fs.readFileSync(path.resolve(fromFile), "utf8").trim();
  }
  const fromEnv = process.env.KIP_UPDATE_PRIVATE_KEY_PKCS8_B64;
  if (fromEnv) return fromEnv.trim();
  return null;
}

const material = readKeyMaterial();
if (!material) {
  console.error("No private key in KIP_UPDATE_PRIVATE_KEY_PKCS8_B64 or --from <file>.");
  console.error("Cannot invent a replacement: fielded clients trust the embedded public key.");
  process.exit(1);
}

let derivedSpki;
try {
  const privateKey = createPrivateKey({
    key: Buffer.from(material, "base64"),
    format: "der",
    type: "pkcs8",
  });
  derivedSpki = createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64");
} catch {
  console.error("Private key material is not a valid ed25519 PKCS8 DER base64 blob.");
  process.exit(1);
}

if (derivedSpki !== EMBEDDED_PUBLIC_SPKI_B64) {
  console.error("REFUSED: private key does not match the embedded client public key.");
  console.error(`embedded_fp=${fingerprint(EMBEDDED_PUBLIC_SPKI_B64)}`);
  console.error(`derived_fp=${fingerprint(derivedSpki)}`);
  console.error("Rotating keys requires a migration release. Do not overwrite silently.");
  process.exit(1);
}

fs.mkdirSync(STORE_DIR, { recursive: true });
fs.writeFileSync(STORE_FILE, `${material}\n`, { encoding: "utf8", mode: 0o600 });
try {
  fs.chmodSync(STORE_FILE, 0o600);
} catch {
  // Windows may ignore mode; ACL still limits the user profile.
}

console.log(`Saved publisher key to ${STORE_FILE}`);
console.log(`public_fp=${fingerprint(EMBEDDED_PUBLIC_SPKI_B64)} (matches embedded client key)`);
console.log("sign-release.mjs will load this file when the env var is unset.");

if (process.argv.includes("--github-secret")) {
  console.log("Uploading to GitHub Actions secret KIP_UPDATE_PRIVATE_KEY_PKCS8_B64 …");
  const result = spawnSync(
    "gh",
    ["secret", "set", "KIP_UPDATE_PRIVATE_KEY_PKCS8_B64", "--repo", "stasiron/kip-bridge", "--body", material],
    { encoding: "utf8", shell: false },
  );
  if (result.status !== 0) {
    console.error(result.stderr || result.stdout || "gh secret set failed");
    process.exit(result.status || 1);
  }
  console.log("GitHub secret set on stasiron/kip-bridge.");
} else {
  console.log("GitHub secret not changed (pass --github-secret only with explicit approval).");
}

// Avoid leaving the root package path ambiguous for imports.
void fileURLToPath;
