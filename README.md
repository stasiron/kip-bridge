# KIP Bridge

Graj w **Knowledge is Power** (PS4/PS5, PlayLink) telefonami w przeglądarce, bez aplikacji PlayLink. Program na komputerze z Windows łączy telefony z konsolą. / Play the PlayLink quiz **Knowledge is Power** with phones in a web browser. A small Windows program connects the phones to the console.

**[⬇ Pobierz KIP-Bridge-Setup.exe (Windows)](https://github.com/stasiron/kip-bridge/releases/latest/download/KIP-Bridge-Setup.exe)**

## Instalacja

**Sposób 1 (zalecany).** Pobierz [`KIP-Bridge-Setup.exe`](https://github.com/stasiron/kip-bridge/releases/latest/download/KIP-Bridge-Setup.exe) i uruchom go. Jeśli pojawi się SmartScreen, kliknij „Więcej informacji”, potem „Uruchom mimo to”. Zgódź się na okno administratora: jest potrzebne do zapory i do obsługi kilku telefonów naraz.

**Sposób 2.** Wklej w PowerShell:

```powershell
irm https://github.com/stasiron/kip-bridge/releases/latest/download/install.ps1 | iex
```

Potem uruchom skrót „KIP Bridge” (Pulpit lub Menu Start). Telefony skanują kod QR. Każdy kolejny telefon dostaje miejsce automatycznie, do 6 graczy.

**Gdy coś nie działa**

- Komputer i konsola muszą być w tej samej sieci. Sieć dla gości zwykle nie działa.
- Kilka telefonów działa tylko po instalacji przez Setup.exe. Wersja zip obsługuje jeden telefon.
- Gra na prawdziwej PS4/PS5 jest nadal UNVERIFIED (nie sprawdzona na sprzęcie).
- Odinstalowanie: Ustawienia → Aplikacje → „KIP Bridge” → Odinstaluj.

## Install (English)

1. Download **[KIP-Bridge-Setup.exe](https://github.com/stasiron/kip-bridge/releases/latest/download/KIP-Bridge-Setup.exe)** and run it. If SmartScreen appears, click **More info** → **Run anyway** (the installer is not code-signed). Accept the administrator prompt: it adds the firewall rule and the helper that lets more than one phone join.
   Or paste into PowerShell: `irm https://github.com/stasiron/kip-bridge/releases/latest/download/install.ps1 | iex`
2. Start **KIP Bridge** from the Desktop or Start menu. Phones scan the QR code; up to 6 players.
3. The PC and the console must be on the same network (not a guest network). The portable zip on the [Releases page](https://github.com/stasiron/kip-bridge/releases/latest) works too, but supports only one phone.

Setup details, firewall ports and developer commands: [`companion/README.md`](companion/README.md). How several phones work: [`companion/docs/multiplayer.md`](companion/docs/multiplayer.md).

> **Status:** play on a real PS4 or PS5 has not been tested yet. Automated tests run against captured packets and a console simulator.

## What this repository adds

- `companion/bridge/`: PlayLink UDP session, HTTP and WebSocket API, and a host page with a join code and QR code.
- `companion/web/`: the mobile browser controller.
- `companion/scripts/installer/`: one-file Windows installer (`KIP-Bridge-Setup.exe`), `install.ps1`, uninstaller, and `kip-net.ps1`, which adds temporary extra IPv4 addresses so several phones can join.
- `companion/e2e/`: Playwright tests (Chromium and WebKit) against a console simulator, plus a smoke test of the packaged `.exe`.
- Signed, opt-in updates from GitHub Releases (`companion/docs/updates.md`).

## Based on Reverse of Power

The protocol work and the Android app in this repository come from **[Reverse of Power](https://github.com/synchrone/reverse-of-power)** by its original authors (GPL-3.0), snapshot of commit `e9543047`. The bridge reimplements the client side for a browser and does not change the upstream Kotlin sources. See [`companion/NOTICE`](companion/NOTICE). The rest of this README describes that upstream Android app.

---

## Upstream Android app: Reverse of Power

**Reverse of Power** is a free, open-source Android app that turns your phone or tablet into a controller for the PlayStation "PlayLink" party quiz games — an unofficial, community-built replacement for the original companion app, so the games stay playable now that the official app is no longer maintained.

It speaks the game's local-network protocol directly: point it at a retail copy running on a stock PS4 or PS5 on the same Wi-Fi, and play exactly as the creators intended — pick categories, race through fastest-finger trivia, link and sort answers, and sabotage your friends with power plays.

### Compatibility

Reverse of Power works with the retail party quiz title **Knowledge is Power** and its sequel **Knowledge is Power: Decades** (Decades support is a work in progress). You need a legitimately purchased copy of the game running on your own console — this app only stands in for the phone controller; it is not the game and contains none of the game.

- PS4 and PS5 compatible
- Android 8.0+
- Phone/tablet and console on the same Wi-Fi network

### Features

- **Full game support** — trivia, linking, sorting, category selection, and power plays
- **Power-play effects** — freeze, bombs, munchers, gloop, and Double Trouble combinations
- **Player profiles** — name entry, camera selfie, and avatar selection
- **Auto-discovery** — finds your console on the local network automatically
- **Mid-game reconnect** — rejoin a game in progress

### Getting Started

[**Download the latest APK**](https://github.com/synchrone/reverse-of-power/releases/latest/download/app-release.apk) or see all versions on the [upstream Releases](https://github.com/synchrone/reverse-of-power/releases) page. You can also build from source with `./gradlew assembleDebug`.

1. Install the APK on your Android device.
2. Start the game on your PS4 or PS5.
3. Open Reverse of Power on the same Wi-Fi network — it discovers the console automatically and connects.

### Known Limitations

The original companion app shipped proprietary assets that cannot be redistributed, and this project deliberately ships none of them. The following are missing but don't prevent gameplay:

- **Photo overlay masks** — the frames and costumes overlaid on player selfies are not bundled
- **Sound effects** — the app is silent; all game audio still plays through the TV

Some less common power-play types may not have full visual effects yet. The game handles this gracefully — unrecognized power plays show a generic icon and the round continues normally.

### Contributing

For the Android app and protocol research, contribute upstream at [synchrone/reverse-of-power](https://github.com/synchrone/reverse-of-power). Issues and pull requests about the Windows bridge are welcome here. Protocol notes and network captures live in the `docs/` directory.

## License

GPLv3 — see [LICENSE](LICENSE) for details.

## Disclaimer

KIP Bridge and Reverse of Power are independent, fan-made projects with **no affiliation with, sponsorship by, or endorsement from Sony Interactive Entertainment or Wish Studios**. "Knowledge is Power" and "Knowledge is Power: Decades" are trademarks of Sony Interactive Entertainment, used here only to identify the games this app is compatible with; all trademarks are the property of their respective owners. The project bundles none of the games' assets and exists solely to keep a purchased game playable for the small community of fans who still love it.
