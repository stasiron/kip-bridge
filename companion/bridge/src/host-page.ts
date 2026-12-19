import type { BridgeStatus } from "./status.ts";
import { qrSvg } from "./qr.ts";

export interface HostPageInput {
  joinCode: string;
  /** Phone URLs, each already carrying the join code in its #k= fragment. */
  urls: string[];
  status: BridgeStatus;
  /** Folder with the daily log files, shown for bug reports. */
  logDir?: string | null;
  /** Windows energy saver: when on, extra phones cannot get a seat. */
  energySaver?: boolean | null;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

/** Address part of a phone URL, without the join code, for display. */
function displayUrl(url: string): string {
  return url.replace(/#.*$/, "");
}

/**
 * Operator page. The caller must serve this only to loopback (it shows the join code).
 * The QR opens the phone page with the join code in the URL fragment, so scanning is enough.
 */
export function renderHostPage(input: HostPageInput): string {
  const urls = input.urls;
  const qrBlock =
    urls.length === 0
      ? `<section class="warn">
          <h2>Komputer nie jest w sieci</h2>
          <p>Podłącz ten komputer do tej samej sieci Wi-Fi co PlayStation, potem zamknij i włącz most ponownie. Sieć dla gości zwykle nie działa.</p>
        </section>`
      : urls
          .map(
            (url) => `<section class="qrcard">
              <div class="qr">${qrSvg(url)}</div>
              <p class="url">${escapeHtml(displayUrl(url))}</p>
            </section>`,
          )
          .join("\n");

  const active = input.status.sessions.active;
  return `<!DOCTYPE html>
<html lang="pl">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>Knowledge Is Power — most</title>
  <style>
    body { margin: 0; font-family: Segoe UI, sans-serif; background: #07141f; color: #e7f6f8; }
    main { max-width: 760px; margin: 0 auto; padding: 28px 20px 48px; text-align: center; }
    h1 { font-size: 2rem; margin: 4px 0 6px; }
    .lead { font-size: 1.25rem; margin: 0 0 18px; color: #bfe9ee; }
    .qrcards { display: flex; flex-wrap: wrap; gap: 18px; justify-content: center; }
    .qrcard { background: #fff; padding: 16px 16px 10px; }
    .qr svg { width: min(320px, 80vw); height: auto; display: block; }
    .qr svg rect { fill: #000; }
    .url { color: #333; font-family: Consolas, monospace; margin: 8px 0 0; }
    .warn { border: 1px solid #a16207; background: #241a06; padding: 16px; }
    .players { font-size: 1.5rem; margin: 22px 0 4px; }
    .small { color: #8fb4bf; font-size: 0.9rem; }
    .code { font-family: Consolas, monospace; letter-spacing: 0.15em; color: #e7f6f8; }
    details { text-align: left; margin-top: 22px; border: 1px solid #1d4e63; background: #0c1e2c; padding: 10px 14px; }
    summary { cursor: pointer; color: #8fb4bf; }
    details p { margin: 8px 0; }
    button { font: inherit; padding: 6px 12px; }
  </style>
</head>
<body>
  <main>
    <p class="small">Knowledge Is Power</p>
    ${
      input.energySaver
        ? `<section class="warn" id="energySaver">
      <h2>Podłącz ładowarkę</h2>
      <p>Windows ma włączony tryb oszczędzania energii. W tym trybie dołączy tylko jeden telefon: kolejne nie dostaną miejsca. Podłącz ładowarkę (albo wyłącz oszczędzanie energii) i odśwież tę stronę.</p>
    </section>`
        : ""
    }
    <h1>Zeskanuj kod telefonem</h1>
    <p class="lead">Otwórz aparat w telefonie i nakieruj go na kod. Telefon sam znajdzie konsolę.</p>
    <div class="qrcards">${qrBlock}</div>
    <p class="players" id="players">Podłączone telefony: ${active}</p>
    <p class="small">Nie działa skanowanie? Otwórz adres pod kodem i wpisz kod <span class="code">${escapeHtml(input.joinCode)}</span></p>

    <details id="details">
      <summary>Szczegóły i pomoc</summary>
      <p id="udp">${input.status.playlink.bound ? "Most rozmawia z konsolą." : "Żaden telefon jeszcze nie dołączył."}</p>
      <p id="sessions">Wolne miejsca dla telefonów: ${input.status.sessions.free} (adresy: ${escapeHtml((input.status.sessions.playable ?? []).join(", ") || "brak")})</p>
      <p>Telefon, komputer i PlayStation muszą być w tej samej sieci Wi-Fi. Najpierw uruchom grę na konsoli.</p>
      <p>Logi do zgłaszania błędów: <span class="code" id="logDir">${escapeHtml(input.logDir ?? "(wyłączone)")}</span></p>
    </details>

    <details id="updates">
      <summary>Aktualizacje (wersja <span id="appVersion">…</span>)</summary>
      <p id="updateStatus">Nic nie pobiera się samo. Check for Updates sprawdza, czy jest nowa wersja.</p>
      <p id="updateDetail"></p>
      <div id="updateActions" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
        <button type="button" id="checkUpdates">Check for Updates</button>
        <button type="button" id="updateNow" hidden>Update Now</button>
        <button type="button" id="updateLater" hidden>Later</button>
        <button type="button" id="installUpdate" hidden>Install &amp; Restart</button>
      </div>
      <p class="small">Uwaga: aktualizacja zastąpi tę wersję wersją z GitHuba autora.</p>
      <progress id="updateProgress" max="100" value="0" hidden style="width:100%;margin-top:8px"></progress>
    </details>
  </main>
  <script>
    async function tick() {
      const response = await fetch("/api/status", { cache: "no-store" });
      const body = await response.json();
      document.getElementById("players").textContent = "Podłączone telefony: " + body.sessions.active;
      document.getElementById("udp").textContent = body.playlink.bound
        ? "Most rozmawia z konsolą."
        : "Żaden telefon jeszcze nie dołączył.";
      document.getElementById("sessions").textContent =
        "Wolne miejsca dla telefonów: " + body.sessions.free + " (adresy: " +
        ((body.sessions.playable && body.sessions.playable.length) ? body.sessions.playable.join(", ") : "brak") + ")";
      if (body.update) renderUpdate(body.update);
    }
    function renderUpdate(update) {
      document.getElementById("appVersion").textContent = update.currentVersion || "?";
      const status = document.getElementById("updateStatus");
      const detail = document.getElementById("updateDetail");
      const updateNow = document.getElementById("updateNow");
      const updateLater = document.getElementById("updateLater");
      const installUpdate = document.getElementById("installUpdate");
      const progress = document.getElementById("updateProgress");
      updateNow.hidden = true;
      updateLater.hidden = true;
      installUpdate.hidden = true;
      progress.hidden = true;
      if (update.state === "available") {
        status.textContent = "Jest nowa wersja";
        detail.textContent = "Obecna: " + update.currentVersion + " — nowa: " + update.availableVersion + (update.releaseNotes ? " — " + update.releaseNotes : "");
        updateNow.hidden = false;
        updateLater.hidden = false;
      } else if (update.state === "downloading") {
        status.textContent = "Pobieranie…";
        detail.textContent = update.availableVersion || "";
        progress.hidden = false;
        progress.value = update.progressPercent || 0;
      } else if (update.state === "ready") {
        status.textContent = update.sessionsActive
          ? "Pobrano. Instalacja po zakończeniu gry."
          : "Pobrano i sprawdzono. Można zainstalować.";
        detail.textContent = update.availableVersion || "";
        installUpdate.hidden = !!update.sessionsActive;
      } else if (update.state === "error") {
        status.textContent = "Sprawdzanie nie powiodło się";
        detail.textContent = update.error || "";
      } else if (update.state === "up_to_date") {
        status.textContent = "Brak nowszej wersji";
        detail.textContent = "";
      } else {
        status.textContent = "Nic nie pobiera się samo.";
        detail.textContent = update.error || "";
      }
    }
    document.getElementById("checkUpdates").onclick = async () => {
      await fetch("/api/update/check", { method: "POST" });
      await tick();
    };
    document.getElementById("updateNow").onclick = async () => {
      await fetch("/api/update/download", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirm: true }) });
      await tick();
    };
    document.getElementById("updateLater").onclick = async () => {
      await fetch("/api/update/later", { method: "POST" });
      await tick();
    };
    document.getElementById("installUpdate").onclick = async () => {
      await fetch("/api/update/install", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirm: true }) });
      await tick();
    };
    setInterval(tick, 2000);
    tick();
  </script>
</body>
</html>`;
}
