"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { factFor } from "../lib/factoids";
import { fileToJpegBase64, stubPortraitBase64 } from "../lib/portrait";
import { POWER_TYPE_HINTS, POWER_TYPE_LABELS, TypeString, type WireMessage } from "../lib/types";
import {
  forgetActiveSession,
  forgetConsole,
  forgetJoinCode,
  hasActiveSession,
  recalledPlayerName,
  rememberJoinCode,
  rememberPlayerName,
  savedConsole,
  savedJoinCode,
  takeJoinCodeFromUrl,
} from "../lib/uid";
import type { BridgeSession } from "../lib/use-bridge";
import { EffectAnswerBoard, PENALTY_MS, PenaltyOverlay, effectsFrom, type PowerStack } from "./powers";
import { AnswerGrid, Button, ErrorBanner, Field, Input, Panel, Shell, StatusChip, Sub, TimerBar, Title } from "./ui";

function tintCss(message: WireMessage | null): string | undefined {
  const tint = message?.BackgroundTint as { r?: number; g?: number; b?: number } | undefined;
  if (!tint || tint.r == null) return undefined;
  const r = tint.r > 1 ? tint.r : tint.r * 255;
  const g = tint.g != null ? (tint.g > 1 ? tint.g : tint.g * 255) : 0;
  const b = tint.b != null ? (tint.b > 1 ? tint.b : tint.b * 255) : 0;
  return `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)})`;
}

function useCountdown(durationSec: number | null, active: boolean, onExpire?: () => void) {
  const [remaining, setRemaining] = useState(durationSec ?? 0);
  const expired = useRef(false);
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  useEffect(() => {
    expired.current = false;
    setRemaining(durationSec ?? 0);
  }, [durationSec, active]);

  useEffect(() => {
    if (!active || durationSec == null || durationSec <= 0) return;
    const started = performance.now();
    const id = window.setInterval(() => {
      const left = Math.max(0, durationSec - (performance.now() - started) / 1000);
      setRemaining(left);
      if (left <= 0 && !expired.current) {
        expired.current = true;
        onExpireRef.current?.();
      }
    }, 50);
    return () => window.clearInterval(id);
  }, [active, durationSec]);

  return remaining;
}

