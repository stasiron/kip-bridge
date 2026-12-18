# KIP-Bridge GitHub updates

Updates are optional and never download or install without an explicit click on the loopback host page (`http://127.0.0.1:8787/host`).

## What ships in the client

- Embedded semver (`APP_VERSION` in `bridge/src/update/config.ts`, also `VERSION.txt` in the Windows folder).
- An ed25519 **public** key used to verify release manifests (also copied into `update-config.json`).
- `update-apply.cjs`, run only after the user confirms install and no PlayLink session is active.

The client does **not** contain a GitHub personal access token. Public repositories work with anonymous API calls.

Default release repo: `stasiron/kip-bridge`.

## Signing-key continuity (v1.0.3 fielded clients)

Fielded `v1.0.3` clients embed public key fingerprint `d14ca5e0d2d89a4c` (SHA-256 of SPKI DER, first 16 hex chars).

Only signatures from the matching private key will verify. **Do not generate a new key and ship it in a patch** unless you also ship a migration that trusts both keys (requires an explicit product decision).

### Where the private key must live

| Location | Status |
| --- | --- |
| Git repository | **Forbidden** |
| Chat / logs / CI stdout | **Forbidden** |
| `%LOCALAPPDATA%\KIP-Bridge-Publisher\update-signing-key.pkcs8.b64` | Preferred on the publisher PC |
| Env `KIP_UPDATE_PRIVATE_KEY_PKCS8_B64` | OK for one signing session |
| GitHub Actions secret `KIP_UPDATE_PRIVATE_KEY_PKCS8_B64` | Optional; set only with explicit approval |

Persist from a shell that already has the env var (never prints the key):

```bash
cd companion
node scripts/persist-update-key.mjs
# optional, only when you approve storing in GitHub Actions:
# node scripts/persist-update-key.mjs --github-secret
```

`sign-release.mjs` loads LocalAppData when the env var is unset, and refuses keys that do not match the embedded public key.

### If the private key is lost

Existing installs will reject any newly signed manifests. Safe migration options (all need operator approval):

1. Recover the original private key from the publisher machine / password manager.
2. Publish a **manual** download notice (README / release text) while building a new client that embeds a new public key as `v1.0.4+`, knowing `v1.0.3` auto-update stops working.
3. Dual-trust migration (code change): ship a build that accepts old **or** new public keys, release that build as a forced manual upgrade first, then rotate.

Never silently replace the embedded public key and expect old clients to update.

## Publish a release (manual)

1. Bump `APP_VERSION` in `bridge/src/update/config.ts`.
2. From `companion/`: `npm run package:win`.
3. Sign:

```bash
node scripts/sign-release.mjs --zip release/KIP-Bridge-windows.zip --version X.Y.Z --out release/
```

4. Create a GitHub **Release** (not draft, not prerelease) tagged `vX.Y.Z`.
5. Upload exactly:
   - `KIP-Bridge-windows-vX.Y.Z.zip`
   - `KIP-Bridge-vX.Y.Z.manifest.json`
   - `KIP-Bridge-vX.Y.Z.manifest.json.sig`
   - `KIP-Bridge-Setup.exe` (fixed name, no version, so `releases/latest/download/KIP-Bridge-Setup.exe` works)
   - `install.ps1` (fixed name; `irm https://github.com/stasiron/kip-bridge/releases/latest/download/install.ps1 | iex`)

   Both come from `npm run package:win` (`release/KIP-Bridge-Setup.exe`, `release/install.ps1`). The auto-updater ignores them; it uses only the versioned zip and manifest.

## Client behaviour

1. Startup may check GitHub in the background. Failures are silent for play.
2. Newer stable release → host page offers **Update Now** / **Later**.
3. **Later** closes the prompt; no download.
4. **Update Now** downloads manifest, verifies ed25519 signature, downloads zip, verifies sha256, stages files.
5. **Install & Restart** only when `sessions.active === 0`. Writes `update-pending.json` (includes sha256), spawns `update-apply.cjs`, exits.
6. Apply re-hashes the zip, refuses non-upgrades, backs up the install, copies, verifies `VERSION.txt`, restores backup on failure, writes `update-result.json`.

States: `available` → `downloading` → `ready` (verified+staged) → `waiting_for_sessions` / `installing` → apply → **running** (new `VERSION.txt`).

## Checklist for v1.0.4+

`APP_VERSION` is the single version source: `package-win.mjs` reads it for `VERSION.txt`.

- [ ] Publisher private key available (LocalAppData or env); `persist-update-key` fingerprint matches embedded key
- [ ] Bump `APP_VERSION` to the new semver
- [ ] `npm test` and `npm run verify` pass
- [ ] `npm run package:win`
- [ ] Confirm `release/KIP-Bridge/VERSION.txt` and `update-config.json` (owner/repo/publicKey)
- [ ] `node scripts/sign-release.mjs --version X.Y.Z`
- [ ] Confirm the five asset filenames match the list above
- [ ] Create GitHub Release (stable) and upload all five assets — do not publish from an agent unless asked
- [ ] `npm run test:setup` passes (Setup.exe installs to a temp dir, bridge answers, zip entries use `/`)
- [ ] Real install with UAC on a test PC: Install, second phone gets a slot, Wyłącz removes it (not automated)
- [ ] Smoke: older client check → available; download → ready; install with no sessions; new process reports new version and `up_to_date`
- [ ] Confirm PlayStation hardware status remains UNVERIFIED unless `real-device-test.md` says PASS

## Limits

- Simulator / unit / temp-dir apply tests are not a PlayStation result.
- Full WinForms UI click-through of Install & Restart may still need a manual pass on a real desktop session.
- Downgrade is refused (`isNewerVersion` in manager and apply).
