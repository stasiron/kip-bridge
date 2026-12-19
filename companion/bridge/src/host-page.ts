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

/**
 * Room list, room buttons and the log view. Plain browser JavaScript, kept apart from the page
 * template so its regular expressions keep their backslashes (String.raw). It must not contain
 * a dollar sign followed by a brace.
 */
export const ROOM_SCRIPT = String.raw`
(function () {
  var AVATARS = { COWGIRL: "Kowbojka", GOFF: "Gotka", HOTDOGMAN: "Hot-dog", LOVER: "Amant", MOUNTAINEER: "Alpinista",
    SCIENTIST: "Naukowiec", SPACEMAN: "Kosmonauta", MAGICIAN: "Magik" };
  function post(path, body) {
    return fetch(path, { method: "POST", headers: { "Content-Type": "application/json", "X-KIP-Host": "1" },
      body: JSON.stringify(body || {}) }).then(function (r) { return r.json(); });
  }
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  /** A button that needs a second click within 4 s, so nobody is thrown out by accident. */
  function twoStep(button, label, armedLabel, action) {
    var timer = null;
    button.textContent = label;
    button.onclick = function () {
      if (!button.classList.contains("armed")) {
        button.classList.add("armed");
        button.textContent = armedLabel;
        timer = setTimeout(function () { button.classList.remove("armed"); button.textContent = label; }, 4000);
        return;
      }
      clearTimeout(timer);
      button.classList.remove("armed");
      button.textContent = label;
      action();
    };
  }

  var note = document.getElementById("roomNote");
  var autoReset = document.getElementById("autoReset");
  var playerSelect = document.getElementById("logPlayer");
  var knownPlayers = {};
  var lastPlayersJson = "";

  function renderRoom(room) {
    if (document.activeElement !== autoReset) autoReset.checked = !!(room.settings && room.settings.autoReset);
    if (room.autoResetPending) note.textContent = "Gra się skończyła: za chwilę pokój wyczyści się sam.";
    var players = room.players || [];
    // Redraw only on a change: a redraw would drop a "Kliknij znowu" button half-way.
    var json = JSON.stringify(players);
    if (json === lastPlayersJson) return;
    lastPlayersJson = json;
    var rows = document.getElementById("playerRows");
    document.getElementById("players").textContent = "Gracze w pokoju: " + players.length;
    rows.textContent = "";
    if (players.length === 0) {
      var empty = el("tr");
      var cell = el("td", "small", "Nikt jeszcze nie wszedł.");
      cell.colSpan = 5;
      empty.appendChild(cell);
      rows.appendChild(empty);
    }
    players.forEach(function (p) {
      var tr = el("tr");
      tr.setAttribute("data-uid", p.uid);
      tr.appendChild(el("td", null, p.playerId != null ? "P" + p.playerId : "…"));
      tr.appendChild(el("td", null, p.name));
      tr.appendChild(el("td", null, p.avatar ? (AVATARS[p.avatar] || p.avatar) : "—"));
      var state = p.connection === "assigned" ? (p.online ? "w grze" : "telefon zamknięty (czeka 5 min)")
        : p.connection === "closed" ? "wyszedł" : "łączy się…";
      tr.appendChild(el("td", p.online && p.connection === "assigned" ? "state-ok" : "state-away", state));
      var td = el("td");
      var kick = el("button", "kick");
      kick.type = "button";
      kick.setAttribute("data-kick", p.uid);
      twoStep(kick, "Wyrzuć", "Na pewno? Kliknij znowu", function () {
        post("/api/host/kick", { uid: p.uid }).then(function () {
          note.textContent = "Wyrzucono: " + p.name + ". Telefon wrócił do poczekalni.";
          refreshRoom();
        });
      });
      td.appendChild(kick);
      tr.appendChild(td);
      rows.appendChild(tr);
      if (p.playerId != null) knownPlayers["P" + p.playerId] = p.name;
    });
    var current = playerSelect.value;
    playerSelect.textContent = "";
    playerSelect.appendChild(el("option", null, "—")).value = "";
    Object.keys(knownPlayers).sort().forEach(function (key) {
      var opt = el("option", null, key + " " + knownPlayers[key]);
      opt.value = key;
      playerSelect.appendChild(opt);
    });
    playerSelect.value = current;
  }
  function refreshRoom() {
    return fetch("/api/host/room", { cache: "no-store" }).then(function (r) { return r.json(); }).then(renderRoom)
      .catch(function () {});
  }
  twoStep(document.getElementById("resetRoom"), "Nowa gra — wyczyść pokój", "Wszyscy wyjdą. Kliknij znowu", function () {
    post("/api/host/reset").then(function (body) {
      note.textContent = "Pokój wyczyszczony (" + (body.removed || 0) + " tel.). Telefony są w poczekalni i mogą wejść do nowej gry.";
      refreshRoom();
    });
  });
  autoReset.onchange = function () {
    post("/api/host/settings", { autoReset: autoReset.checked }).then(function () {
      note.textContent = autoReset.checked
        ? "Włączone: po końcu każdej gry wszyscy wrócą do poczekalni (po ok. 20 s)."
        : "Wyłączone: gracze zostają w pokoju po grze.";
    });
  };

  // ---------- log view ----------
  var ACTIONS = { "4": "Konsola: dalej (ekran „Kontynuuj”)", "14": "Konsola: gra się zaczyna", "15": "Konsola: KONIEC GRY",
    "29": "Konsola: pauza", "30": "Konsola: koniec pauzy", "31": "Konsola: wybór postaci i imienia" };
  var RULES = [
    [/error connect_timeout/, "problem", "Konsola nie odpowiada. Czy gra jest włączona na PS4 i konsola jest w tej samej sieci?"],
    [/error bad_join_code/, "problem", "Telefon ma stary kod QR. Zeskanuj kod z tej strony jeszcze raz."],
    [/notice nack_resent/, "problem", "Słabe Wi-Fi: konsola zgubiła część danych, most wysłał je jeszcze raz."],
    [/error nack/, "problem", "Konsola zgubiła część wiadomości (słabe Wi-Fi albo za duże zdjęcie)."],
    [/error ack_timeout/, "problem", "Konsola nie potwierdziła wiadomości."],
    [/error already_joined/, "problem", "Telefon próbował wejść drugi raz tym samym połączeniem (nic złego)."],
    [/slot error|slot_add_failed/, "problem", "Nie udało się dodać miejsca dla kolejnego telefonu."],
    [/error udp_bind_failed|bind failed/, "problem", "Komputer nie mógł otworzyć portu dla telefonu."],
    [/^\[phone\].* error /, "problem", "Telefon zgłosił błąd."],
    [/join uid=\w+… allocate ([\d.]+)/, "player", "Telefon wchodzi do gry (adres komputera $1)."],
    [/state assigned player=(\d+)/, "player", "Konsola dała miejsce: gracz P$1."],
    [/session closed/, "player", "Telefon wyszedł z gry albo został odłączony."],
    [/socket closed during open/, "player", "Telefon zamknął stronę w trakcie wchodzenia."],
    [/portrait \d+ bytes .*name="([^"]*)"/, "player", "Gracz „$1” wysyła zdjęcie do konsoli."],
    [/profile: name="([^"]*)" avatar=(\w+)/, "player", "Gracz ustawił imię „$1” i postać $2."],
    [/selfie ready/, "player", "Telefon przygotował zdjęcie."],
    [/start pressed/, "player", "Gracz kliknął Start / Gotowe."],
    [/\[room\] kick .*"([^"]*)"/, "player", "Wyrzucono z pokoju: „$1”."],
    [/\[room\] room cleared/, "player", "Pokój wyczyszczony — nowa gra."],
    [/\[room\] game over; auto reset/, "player", "Koniec gry: pokój wyczyści się sam za chwilę."],
    [/\[room\] auto reset after each game: on/, "player", "Włączono czyszczenie pokoju po każdej grze."],
    [/\[room\] auto reset after each game: off/, "player", "Wyłączono czyszczenie pokoju po każdej grze."],
    [/Join code:/, "player", "Most włączony: nowy kod QR (telefony muszą zeskanować nowy)."],
    [/endpoints playable=([^ ]*)/, "player", "Adresy komputera dla telefonów: $1."],
    [/adding_slot|\[slots\]/, "player", "Komputer dodaje adres dla kolejnego telefonu."],
    [/console -> ClientQuizCommandMessage \{"action":(\d+)/, "game", "@action"],
    [/console -> ClientEndOfGameFactCommandMessage/, "game", "Konsola: ciekawostka dla zwycięzcy."],
    [/GRA kategorie/, "game", "Konsola pokazuje drzwi z kategoriami."],
    [/GRA wybór kategorii #-?\d+ = (.*)/, "game", "Telefon wybrał drzwi: $1."],
    [/console -> KnowledgeIsPower\.ServerBeginTriviaAnsweringPhase/, "game", "Konsola: pytanie."],
    [/phone  -> KnowledgeIsPower\.ClientTriviaAnswer/, "game", "Telefon odpowiedział na pytanie."],
    [/console -> KnowledgeIsPower\.ServerBeginPowerPlayPhase/, "game", "Konsola: wybór mocy."],
    [/phone  -> KnowledgeIsPower\.ClientPowerPlayChoice/, "game", "Telefon użył mocy."],
    [/console -> KnowledgeIsPower\.ServerBegin(\w+?)AnsweringPhase/, "game", "Konsola: minigra $1."],
    [/console -> ClientHoldingScreenCommandMessage/, "game", "Konsola: „patrz na telewizor”."],
    [/console -> PlayerJoinedMessage/, "player", "Konsola: ktoś dołączył."],
    [/console -> PlayerLeftMessage/, "player", "Konsola: ktoś wyszedł."],
    [/---- bridge start/, "player", "Most uruchomiony."]
  ];
  function explain(line) {
    for (var i = 0; i < RULES.length; i++) {
      var m = RULES[i][0].exec(line.text);
      if (!m) continue;
      var text = RULES[i][2];
      if (text === "@action") text = ACTIONS[m[1]] || ("Konsola: polecenie " + m[1] + ".");
      text = text.replace(/\$(\d)/g, function (_, n) { return m[Number(n)] || ""; });
      return { kind: RULES[i][1], text: text };
    }
    if (line.level === "ERROR" || line.level === "FATAL") return { kind: "problem", text: "Błąd programu mostu." };
    if (/\berror\b/i.test(line.text)) return { kind: "problem", text: "Błąd." };
    return null;
  }
  function playerOf(line) {
    var m = /\[(?:phone )?P(\d+|\?) /.exec(line.text) || /\] P(\d+) /.exec(line.text);
    return m && m[1] !== "?" ? "P" + m[1] : null;
  }
  var filter = "important";
  var all = [];
  var lastN = 0;
  var box = document.getElementById("logLines");
  function visible(line) {
    if (playerOnly.checked && playerSelect.value && line.player !== playerSelect.value) return false;
    if (filter === "all") return true;
    if (!line.info) return false;
    if (filter === "important") return line.level !== "TRACE" || line.info.kind !== "game" || /KONIEC|zaczyna|ciekawostka|drzwi/.test(line.info.text);
    if (filter === "problems") return line.info.kind === "problem";
    if (filter === "players") return line.info.kind === "player";
    if (filter === "game") return line.info.kind === "game";
    return true;
  }
  function row(line) {
    var div = el("div", "line" + (line.info ? " " + line.info.kind : ""));
    div.appendChild(el("span", "t", line.time));
    if (line.player) div.appendChild(el("span", "tag", line.player));
    div.appendChild(el("span", "what", line.info ? line.info.text : "(techniczne)"));
    div.appendChild(el("span", "raw", line.text));
    return div;
  }
  function render() {
    var stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
    box.textContent = "";
    var shown = all.filter(visible).slice(-400);
    if (shown.length === 0) box.appendChild(el("div", "small", "Nic do pokazania w tym widoku."));
    shown.forEach(function (line) { box.appendChild(row(line)); });
    if (stick) box.scrollTop = box.scrollHeight;
  }
  var playerOnly = document.getElementById("logPlayerOnly");
  playerOnly.onchange = render;
  playerSelect.onchange = function () { if (playerSelect.value) playerOnly.checked = true; render(); };
  Array.prototype.forEach.call(document.querySelectorAll("#filters button"), function (button) {
    button.onclick = function () {
      filter = button.getAttribute("data-filter");
      Array.prototype.forEach.call(document.querySelectorAll("#filters button"), function (b) { b.classList.toggle("on", b === button); });
      render();
    };
  });
  function refreshLog() {
    return fetch("/api/host/log?since=" + lastN, { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (body) {
      var lines = body.lines || [];
      if (lines.length === 0) return;
      lines.forEach(function (line) {
        line.info = explain(line);
        line.player = playerOf(line);
        all.push(line);
        lastN = Math.max(lastN, line.n);
      });
      if (all.length > 1500) all = all.slice(-1500);
      render();
    }).catch(function () {});
  }
  window.kipExplain = explain;
  refreshRoom();
  refreshLog();
  setInterval(refreshRoom, 2000);
  setInterval(refreshLog, 2000);
})();
`;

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
    button { font: inherit; padding: 6px 12px; cursor: pointer; }
    h2 { font-size: 1.3rem; }
    .room, .logview { text-align: left; margin-top: 26px; border: 1px solid #1d4e63; background: #0c1e2c; padding: 12px 16px; }
    .room h2.players { margin: 4px 0; text-align: left; }
    table { width: 100%; border-collapse: collapse; margin: 10px 0; }
    th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #1d4e63; }
    th { color: #8fb4bf; font-weight: 600; font-size: 0.9rem; }
    .roomActions { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin-top: 8px; }
    .option { display: inline-flex; gap: 6px; align-items: center; color: #bfe9ee; }
    .danger { background: #5b1d1d; color: #fff; border: 1px solid #a33; }
    .danger.armed { background: #a11; }
    .kick { background: #3a2410; color: #ffd8a8; border: 1px solid #a16207; }
    .kick.armed { background: #a16207; color: #fff; }
    .state-ok { color: #7ee2a0; }
    .state-away { color: #f5c46b; }
    .filters { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 8px 0; }
    .filters button { background: #13324a; color: #cfe; border: 1px solid #1d4e63; }
    .filters button.on { background: #2b7fa8; color: #fff; }
    .lines { max-height: 420px; overflow-y: auto; background: #061019; border: 1px solid #1d4e63; padding: 6px 8px; font-size: 0.92rem; }
    .line { padding: 3px 0; border-bottom: 1px solid #0f2433; }
    .line .t { color: #6f8f9b; font-family: Consolas, monospace; margin-right: 6px; }
    .line .raw { display: block; color: #587886; font-family: Consolas, monospace; font-size: 0.78rem; word-break: break-all; }
    .line.problem .what { color: #ff9b9b; }
    .line.player .what { color: #9fe3ff; }
    .line.game .what { color: #d7c4ff; }
    .tag { display: inline-block; background: #1d4e63; color: #fff; padding: 0 6px; border-radius: 4px; font-size: 0.8rem; margin-right: 6px; }
    .legend p { margin: 6px 0; }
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
    <p class="small">Nie działa skanowanie? Otwórz adres pod kodem i wpisz kod <span class="code">${escapeHtml(input.joinCode)}</span></p>

    <section class="room" id="room">
      <h2 class="players" id="players">Gracze w pokoju: ${active}</h2>
      <p class="small">Każdy telefon, który wszedł do gry. „Wyrzuć” odsyła telefon do poczekalni: może wejść jeszcze raz.</p>
      <table id="playerTable">
        <thead><tr><th>Gracz</th><th>Imię</th><th>Postać</th><th>Stan</th><th></th></tr></thead>
        <tbody id="playerRows"><tr><td colspan="5" class="small">Nikt jeszcze nie wszedł.</td></tr></tbody>
      </table>
      <div class="roomActions">
        <button type="button" id="resetRoom" class="danger">Nowa gra — wyczyść pokój</button>
        <label class="option"><input type="checkbox" id="autoReset"/> Po każdej grze wyczyść pokój sam (wszyscy wychodzą do poczekalni)</label>
      </div>
      <p class="small" id="roomNote"></p>
    </section>

    <section class="logview" id="log">
      <h2>Dziennik</h2>
      <p class="small">Co się dzieje, po polsku. Pokaż tylko to, czego szukasz:</p>
      <div class="filters" id="filters">
        <button type="button" data-filter="important" class="on">Najważniejsze</button>
        <button type="button" data-filter="problems">Błędy</button>
        <button type="button" data-filter="players">Gracze</button>
        <button type="button" data-filter="game">Gra</button>
        <button type="button" data-filter="all">Wszystko (z protokołem)</button>
        <label class="option"><input type="checkbox" id="logPlayerOnly"/> tylko gracz <select id="logPlayer"><option value="">—</option></select></label>
      </div>
      <div id="logLines" class="lines"></div>
      <details class="legend">
        <summary>Co jest od czego</summary>
        <p><b>Najważniejsze</b> — wejścia i wyjścia graczy, błędy i ważne chwile gry. Wystarcza zwykle.</p>
        <p><b>Błędy</b> — tylko problemy: konsola nie odpowiada, stary kod QR, zgubione dane przez słabe Wi-Fi, błędy telefonu.</p>
        <p><b>Gracze</b> — kto dołącza, dostaje miejsce, wysyła zdjęcie, ustawia imię, wychodzi albo zostaje wyrzucony.</p>
        <p><b>Gra</b> — co konsola wysyła telefonom (drzwi, pytania, moce, koniec gry) i co telefony odpowiadają.</p>
        <p><b>Wszystko</b> — pełny zapis rozmowy z konsolą, także techniczne linie. Przydaje się do zgłaszania błędów.</p>
        <p><span class="tag">P5</span> to numer gracza nadany przez konsolę. Szary tekst pod opisem to oryginalna linia z logu.</p>
        <p>Pełne logi zostają w plikach (folder w „Szczegóły i pomoc”).</p>
      </details>
    </section>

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
  <script>${ROOM_SCRIPT}</script>
</body>
</html>`;
}