export function ConnectScreen({ session }: { session: BridgeSession }) {
  const [code, setCode] = useState("");
  const [codeLoaded, setCodeLoaded] = useState(false);
  // No default: 127.0.0.1 is the PC itself, never the PlayStation, and sent extra phones to the wrong console.
  const [host, setHost] = useState("");
  const [port, setPort] = useState("9066");
  const autoTried = useRef(false);
  const [rejoining, setRejoining] = useState(false);
  // Console the player chose in the lobby (host:port); joining waits for "Wejdź do gry".
  const [chosen, setChosen] = useState<{ host: string; port: number } | null>(null);
  const connecting = session.connection === "probing" || session.connection === "handshaking";

  // The QR from the PC opens this page with #k=<code>; after that the code is remembered.
  useEffect(() => {
    setCode(takeJoinCodeFromUrl() ?? savedJoinCode());
    setCodeLoaded(true);
  }, []);

  const joinConsole = (consoleHost: string, consolePort: number) => {
    if (!code) return;
    rememberJoinCode(code);
    session.log(`join ${consoleHost}:${consolePort}`);
    session.join({ code, consoleHost, consolePort });
  };

  // A fresh QR scan only opens the lobby: the player picks the console and taps "Wejdź do gry".
  // The one automatic join is going back into a seat this phone already has in a running game
  // (page reloaded after the camera, a locked screen or a crash): the bridge reattaches it.
  useEffect(() => {
    if (!codeLoaded || !code || !session.socketOpen || autoTried.current || session.joined || connecting) return;
    autoTried.current = true;
    const saved = savedConsole();
    if (saved && hasActiveSession(code)) {
      setRejoining(true);
      session.log(`rejoin own seat at ${saved.host}:${saved.port}`);
      joinConsole(saved.host, saved.port);
    } else {
      if (saved) setChosen(saved);
      session.discover();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeLoaded, code, session.socketOpen, session.joined, connecting]);

  // A refused or failed rejoin falls back to the lobby.
  useEffect(() => {
    if (session.error) setRejoining(false);
  }, [session.error]);

  // Only one console on the Wi-Fi: mark it, the player still taps "Wejdź do gry".
  useEffect(() => {
    if (session.discovering || chosen || session.consoles.length !== 1) return;
    const only = session.consoles[0];
    setChosen({ host: only.host, port: only.gamePort || 9066 });
  }, [session.consoles, session.discovering, chosen]);

  const searchAgain = () => {
    session.clearError();
    session.discover();
  };

  const chosenConsole = chosen ? session.consoles.find((c) => c.host === chosen.host) : undefined;
  const chosenName = chosen ? chosenConsole?.hostName || chosen.host : null;

  const status = !session.socketOpen
    ? "Łączenie z komputerem…"
    : connecting
      ? rejoining
        ? "Wracam do gry…"
        : "Wchodzę do gry… Konsola odpowiada zwykle w kilka sekund (najdłużej 30 s)."
      : session.discovering
        ? "Szukam konsoli w sieci…"
        : null;

  return (
    <Shell>
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-teal-300">Knowledge Is Power</p>
      <Title>{code ? "Poczekalnia" : "Dołącz do gry"}</Title>
      {code && !connecting ? (
        <ol className="mt-3 list-decimal space-y-1 pl-5 text-base text-slate-200" data-testid="lobby-steps">
          <li>Włącz grę „Wiedza to potęga” na PlayStation.</li>
          <li>Stuknij swoją konsolę na liście poniżej.</li>
          <li>Stuknij „Wejdź do gry”.</li>
        </ol>
      ) : null}

      {codeLoaded && !code ? (
        <Panel>
          <p className="text-base text-slate-100">Zeskanuj aparatem telefonu kod QR z ekranu komputera.</p>
          <details>
            <summary className="cursor-pointer text-sm text-slate-400">Nie mam kodu QR — wpiszę kod ręcznie</summary>
            <div className="mt-3 space-y-3">
              <Field label="Kod z komputera">
                <Input
                  data-testid="join-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase().trim())}
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={8}
                  placeholder="np. V3Z8XWXU"
                />
              </Field>
            </div>
          </details>
        </Panel>
      ) : null}

      {status ? (
        <p className="mt-5 text-lg text-teal-100" data-testid="connect-status">
          {status}
        </p>
      ) : null}
      {session.notice ? <p className="mt-3 text-sm text-amber-200">{session.notice}</p> : null}

      {session.error ? <ErrorBanner {...session.error} onDismiss={session.clearError} /> : null}

      {code ? (
        <Panel>
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-teal-300/90">Konsola</p>
          {session.consoles.length > 0 ? (
            <ul className="space-y-2">
              {session.consoles.map((console) => {
                const isChosen = chosen?.host === console.host;
                return (
                  <li key={`${console.host}-${console.hostId}`}>
                    <button
                      type="button"
                      data-testid={`console-${console.host}`}
                      aria-pressed={isChosen}
                      disabled={connecting || !session.socketOpen}
                      className={`w-full border px-3 py-3 text-left disabled:opacity-50 ${
                        isChosen ? "border-teal-300 bg-teal-500/20" : "border-slate-600 bg-slate-900"
                      }`}
                      onClick={() => setChosen({ host: console.host, port: console.gamePort || 9066 })}
                    >
                      <span className="block font-semibold text-cyan-50">
                        {isChosen ? "✓ " : ""}
                        {console.hostName || console.host}
                      </span>
                      <span className="mt-1 block font-mono text-xs text-slate-400">
                        {console.host}
                        {console.awake ? "" : " · uśpiona"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : !session.discovering ? (
            <p className="text-sm text-slate-400">
              {chosen
                ? `Nie widzę teraz konsol w sieci. Możesz wejść do ostatnio używanej (${chosen.host}) albo szukać jeszcze raz.`
                : "Włącz grę na PlayStation i stuknij „Szukaj konsoli”. Telefon, komputer i konsola muszą być w tej samej sieci Wi-Fi."}
            </p>
          ) : null}
          <Button
            data-testid="enter-game"
            disabled={!chosen || connecting || !session.socketOpen}
            onClick={() => chosen && joinConsole(chosen.host, chosen.port)}
          >
            {connecting ? "Wchodzę…" : chosenName ? `Wejdź do gry (${chosenName})` : "Wejdź do gry"}
          </Button>
          {!chosen && !connecting ? <p className="text-sm text-slate-400">Najpierw stuknij konsolę na liście.</p> : null}
          <Button variant="secondary" onClick={searchAgain} disabled={session.discovering || connecting || !session.socketOpen}>
            {session.discovering ? "Szukam…" : "Szukaj konsoli"}
          </Button>

          <details open={!session.discovering && session.consoles.length === 0 && autoTried.current ? true : undefined}>
            <summary className="cursor-pointer text-sm text-slate-400">Wpisz adres IP konsoli ręcznie</summary>
            <div className="mt-3 space-y-3">
              <Field label="IP konsoli">
                <Input
                  data-testid="console-host"
                  value={host}
                  onChange={(e) => setHost(e.target.value.trim())}
                  inputMode="decimal"
                  placeholder="192.168.x.x"
                />
              </Field>
              <Field label="Port gry">
                <Input
                  data-testid="console-port"
                  value={port}
                  onChange={(e) => setPort(e.target.value.trim())}
                  inputMode="numeric"
                />
              </Field>
              <Button
                data-testid="join-button"
                disabled={!code || !host || connecting || !session.socketOpen}
                onClick={() => joinConsole(host, Number(port) || 9066)}
              >
                {connecting ? "Łączenie…" : "Połącz"}
              </Button>
            </div>
          </details>
        </Panel>
      ) : null}

      <details className="mt-6 text-xs text-slate-500">
        <summary className="cursor-pointer">Szczegóły techniczne</summary>
        <div className="mt-2 flex flex-wrap gap-2">
          <StatusChip>WS {session.socketOpen ? "open" : "closed"}</StatusChip>
          <StatusChip>{session.connection ?? "idle"}</StatusChip>
          {code ? <StatusChip>kod {code}</StatusChip> : null}
        </div>
        <p className="mt-2">
          ID telefonu <span className="font-mono">{session.uid.slice(0, 8)}…</span>
        </p>
        {code ? (
          <button
            type="button"
            className="mt-2 underline"
            onClick={() => {
              forgetJoinCode();
              forgetConsole();
              forgetActiveSession();
              setChosen(null);
              setCode("");
              autoTried.current = false;
            }}
          >
            Zapomnij kod i konsolę
          </button>
        ) : null}
      </details>
    </Shell>
  );
}

export function SetupScreen({ session }: { session: BridgeSession }) {
  const [name, setName] = useState(session.playerName ?? recalledPlayerName());
  const [busy, setBusy] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [portrait, setPortrait] = useState<string | null>(null);
  const requestId = useRef(1);

  const available = session.avatars;
  const avatarPending = Boolean(session.selectedAvatarId) && !session.avatarConfirmed;

  async function onFile(input: HTMLInputElement) {
    const file = input.files?.[0] ?? null;
    if (!file) return;
    setLocalError(null);
    setProcessing(true);
    session.log(`selfie picked: ${file.type || "?"} ${Math.round(file.size / 1024)} KB`);
    try {
      const { base64, bytes } = await fileToJpegBase64(file);
      setPortrait(base64);
      session.log(`selfie ready: 512x512 ${Math.round(bytes / 1024)} KB`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Portrait failed";
      setLocalError(`Nie udało się przygotować zdjęcia: ${message}`);
      session.log(`selfie failed: ${message}`, "error");
    } finally {
      setProcessing(false);
      // Lets the player pick the same file again after an error.
      input.value = "";
    }
  }

  return (
    <Shell accent={tintCss(session.colour)}>
      <Title>Twój gracz</Title>
      <Sub>
        Gracz {session.playerId ?? "—"}
        {session.rejoining ? " · powrót do gry" : ""}
      </Sub>
      {session.error ? <ErrorBanner {...session.error} onDismiss={session.clearError} /> : null}
      {session.notice ? <p className="mt-3 text-sm text-amber-200">{session.notice}</p> : null}

      <Panel>
        <Field label="Imię">
          <Input
            data-testid="player-name"
            value={name}
            maxLength={16}
            onChange={(e) => setName(e.target.value)}
            placeholder="Twoje imię"
          />
        </Field>

        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-teal-300/90">Postać</p>
          {available.length === 0 ? (
            <p className="mt-2 text-sm text-slate-400">Czekam na listę postaci z konsoli…</p>
          ) : (
            <div className="mt-2 grid grid-cols-2 gap-2">
              {available.map((avatar) => {
                const selected = session.selectedAvatarId === avatar.AvatarID;
                return (
                  <button
                    key={avatar.AvatarID}
                    type="button"
                    data-testid={`avatar-${avatar.AvatarID}`}
                    disabled={!avatar.Available && !selected}
                    onClick={() => {
                      if (selected) return;
                      if (session.selectedAvatarId && session.selectedAvatarId !== avatar.AvatarID) {
                        session.command({
                          TypeString: TypeString.ClientRequestAvatar,
                          RequestID: String(requestId.current++),
                          AvatarID: session.selectedAvatarId,
                          Request: false,
                        });
                      }
                      session.command({
                        TypeString: TypeString.ClientRequestAvatar,
                        RequestID: String(requestId.current++),
                        AvatarID: avatar.AvatarID,
                        Request: true,
                      });
                    }}
                    className={`min-h-12 border px-3 py-3 text-sm font-semibold ${
                      selected ? "border-coral-400 bg-coral-500/20 text-coral-50" : "border-slate-600 bg-slate-900"
                    } disabled:opacity-40`}
                  >
                    {avatar.AvatarID}
                    {selected && !session.avatarConfirmed ? " …" : ""}
                    {!avatar.Available && !selected ? " (zajęta)" : ""}
                  </button>
                );
              })}
            </div>
          )}
          {avatarPending ? <p className="mt-2 text-xs text-slate-400">Konsola potwierdza postać…</p> : null}
        </div>

        <Field label="Selfie (opcjonalnie)">
          <input
            data-testid="portrait-input"
            type="file"
            accept="image/*"
            capture="user"
            disabled={processing}
            className="block w-full text-sm text-slate-300 file:mr-3 file:border-0 file:bg-teal-800 file:px-3 file:py-2 file:text-teal-50"
            onChange={(e) => void onFile(e.currentTarget)}
          />
        </Field>
        {processing ? <p className="text-sm text-slate-300">Przygotowuję zdjęcie…</p> : null}
        {portrait ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={`data:image/jpeg;base64,${portrait}`} alt="Podgląd selfie" className="mx-auto h-28 w-28 object-cover" />
        ) : null}
        {localError ? <p className="text-sm text-rose-300">{localError}</p> : null}

        <Button
          data-testid="join-game-button"
          disabled={!name.trim() || !session.selectedAvatarId || !session.avatarConfirmed || busy || processing}
          onClick={async () => {
            setBusy(true);
            setLocalError(null);
            const playerName = name.trim();
            rememberPlayerName(playerName);
            session.setLocalPlayerName(playerName);
            try {
              // Android always sends a picture (its stock one without a selfie). A profile with no
              // picture at all is something the game never got from the official app.
              const image = portrait ?? (await stubPortraitBase64());
              session.log(`profile: name="${playerName}" avatar=${session.selectedAvatarId} selfie=${portrait ? "yes" : "stock"}`);
              session.sendPortrait(playerName, image);
            } catch (error) {
              const message = error instanceof Error ? error.message : "Join failed";
              setLocalError(message);
              session.log(`profile failed: ${message}`, "error");
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Wysyłanie…" : "Dołącz jako ten gracz"}
        </Button>
      </Panel>

      <Button variant="ghost" className="mt-3" onClick={session.disconnect}>
        Rozłącz
      </Button>
    </Shell>
  );
}

export function LobbyScreen({ session }: { session: BridgeSession }) {
  const [pressed, setPressed] = useState(false);
  useEffect(() => {
    if (!session.readyEnabled) setPressed(false);
  }, [session.readyEnabled]);

  return (
    <Shell accent={tintCss(session.colour)}>
      <Title>Poczekalnia</Title>
      <Sub>{session.playerName ?? session.displayName ?? "Gracz"}</Sub>
      <Panel>
        {session.readyEnabled ? (
          <p className="text-sm text-slate-300">Wszyscy gotowi? Naciśnij Start, żeby zacząć grę.</p>
        ) : (
          <p className="text-sm text-slate-300">
            Czekaj, aż wszyscy gracze dołączą. Przycisk Start zadziała, gdy konsola na to pozwoli.
          </p>
        )}
        <Button
          data-testid="start-button"
          disabled={!session.readyEnabled || pressed}
          onClick={() => {
            setPressed(true);
            session.log("start pressed");
            session.command({ TypeString: TypeString.StartGame, Response: 9 });
          }}
        >
          {pressed ? "Wysłano — patrz na TV" : "Start"}
        </Button>
      </Panel>
      {session.notice ? <p className="mt-3 text-sm text-amber-200">{session.notice}</p> : null}
    </Shell>
  );
}

export function HoldingScreen({ session }: { session: BridgeSession }) {
  return (
    <Shell accent={tintCss(session.colour)}>
      <Title>{session.holdingType === 9 ? "Przygotuj się!" : "Patrz na telewizor"}</Title>
      {session.holdingText && session.holdingText !== "Look at the TV" ? <Sub>{session.holdingText}</Sub> : null}
      <Panel>
        <p className="text-sm text-slate-400">
          {session.holdingType === 8
            ? "Wracasz do gry. Telefon czeka, aż konsola da następny ruch."
            : "Teraz dzieje się coś na telewizorze. Telefon sam pokaże, co robić dalej."}
        </p>
      </Panel>
      {session.notice ? <p className="mt-3 text-sm text-amber-200">{session.notice}</p> : null}
    </Shell>
  );
}

export function ContinueScreen({ session }: { session: BridgeSession }) {
  return (
    <Shell accent={tintCss(session.colour)}>
      <Title>Dalej</Title>
      <Sub>Gdy wszyscy są gotowi, stuknij „Dalej”.</Sub>
      {session.endFact ? <FactCard factNumber={session.endFact.FactNumber} startOpen /> : null}
      <Panel>
        <Button
          data-testid="continue-button"
          onClick={() => session.command({ TypeString: TypeString.Continue, Response: 3 })}
        >
          Dalej
        </Button>
      </Panel>
    </Shell>
  );
}

export function CategoryScreen({ session }: { session: BridgeSession }) {
  const choices = (session.category?.CategoryChoices as { DisplayText: string; DoorIndex: number }[] | undefined) ?? [];
  const header = typeof session.category?.HeaderText === "string" ? session.category.HeaderText : null;
  const picked = session.categoryPick;
  const timeUp = session.categoryChoiceEnabled;

  return (
    <Shell accent={tintCss(session.category)}>
      <Title>Wybierz drzwi</Title>
      <Sub>{header ?? "Stuknij kategorię, którą chcesz. Możesz od razu, nie czekaj na koniec czasu."}</Sub>
      {picked != null ? (
        <p className="mt-2 text-sm text-teal-200" data-testid="category-picked">
          Wybrane: „{choices[picked]?.DisplayText ?? `drzwi ${picked + 1}`}”. Patrz na telewizor.
        </p>
      ) : timeUp ? (
        <p className="mt-2 text-sm text-amber-200">Czas minął, ale jeszcze możesz stuknąć drzwi.</p>
      ) : null}
      <AnswerGrid
        // Doors work from the moment they show, like Android CategorySelectionFragment
        // (selectionEnabled starts true); the console's request only ends the time.
        // The console wants the position in CategoryChoices (0..3), like CategorySelectionFragment
        // sends; DoorIndex is a different number (seen up to 8) and crashes the game (CE-34878-0).
        answers={choices.map((c, index) => ({ id: index, label: c.DisplayText }))}
        disabled={picked != null}
        selected={picked}
        onSelect={(id) => {
          const index = Number(id);
          session.log(
            `category picked: #${index} "${choices[index]?.DisplayText}" (door ${choices[index]?.DoorIndex}, ${timeUp ? "after" : "before"} the console's request)`,
          );
          session.pickCategory(index);
        }}
      />
    </Shell>
  );
}

export function CategoryOverrideScreen({ session }: { session: BridgeSession }) {
  const offerSeconds = Number(session.categoryOverride?.DurationSeconds ?? 0);
  const door = Number(session.categoryOverride?.DoorIndex ?? 0);
  const label = String(session.categoryOverride?.InitialCategorySelectChoice ?? "Override");
  const startedAt = useRef(performance.now());
  const [sent, setSent] = useState(false);
  const remaining = useCountdown(offerSeconds > 0 ? offerSeconds : null, !sent);

  useEffect(() => {
    startedAt.current = performance.now();
    setSent(false);
  }, [session.categoryOverride?.DoorIndex, session.categoryOverride?.InitialCategorySelectChoice]);

  return (
    <Shell>
      <Title>Power pick</Title>
      <Sub>
        Override door {door}: {label}
      </Sub>
      {offerSeconds > 0 ? <TimerBar remaining={remaining} total={offerSeconds} /> : null}
      <Panel>
        {sent ? (
          <p className="text-sm text-teal-200" data-testid="override-sent">
            Override sent (elapsed seconds). Waiting for console stop / success — do not send Stop response early.
          </p>
        ) : (
          <Button
            data-testid="override-button"
            onClick={() => {
              const elapsed = Math.max(0, (performance.now() - startedAt.current) / 1000);
              setSent(true);
              // Android PowerPickFragment: DurationSeconds = elapsed wall time, not offer length.
              session.command({
                TypeString: TypeString.ClientCategorySelectOverride,
                DurationSeconds: elapsed,
              });
            }}
          >
            Use power pick
          </Button>
        )}
        <p className="text-xs text-slate-400">
          Stop response is sent automatically when the console sends ServerStopCategorySelectOverride (Android parity).
        </p>
      </Panel>
    </Shell>
  );
}

export function TriviaScreen({ session }: { session: BridgeSession }) {
  const message = session.trivia;
  const questionId = String(message?.QuestionID ?? "");
  const duration = Number(message?.QuestionDuration ?? 0);
  const answers = (message?.Answers as { DisplayIndex: number; DisplayText: string; IsCorrect?: boolean }[] | undefined) ?? [];
  const powers = useMemo(() => (message?.PowerPlays as PowerStack[] | undefined) ?? [], [message]);
  const players = (message?.PowerPlayPlayers as { SlotIndex: number; Name: string }[] | undefined) ?? [];
  const isFinal = Number(message?.RoundType) === 5;
  const effects = useMemo(() => effectsFrom(powers), [powers]);
  const [chosen, setChosen] = useState<number | null>(null);
  const [penalty, setPenalty] = useState<"bomb" | "wrong" | null>(null);
  const startedAt = useRef(performance.now());
  const submitted = useRef(false);
  const wrongAnswers = useRef(0);
  const penaltyTimer = useRef<number | null>(null);
  // A new question seeds new ice cracks, bites and bombs.
  const seed = useMemo(() => {
    let hash = 7;
    for (const char of questionId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return hash;
  }, [questionId]);

  useEffect(() => {
    startedAt.current = performance.now();
    submitted.current = false;
    wrongAnswers.current = 0;
    setChosen(null);
    setPenalty(null);
    if (powers.length > 0) {
      session.log(`trivia ${questionId} effects ${JSON.stringify(effects)} from ${JSON.stringify(powers)}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questionId]);

  useEffect(() => () => {
    if (penaltyTimer.current) window.clearTimeout(penaltyTimer.current);
  }, []);

  function submit(index: number, answerTime?: number) {
    if (submitted.current) return;
    submitted.current = true;
    setChosen(index);
    const elapsed = answerTime ?? Math.min(duration, Math.max(0, (performance.now() - startedAt.current) / 1000));
    session.command({
      TypeString: TypeString.ClientTriviaAnswer,
      ChosenAnswerDisplayIndex: index,
      AnswerTime: elapsed,
      NumWrongAnswers: wrongAnswers.current,
      _questionId: questionId,
    });
  }

  function startPenalty(kind: "bomb" | "wrong") {
    setPenalty(kind);
    if (penaltyTimer.current) window.clearTimeout(penaltyTimer.current);
    penaltyTimer.current = window.setTimeout(() => setPenalty(null), PENALTY_MS);
  }

  // Android sends "no answer" (-1) itself when the time runs out.
  const remaining = useCountdown(duration, chosen == null && Boolean(questionId), () => submit(-1, duration));

  function choose(index: number) {
    if (submitted.current || penalty) return;
    const answer = answers.find((a) => a.DisplayIndex === index);
    // In the final round a wrong answer costs 1.9 s and you may try again.
    if (isFinal && answer && answer.IsCorrect === false) {
      wrongAnswers.current += 1;
      startPenalty("wrong");
      return;
    }
    submit(index);
  }

  const culpritNames = Array.from(
    new Set(
      powers.flatMap((p) => p.Culprits ?? []).map((slot) => players.find((player) => player.SlotIndex === slot)?.Name).filter(Boolean),
    ),
  );

  return (
    <Shell accent={tintCss(message)}>
      <Title>{isFinal ? "Finał" : "Pytanie"}</Title>
      <Sub>{String(message?.QuestionText ?? "")}</Sub>
      <TimerBar remaining={remaining} total={duration || 1} />
      {powers.length > 0 ? (
        <p data-testid="trivia-powers" className="mt-2 border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-sm text-amber-100">
          Dostajesz: {powers.map((p) => `${POWER_TYPE_LABELS[p.PowerType] ?? `moc ${p.PowerType}`}${p.Count > 1 ? ` ×${p.Count}` : ""}`).join(", ")}
          {culpritNames.length > 0 ? ` (od: ${culpritNames.join(", ")})` : ""}
        </p>
      ) : null}
      {isFinal ? <p className="mt-2 text-xs text-rose-200">Finał: zła odpowiedź blokuje na chwilę, ale możesz próbować dalej.</p> : null}
      <EffectAnswerBoard
        answers={answers
          .slice()
          .sort((a, b) => a.DisplayIndex - b.DisplayIndex)
          .map((a) => ({ id: a.DisplayIndex, label: a.DisplayText }))}
        effects={effects}
        disabled={chosen != null || penalty != null}
        selected={chosen}
        seed={seed}
        onSelect={choose}
        onBombExploded={() => {
          session.log(`trivia ${questionId} bomb exploded`);
          startPenalty("bomb");
        }}
      />
      {chosen != null ? (
        <p className="mt-3 text-sm text-teal-200">{chosen === -1 ? "Czas minął." : "Odpowiedź wysłana. Patrz na telewizor."}</p>
      ) : null}
      {penalty ? <PenaltyOverlay kind={penalty} /> : null}
    </Shell>
  );
}

export function PowerPlayScreen({ session }: { session: BridgeSession }) {
  const message = session.powerPlay;
  const plays = (message?.PowerPlays as {
    DisplayIndex: number;
    PowerType: number;
    TargetCount: number;
    PowerPlayTargets: number[];
  }[] | undefined) ?? [];
  const players = (message?.PowerPlayPlayers as { SlotIndex: number; Name: string; Self: boolean; Away: boolean }[] | undefined) ?? [];
  const [picked, setPicked] = useState<number | null>(null);
  const [sent, setSent] = useState(false);

  const selected = plays.find((p) => p.DisplayIndex === picked) ?? null;

  function sendChoice(slot: number, targetSlots: number[]) {
    setSent(true);
    session.command({
      TypeString: TypeString.ClientPowerPlayChoice,
      PowerPlaySlotIndex: slot,
      TargetSlotIndex: targetSlots,
    });
  }

  // Android: TargetCount > 1 = confirm "Everyone" with PowerPlayTargets verbatim;
  // TargetCount == 1 = pick one slot from PowerPlayTargets (may include self);
  // TargetCount <= 0 = no target list.
  const mode =
    selected == null
      ? "pick"
      : selected.TargetCount > 1
        ? "everyone"
        : selected.TargetCount === 1
          ? "single"
          : "none";

  const candidates = useMemo(() => {
    if (!selected || mode !== "single") return [];
    const listed = selected.PowerPlayTargets ?? [];
    return players.filter((p) => listed.includes(p.SlotIndex) && !p.Away);
  }, [selected, players, mode]);

  return (
    <Shell>
      <Title>Wybierz moc</Title>
      <Sub>Stuknij moc, potem wybierz, na kogo. Działa w następnym pytaniu.</Sub>
      <div className="mt-4 grid gap-2">
        {plays.map((play) =>
          play.PowerType < 0 ? (
            // PowerType -1 (PowerTarget -1, no targets): an empty slot. Nothing to pick there.
            <div
              key={play.DisplayIndex}
              data-testid={`power-empty-${play.DisplayIndex}`}
              className="min-h-14 border border-dashed border-slate-700 px-4 py-3 text-left text-slate-500"
            >
              <span className="font-semibold">Puste miejsce</span>
              <span className="mt-1 block text-xs">Tu nie masz mocy w tej rundzie.</span>
            </div>
          ) : (
          <button
            key={play.DisplayIndex}
            type="button"
            disabled={sent}
            data-testid={`power-${play.DisplayIndex}`}
            onClick={() => {
              setPicked(play.DisplayIndex);
              if (play.TargetCount <= 0) sendChoice(play.DisplayIndex, []);
            }}
            className={`min-h-14 border px-4 py-3 text-left ${
              picked === play.DisplayIndex ? "border-coral-400 bg-coral-500/20" : "border-slate-600 bg-slate-900"
            }`}
          >
            <span className="font-semibold">{POWER_TYPE_LABELS[play.PowerType] ?? `Moc ${play.PowerType}`}</span>
            {POWER_TYPE_HINTS[play.PowerType] ? (
              <span className="mt-1 block text-sm text-slate-300">{POWER_TYPE_HINTS[play.PowerType]}</span>
            ) : null}
            <span className="mt-1 block text-xs text-slate-400">
              {play.TargetCount > 1 ? "Na wszystkich" : play.TargetCount === 1 ? "Na jedną osobę" : "Działa od razu"}
            </span>
          </button>
          ),
        )}
      </div>
      {mode === "everyone" && selected && !sent ? (
        <Panel>
          <p className="text-sm text-slate-300">Ta moc trafia we wszystkich.</p>
          <Button
            data-testid="power-everyone"
            onClick={() => sendChoice(selected.DisplayIndex, [...(selected.PowerPlayTargets ?? [])])}
          >
            Użyj na wszystkich
          </Button>
        </Panel>
      ) : null}
      {mode === "single" && selected && !sent ? (
        <Panel>
          <p className="text-sm text-slate-300">Na kogo?</p>
          <div className="grid gap-2">
            {candidates.map((player) => (
              <button
                key={player.SlotIndex}
                type="button"
                data-testid={`power-target-${player.SlotIndex}`}
                className="min-h-12 border border-slate-600 px-3 py-2 text-left"
                onClick={() => sendChoice(selected.DisplayIndex, [player.SlotIndex])}
              >
                {player.Name}{player.Self ? " (ty)" : ""}
              </button>
            ))}
          </div>
        </Panel>
      ) : null}
      {sent ? <p className="mt-3 text-sm text-teal-200">Wybrane. Patrz na telewizor.</p> : null}
    </Shell>
  );
}

type LinkItem = { DisplayText: string; AnswerID: string; Direction: number; MatchIndex: number };

/**
 * Android LinkingPairsFragment: "...AnswerA01" pairs with "...AnswerB01" (the part after
 * "Answer" minus its first letter). MatchIndex is only the order items are dealt in.
 */
export function linkMatchKey(answerId: string): string {
  const at = answerId.indexOf("Answer");
  if (at < 0) return answerId;
  const after = answerId.slice(at + "Answer".length);
  return after.length >= 2 ? after.slice(1) : answerId;
}

const LINK_SLOTS = 3;

type LinkBoard = { left: (LinkItem | null)[]; right: (LinkItem | null)[]; leftQueue: LinkItem[]; rightQueue: LinkItem[] };

function shuffledEmpty(slots: (LinkItem | null)[]): number[] {
  return slots
    .map((item, index) => (item ? -1 : index))
    .filter((index) => index >= 0)
    .sort(() => Math.random() - 0.5);
}

/** Deal up to three items per column; make sure at least one visible pair can be linked. */
function dealLinks(board: LinkBoard): LinkBoard {
  const left = board.left.slice();
  const right = board.right.slice();
  const leftQueue = board.leftQueue.slice();
  const rightQueue = board.rightQueue.slice();
  for (const index of shuffledEmpty(left)) if (leftQueue.length) left[index] = leftQueue.shift()!;
  for (const index of shuffledEmpty(right)) if (rightQueue.length) right[index] = rightQueue.shift()!;
  const leftKeys = new Set(left.filter(Boolean).map((item) => linkMatchKey(item!.AnswerID)));
  const visibleMatch = right.some((item) => item && leftKeys.has(linkMatchKey(item.AnswerID)));
  if (!visibleMatch) {
    // Swap in the partner of a visible item from the queue, as Android's ensureMatch does.
    for (const item of left) {
      if (!item) continue;
      const at = rightQueue.findIndex((candidate) => linkMatchKey(candidate.AnswerID) === linkMatchKey(item.AnswerID));
      const slot = right.findIndex((candidate) => candidate != null);
      if (at >= 0) {
        const [match] = rightQueue.splice(at, 1);
        if (slot >= 0) rightQueue.push(right[slot]!);
        right[slot >= 0 ? slot : right.findIndex((candidate) => candidate == null)] = match;
        return { left, right, leftQueue, rightQueue };
      }
    }
    for (const item of right) {
      if (!item) continue;
      const at = leftQueue.findIndex((candidate) => linkMatchKey(candidate.AnswerID) === linkMatchKey(item.AnswerID));
      const slot = left.findIndex((candidate) => candidate != null);
      if (at >= 0) {
        const [match] = leftQueue.splice(at, 1);
        if (slot >= 0) leftQueue.push(left[slot]!);
        left[slot >= 0 ? slot : left.findIndex((candidate) => candidate == null)] = match;
        return { left, right, leftQueue, rightQueue };
      }
    }
  }
  return { left, right, leftQueue, rightQueue };
}

export function LinkingScreen({ session }: { session: BridgeSession }) {
  const message = session.linking;
  const questionId = String(message?.QuestionID ?? "");
  const duration = Number(message?.QuestionDuration ?? 0);
  const answers = useMemo(() => (message?.LinkingAnswers as LinkItem[] | undefined) ?? [], [message]);
  // Direction 1 = left column (quotes, descriptions), 2 = right column (who / what).
  const all = useMemo(() => answers.slice().sort((a, b) => a.MatchIndex - b.MatchIndex), [answers]);
  const totalPairs = useMemo(() => {
    const leftKeys = new Set(all.filter((a) => a.Direction === 1).map((a) => linkMatchKey(a.AnswerID)));
    return all.filter((a) => a.Direction === 2 && leftKeys.has(linkMatchKey(a.AnswerID))).length;
  }, [all]);
  const [board, setBoard] = useState<LinkBoard>({ left: [], right: [], leftQueue: [], rightQueue: [] });
  const [fromId, setFromId] = useState<string | null>(null);
  const [flash, setFlash] = useState<{ ok: boolean; text: string } | null>(null);
  const [correctCount, setCorrectCount] = useState(0);
  const [sent, setSent] = useState(false);
  const attempts = useRef<{ FromID: string; ToID: string; Correct: boolean }[]>([]);
  const correctRef = useRef(0);
  const sentRef = useRef(false);
  const flashTimer = useRef<number | null>(null);

  useEffect(() => {
    attempts.current = [];
    correctRef.current = 0;
    sentRef.current = false;
    setSent(false);
    setCorrectCount(0);
    setFromId(null);
    setFlash(null);
    setBoard(
      dealLinks({
        left: new Array(LINK_SLOTS).fill(null),
        right: new Array(LINK_SLOTS).fill(null),
        leftQueue: all.filter((a) => a.Direction === 1),
        rightQueue: all.filter((a) => a.Direction === 2),
      }),
    );
    session.log(`linking ${questionId}: ${all.length} items, ${totalPairs} pairs`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questionId, all]);

  useEffect(() => () => {
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
  }, []);

  function submit() {
    if (sentRef.current) return;
    sentRef.current = true;
    setSent(true);
    session.log(`linking ${questionId}: sending ${correctRef.current}/${totalPairs} correct, ${attempts.current.length} attempts`);
    session.command({
      TypeString: TypeString.ClientLinkingAnswer,
      ClientLinkingCorrectAnswerCount: correctRef.current,
      ClientAnswers: attempts.current,
    });
  }

  const remaining = useCountdown(duration, !sent && Boolean(questionId), submit);

  function link(rightIndex: number) {
    const leftIndex = board.left.findIndex((item) => item?.AnswerID === fromId);
    const from = board.left[leftIndex];
    const to = board.right[rightIndex];
    if (!from || !to || sentRef.current || flash) return;
    const correct = linkMatchKey(from.AnswerID) === linkMatchKey(to.AnswerID);
    attempts.current.push({ FromID: from.AnswerID, ToID: to.AnswerID, Correct: correct });
    setFromId(null);
    setFlash({ ok: correct, text: `${from.DisplayText} → ${to.DisplayText}` });
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    if (correct) {
      correctRef.current += 1;
      setCorrectCount(correctRef.current);
      const cleared: LinkBoard = {
        ...board,
        left: board.left.map((item, index) => (index === leftIndex ? null : item)),
        right: board.right.map((item, index) => (index === rightIndex ? null : item)),
      };
      setBoard(cleared);
      flashTimer.current = window.setTimeout(() => {
        setFlash(null);
        if (correctRef.current >= totalPairs) {
          submit();
          return;
        }
        const next = dealLinks(cleared);
        setBoard(next);
        const leftKeys = new Set(next.left.filter(Boolean).map((item) => linkMatchKey(item!.AnswerID)));
        if (!next.right.some((item) => item && leftKeys.has(linkMatchKey(item.AnswerID)))) submit();
      }, 500);
    } else {
      flashTimer.current = window.setTimeout(() => setFlash(null), 500);
    }
  }

  const cell = "min-h-20 w-full border px-2 py-2 text-sm font-medium leading-snug transition";

  return (
    <Shell>
      <Title>Łączenie</Title>
      <Sub>{String(message?.QuestionText ?? "Połącz w pary")}</Sub>
      <TimerBar remaining={remaining} total={duration || 1} />
      <p className="mt-3 text-sm text-slate-300">
        {sent
          ? "Odpowiedź wysłana. Patrz na telewizor."
          : fromId
            ? "Teraz stuknij pasującą odpowiedź po prawej."
            : "Stuknij coś po lewej, potem pasującą rzecz po prawej."}
        {!sent && totalPairs > 0 ? <span className="ml-2 text-teal-200">Zostało: {Math.max(0, totalPairs - correctCount)}</span> : null}
      </p>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <div className="space-y-2">
          {board.left.map((item, index) =>
            item ? (
              <button
                key={item.AnswerID}
                type="button"
                data-testid={`link-left-${item.AnswerID}`}
                disabled={sent}
                onClick={() => setFromId(fromId === item.AnswerID ? null : item.AnswerID)}
                className={`${cell} ${
                  fromId === item.AnswerID ? "border-coral-400 bg-coral-500/25 text-coral-50" : "border-slate-600 bg-slate-900 text-slate-50"
                }`}
              >
                {item.DisplayText}
              </button>
            ) : (
              <div key={`left-empty-${index}`} className={`${cell} border-transparent`} />
            ),
          )}
        </div>
        <div className="space-y-2">
          {board.right.map((item, index) =>
            item ? (
              <button
                key={item.AnswerID}
                type="button"
                data-testid={`link-right-${item.AnswerID}`}
                disabled={sent || !fromId}
                onClick={() => link(index)}
                className={`${cell} border-teal-700/70 bg-teal-950/50 text-teal-50 disabled:opacity-60`}
              >
                {item.DisplayText}
              </button>
            ) : (
              <div key={`right-empty-${index}`} className={`${cell} border-transparent`} />
            ),
          )}
        </div>
      </div>
      {flash ? (
        <p className={`mt-3 border px-3 py-2 text-sm ${flash.ok ? "border-teal-400 bg-teal-900/50 text-teal-50" : "border-rose-400 bg-rose-950/60 text-rose-50"}`}>
          {flash.ok ? "Dobrze! " : "Nie pasuje: "}
          {flash.text}
        </p>
      ) : null}
    </Shell>
  );
}

export function OrderingScreen({ session }: { session: BridgeSession }) {
  const message = session.ordering;
  const duration = Number(message?.QuestionDuration ?? 0);
  const data = (message?.OrderingAnswerData as { WordsInCorrectOrder: string[] }[] | undefined) ?? [];
  const words = data[0]?.WordsInCorrectOrder ?? [];
  const [order, setOrder] = useState<string[]>([]);
  const [pool, setPool] = useState<string[]>([]);
  const [sent, setSent] = useState(false);
  const remaining = useCountdown(duration, !sent);

  useEffect(() => {
    const shuffled = [...words].sort(() => Math.random() - 0.5);
    setPool(shuffled);
    setOrder([]);
    setSent(false);
  }, [message?.ChallengeId, words.join("|")]);

  return (
    <Shell>
      <Title>Ordering</Title>
      <Sub>{String(message?.QuestionText ?? "Put these in order")}</Sub>
      <TimerBar remaining={remaining} total={duration || 1} />
      <Panel>
        <p className="text-xs uppercase tracking-wide text-teal-300">Your order</p>
        <div className="flex flex-wrap gap-2">
          {order.map((word, index) => (
            <button
              key={`${word}-${index}`}
              type="button"
              className="border border-coral-400/60 bg-coral-500/10 px-3 py-2 text-sm"
              onClick={() => {
                setOrder((prev) => prev.filter((_, i) => i !== index));
                setPool((prev) => [...prev, word]);
              }}
            >
              {word}
            </button>
          ))}
        </div>
        <p className="text-xs uppercase tracking-wide text-teal-300">Remaining</p>
        <div className="flex flex-wrap gap-2">
          {pool.map((word, index) => (
            <button
              key={`${word}-pool-${index}`}
              type="button"
              className="border border-slate-600 px-3 py-2 text-sm"
              onClick={() => {
                setPool((prev) => prev.filter((_, i) => i !== index));
                setOrder((prev) => [...prev, word]);
              }}
            >
              {word}
            </button>
          ))}
        </div>
        <Button
          disabled={sent}
          onClick={() => {
            setSent(true);
            let correct = 0;
            for (let i = 0; i < words.length; i += 1) {
              if (order[i] === words[i]) correct += 1;
            }
            session.command({
              TypeString: TypeString.ClientOrderingAnswer,
              ClientOrderingCorrectAnswerCount: correct,
            });
          }}
        >
          Submit order
        </Button>
      </Panel>
    </Shell>
  );
}

export function SortingScreen({ session }: { session: BridgeSession }) {
  const message = session.sorting;
  const duration = Number(message?.QuestionDuration ?? 0);
  const leftLabel = String(message?.LeftBucketLabel ?? "Left");
  const rightLabel = String(message?.RightBucketLabel ?? "Right");
  const leftId = String(message?.LeftBucketID ?? "L");
  const rightId = String(message?.RightBucketID ?? "R");
  const answers = (message?.SortingAnswers as { DisplayText: string; AnswerID: string; AnswerDirection: number }[] | undefined) ?? [];
  const [index, setIndex] = useState(0);
  const [results, setResults] = useState<{ AnswerID: string; AnswerBucketID: string; Correct: boolean }[]>([]);
  const [sent, setSent] = useState(false);
  const resultsRef = useRef(results);
  resultsRef.current = results;
  const sentRef = useRef(sent);
  sentRef.current = sent;

  function finish(next: typeof results) {
    if (sentRef.current) return;
    setSent(true);
    sentRef.current = true;
    session.command({
      TypeString: TypeString.ClientSortingAnswer,
      ClientSortingCorrectAnswerCount: next.filter((r) => r.Correct).length,
      SortingAnswers: next,
    });
  }

  const remaining = useCountdown(duration, !sent, () => finish(resultsRef.current));
  const current = answers[index];

  function place(bucketId: string, direction: number) {
    if (!current || sent) return;
    const entry = {
      AnswerID: current.AnswerID,
      AnswerBucketID: bucketId,
      Correct: current.AnswerDirection === direction,
    };
    const next = [...results, entry];
    setResults(next);
    if (index + 1 >= answers.length) finish(next);
    else setIndex(index + 1);
  }

  return (
    <Shell>
      <Title>Sorting</Title>
      <Sub>{String(message?.QuestionText ?? "")}</Sub>
      <TimerBar remaining={remaining} total={duration || 1} />
      {current && !sent ? (
        <Panel>
          <p className="text-lg font-semibold text-cyan-50">{current.DisplayText}</p>
          <div className="grid grid-cols-2 gap-2">
            <Button onClick={() => place(leftId, 1)}>{leftLabel}</Button>
            <Button variant="secondary" onClick={() => place(rightId, 2)}>
              {rightLabel}
            </Button>
          </div>
          <p className="text-xs text-slate-400">
            {index + 1} / {answers.length}
          </p>
        </Panel>
      ) : (
        <p className="mt-4 text-sm text-teal-200">Sorting answer sent.</p>
      )}
    </Shell>
  );
}

export function EliminatingScreen({ session }: { session: BridgeSession }) {
  const message = session.eliminating;
  const duration = Number(message?.QuestionDuration ?? 0);
  const rows = (message?.EliminatingAnswerData as { CorrectAnswer: string; IncorrectAnswers: string[] }[] | undefined) ?? [];
  const [row, setRow] = useState(0);
  const [correctCount, setCorrectCount] = useState(0);
  const [sent, setSent] = useState(false);
  const remaining = useCountdown(duration, !sent);
  const current = rows[row];
  const options = useMemo(() => {
    if (!current) return [];
    return [current.CorrectAnswer, ...(current.IncorrectAnswers ?? [])].sort(() => Math.random() - 0.5);
  }, [current, row]);

  return (
    <Shell>
      <Title>Elimination</Title>
      <Sub>{String(message?.QuestionText ?? "Decades elimination")}</Sub>
      <p className="mt-1 text-xs text-amber-200">Decades minigame — encoded, console acceptance unproven.</p>
      <TimerBar remaining={remaining} total={duration || 1} />
      {current && !sent ? (
        <AnswerGrid
          answers={options.map((label, i) => ({ id: i, label }))}
          onSelect={(id) => {
            const pick = options[Number(id)];
            const nextCorrect = correctCount + (pick === current.CorrectAnswer ? 1 : 0);
            setCorrectCount(nextCorrect);
            if (row + 1 >= rows.length) {
              setSent(true);
              session.command({ TypeString: TypeString.ClientEliminatingAnswer, AnswerCount: nextCorrect });
            } else setRow(row + 1);
          }}
        />
      ) : (
        <p className="mt-3 text-sm text-teal-200">Answer sent.</p>
      )}
    </Shell>
  );
}

export function MissingLetterScreen({ session }: { session: BridgeSession }) {
  const message = session.missingLetter;
  const duration = Number(message?.QuestionDuration ?? 0);
  const rows = (message?.MissingLetterAnswerData as { correct: string; letters: string; finalDisplay: string }[] | undefined) ?? [];
  const [row, setRow] = useState(0);
  const [correctCount, setCorrectCount] = useState(0);
  const [sent, setSent] = useState(false);
  const remaining = useCountdown(duration, !sent);
  const current = rows[row];

  return (
    <Shell>
      <Title>Missing letter</Title>
      <Sub>{String(message?.Question ?? "Fill the letter")}</Sub>
      <p className="mt-1 text-xs text-amber-200">Decades prototype message — not silently faked as classic play.</p>
      <TimerBar remaining={remaining} total={duration || 1} />
      {current && !sent ? (
        <Panel>
          <p className="font-mono text-xl tracking-widest">{current.finalDisplay}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {[...current.letters].map((letter, index) => (
              <button
                key={`${letter}-${index}`}
                type="button"
                className="min-h-12 min-w-12 border border-slate-600 bg-slate-900 text-lg font-bold"
                onClick={() => {
                  const next = correctCount + (letter === current.correct ? 1 : 0);
                  setCorrectCount(next);
                  if (row + 1 >= rows.length) {
                    setSent(true);
                    session.command({
                      TypeString: TypeString.ClientMissingLetterAnswer,
                      ClientMissingLetterCorrectAnswerCount: next,
                    });
                  } else setRow(row + 1);
                }}
              >
                {letter}
              </button>
            ))}
          </div>
        </Panel>
      ) : (
        <p className="mt-3 text-sm text-teal-200">Answer sent.</p>
      )}
    </Shell>
  );
}

export function MatchingScreen({ session }: { session: BridgeSession }) {
  const message = session.matching;
  const duration = Number(message?.QuestionDuration ?? 0);
  const pairs = (message?.MatchingData as { QuestionText: string; AnswerText: string }[] | undefined) ?? [];
  const dummies = (message?.DummyAnswerData as string[] | undefined) ?? [];
  const [index, setIndex] = useState(0);
  const [correctCount, setCorrectCount] = useState(0);
  const [sent, setSent] = useState(false);
  const remaining = useCountdown(duration, !sent);
  const current = pairs[index];
  const options = useMemo(() => {
    if (!current) return [];
    return [current.AnswerText, ...dummies].sort(() => Math.random() - 0.5);
  }, [current, dummies, index]);

  return (
    <Shell>
      <Title>Matching</Title>
      <Sub>Decades matching challenge</Sub>
      <TimerBar remaining={remaining} total={duration || 1} />
      {current && !sent ? (
        <>
          <p className="mt-4 text-lg font-semibold">{current.QuestionText}</p>
          <AnswerGrid
            answers={options.map((label, i) => ({ id: i, label }))}
            onSelect={(id) => {
              const pick = options[Number(id)];
              const next = correctCount + (pick === current.AnswerText ? 1 : 0);
              setCorrectCount(next);
              session.command({ TypeString: TypeString.ClientOngoingChallenge, CorrectAnswerCount: next });
              if (index + 1 >= pairs.length) {
                setSent(true);
                session.command({ TypeString: TypeString.ClientMatchingAnswer, ClientMatchingCorrectAnswerCount: next });
              } else setIndex(index + 1);
            }}
          />
        </>
      ) : (
        <p className="mt-3 text-sm text-teal-200">Matching complete.</p>
      )}
    </Shell>
  );
}

/**
 * The winner's reward (Android EndOfGameFactFragment): a rolled-up scroll; a tap opens it and
 * shows the fact the console picked.
 */
export function FactCard({ factNumber, startOpen = false }: { factNumber: unknown; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  return (
    <button
      type="button"
      data-testid="fact-scroll"
      onClick={() => setOpen(true)}
      className="mt-4 w-full rounded-2xl border-2 border-amber-300 bg-amber-100 p-5 text-left text-slate-900 shadow-lg"
    >
      {open ? (
        <>
          <p className="text-xs font-semibold uppercase tracking-wide text-amber-700">Ciekawostka dla zwycięzcy</p>
          <p data-testid="fact-text" className="mt-2 text-lg font-semibold leading-snug">
            {factFor(factNumber)}
          </p>
        </>
      ) : (
        <p className="text-center text-lg font-semibold">📜 Stuknij, żeby rozwinąć zwój z ciekawostką</p>
      )}
    </button>
  );
}

export function EndFactScreen({ session }: { session: BridgeSession }) {
  return (
    <Shell accent={tintCss(session.colour)}>
      <Title>Wygrana! 🏆</Title>
      <Sub>Konsola przyznała ci nagrodę: ciekawostkę, której nikt inny nie zobaczy.</Sub>
      <FactCard factNumber={session.endFact?.FactNumber} />
    </Shell>
  );
}

export function GameOverScreen({ session }: { session: BridgeSession }) {
  return (
    <Shell accent={tintCss(session.colour)}>
      <Title>Koniec gry</Title>
      <Sub>Wyniki są na telewizorze.</Sub>
      {session.endFact ? <FactCard factNumber={session.endFact.FactNumber} startOpen /> : null}
      <Panel>
        <p className="text-sm text-slate-300">
          Zostajesz w pokoju. Gdy na konsoli zacznie się nowa gra, ten telefon sam przejdzie do wyboru imienia i
          postaci.
        </p>
        <Button data-testid="leave-room" onClick={() => session.disconnect()}>
          Wyjdź z pokoju
        </Button>
      </Panel>
      {session.notice ? <p className="mt-3 text-sm text-amber-200">{session.notice}</p> : null}
    </Shell>
  );
}

export function ActiveScreen({ session }: { session: BridgeSession }) {
  if (!session.joined || session.connection !== "assigned") {
    return <ConnectScreen session={session} />;
  }
  if (!session.profileSubmitted && session.phase === "setup") {
    return <SetupScreen session={session} />;
  }
  switch (session.phase) {
    case "connect":
      return <ConnectScreen session={session} />;
    case "setup":
      return <SetupScreen session={session} />;
    case "lobby":
      return <LobbyScreen session={session} />;
    case "holding":
      return <HoldingScreen session={session} />;
    case "continue":
      return <ContinueScreen session={session} />;
    case "category":
      return <CategoryScreen session={session} />;
    case "categoryOverride":
      return <CategoryOverrideScreen session={session} />;
    case "trivia":
      return <TriviaScreen session={session} />;
    case "powerPlay":
      return <PowerPlayScreen session={session} />;
    case "linking":
      return <LinkingScreen session={session} />;
    case "ordering":
      return <OrderingScreen session={session} />;
    case "sorting":
      return <SortingScreen session={session} />;
    case "eliminating":
      return <EliminatingScreen session={session} />;
    case "missingLetter":
      return <MissingLetterScreen session={session} />;
    case "matching":
      return <MatchingScreen session={session} />;
    case "endFact":
      return <EndFactScreen session={session} />;
    case "gameOver":
      return <GameOverScreen session={session} />;
    default:
      return <HoldingScreen session={session} />;
  }
}
