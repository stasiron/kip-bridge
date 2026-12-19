"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  type AvatarStatus,
  type BridgeErrorFrame,
  type BridgeSnapshotFrame,
  type BridgeStateFrame,
  type BridgeStatusBody,
  type ConnectionState,
  type ConsoleInfo,
  type WireMessage,
  QUIZ_ACTION,
  TypeString,
  errorHint,
} from "./types";
import {
  forgetActiveSession,
  forgetJoinCode,
  getOrCreateDeviceUid,
  rememberActiveSession,
  rememberConsole,
  rememberJoinCode,
} from "./uid";

export type GamePhase =
  | "connect"
  | "setup"
  | "lobby"
  | "holding"
  | "continue"
  | "category"
  | "categoryOverride"
  | "trivia"
  | "powerPlay"
  | "linking"
  | "ordering"
  | "sorting"
  | "eliminating"
  | "missingLetter"
  | "matching"
  | "endFact"
  | "gameOver";

export interface BridgeSession {
  ready: boolean;
  socketOpen: boolean;
  status: BridgeStatusBody | null;
  connection: ConnectionState | null;
  playerId: number | null;
  slotId: number | null;
  displayName: string | null;
  localAddress: string | null;
  decades: boolean;
  uid: string;
  joined: boolean;
  phase: GamePhase;
  avatars: AvatarStatus[];
  selectedAvatarId: string | null;
  /** The console confirmed selectedAvatarId for this player (Android waits for this too). */
  avatarConfirmed: boolean;
  /** The console sent ClientQuizCommand READY: the start button works now. */
  readyEnabled: boolean;
  playerName: string | null;
  lastScreen: WireMessage | null;
  holdingText: string;
  holdingType: number | null;
  category: WireMessage | null;
  categoryOverride: WireMessage | null;
  trivia: WireMessage | null;
  powerPlay: WireMessage | null;
  linking: WireMessage | null;
  ordering: WireMessage | null;
  sorting: WireMessage | null;
  eliminating: WireMessage | null;
  missingLetter: WireMessage | null;
  matching: WireMessage | null;
  endFact: WireMessage | null;
  /** The console sent ServerRequestCategorySelectChoice: the door time is over. */
  categoryChoiceEnabled: boolean;
  /** Door this phone picked in the current category round (position in CategoryChoices). */
  categoryPick: number | null;
  /** Pick a door: sent at once, and again when the console asks (Android does both). */
  pickCategory: (index: number) => void;
  consoles: ConsoleInfo[];
  discovering: boolean;
  error: { code: string; detail: string; hint: string } | null;
  notice: string | null;
  colour: WireMessage | null;
  profileSubmitted: boolean;
  rejoining: boolean;
  clearError: () => void;
  discover: () => void;
  join: (input: { code: string; consoleHost: string; consolePort?: number }) => void;
  disconnect: () => void;
  command: (message: Record<string, unknown>) => void;
  sendPortrait: (playerName: string, imageBase64: string) => void;
  requestImage: (guid: string) => void;
  setLocalPlayerName: (name: string) => void;
  markProfileSubmitted: () => void;
  /** Write a line into the PC bridge's log file. */
  log: (message: string, level?: "info" | "error") => void;
}

function sessionUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/session`;
}

function asAvatars(messages: WireMessage[]): AvatarStatus[] {
  const map = new Map<string, AvatarStatus>();
  for (const message of messages) {
    if (message.TypeString !== TypeString.ServerAvatarStatus) continue;
    if (typeof message.AvatarID !== "string") continue;
    map.set(message.AvatarID, {
      AvatarID: message.AvatarID,
      Available: Boolean(message.Available),
    });
  }
  return [...map.values()];
}

function phaseFromScreen(screen: WireMessage | null, fallback: GamePhase): GamePhase {
  if (!screen) return fallback;
  switch (screen.TypeString) {
    case TypeString.ClientHoldingScreen:
    case TypeString.RejoiningProfile:
      return "holding";
    case TypeString.ClientQuizCommand: {
      const action = Number(screen.action);
      if (action === QUIZ_ACTION.CONTINUE) return "continue";
      if (action === QUIZ_ACTION.READY) return "lobby";
      if (action === QUIZ_ACTION.RESET_TO_NAME) return "setup";
      if (action === QUIZ_ACTION.EXIT) return "gameOver";
      return "holding";
    }
    case TypeString.ServerCategorySelectChoices:
      return "category";
    case TypeString.ServerBeginTrivia:
      return "trivia";
    case TypeString.ServerBeginPowerPlay:
      return "powerPlay";
    case TypeString.ServerBeginLinking:
      return "linking";
    case TypeString.ServerBeginOrdering:
      return "ordering";
    case TypeString.ServerBeginSorting:
      return "sorting";
    case TypeString.ServerBeginEliminating:
      return "eliminating";
    case TypeString.ServerBeginMissingLetter:
      return "missingLetter";
    case TypeString.ServerBeginMatching:
      return "matching";
    case TypeString.ClientEndOfGameFact:
      return "endFact";
    default:
      return fallback;
  }
}

const ADDING_SLOT_NOTICE = "Komputer przygotowuje miejsce dla tego telefonu… (do 15 s)";
/** Join refusals that send the phone back to the connect screen. */
const JOIN_REFUSED_CODES = new Set([
  "bad_join_code",
  "endpoint_exhausted",
  "slots_unavailable",
  "slot_add_failed",
  "connect_timeout",
  "udp_bind_failed",
  "no_lan_address",
  "bad_console_address",
  "session_conflict",
  "join_timeout",
]);
/**
 * Longest a join may stay in probing/handshaking before the phone gives up.
 * Covers adding a seat (bridge waits up to 15 s) plus the 5 s console handshake.
 */
const JOIN_TIMEOUT_MS = 30_000;

export function useBridge(): BridgeSession {
  const [ready, setReady] = useState(false);
  const [socketOpen, setSocketOpen] = useState(false);
  const [status, setStatus] = useState<BridgeStatusBody | null>(null);
  const [connection, setConnection] = useState<ConnectionState | null>(null);
  const [playerId, setPlayerId] = useState<number | null>(null);
  const [slotId, setSlotId] = useState<number | null>(null);
  const [displayName, setDisplayName] = useState<string | null>(null);
  const [localAddress, setLocalAddress] = useState<string | null>(null);
  const [decades, setDecades] = useState(false);
  const [uid] = useState(() => (typeof window === "undefined" ? "" : getOrCreateDeviceUid()));
  const [joined, setJoined] = useState(false);
  const [phase, setPhase] = useState<GamePhase>("connect");
  const [avatars, setAvatars] = useState<AvatarStatus[]>([]);
  const [selectedAvatarId, setSelectedAvatarId] = useState<string | null>(null);
  const [avatarConfirmed, setAvatarConfirmed] = useState(false);
  const [readyEnabled, setReadyEnabled] = useState(false);
  const selectedAvatarRef = useRef<string | null>(null);
  selectedAvatarRef.current = selectedAvatarId;
  const [playerName, setPlayerName] = useState<string | null>(null);
  const [lastScreen, setLastScreen] = useState<WireMessage | null>(null);
  const [holdingText, setHoldingText] = useState("Look at the TV");
  const [holdingType, setHoldingType] = useState<number | null>(null);
  const [category, setCategory] = useState<WireMessage | null>(null);
  const [categoryOverride, setCategoryOverride] = useState<WireMessage | null>(null);
  const [trivia, setTrivia] = useState<WireMessage | null>(null);
  const [powerPlay, setPowerPlay] = useState<WireMessage | null>(null);
  const [linking, setLinking] = useState<WireMessage | null>(null);
  const [ordering, setOrdering] = useState<WireMessage | null>(null);
  const [sorting, setSorting] = useState<WireMessage | null>(null);
  const [eliminating, setEliminating] = useState<WireMessage | null>(null);
  const [missingLetter, setMissingLetter] = useState<WireMessage | null>(null);
  const [matching, setMatching] = useState<WireMessage | null>(null);
  const [endFact, setEndFact] = useState<WireMessage | null>(null);
  const [categoryChoiceEnabled, setCategoryChoiceEnabled] = useState(false);
  const [categoryPick, setCategoryPick] = useState<number | null>(null);
  const categoryPickRef = useRef<number | null>(null);
  const phaseRef = useRef<GamePhase>("connect");
  phaseRef.current = phase;
  const [consoles, setConsoles] = useState<ConsoleInfo[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [error, setError] = useState<BridgeSession["error"]>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [colour, setColour] = useState<WireMessage | null>(null);
  const [profileSubmitted, setProfileSubmitted] = useState(false);
  const [rejoining, setRejoining] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const joinPayloadRef = useRef<{ code: string; consoleHost: string; consolePort?: number } | null>(null);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const joinTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const intentionalClose = useRef(false);
  const activeTriviaId = useRef<string | null>(null);
  const overrideSentRef = useRef(false);
  const sendRawRef = useRef<(payload: Record<string, unknown>) => void>(() => {});

  /** Sends a line to the bridge log file; silently dropped while the socket is down. */
  const log = useCallback((message: string, level: "info" | "error" = "info") => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify({ type: "bridge.clientLog", level, message }));
    } catch {
      /* ignore */
    }
  }, []);

  const pushError = useCallback(
    (code: string, detail: string) => {
      setError({ code, detail, hint: errorHint(code) });
      log(`error ${code}: ${detail}`, "error");
    },
    [log],
  );

  // Page crashes and script errors on the phone end up in the PC log too.
  useEffect(() => {
    const onError = (event: ErrorEvent) => log(`script error: ${event.message} at ${event.filename}:${event.lineno}`, "error");
    const onRejection = (event: PromiseRejectionEvent) =>
      log(`unhandled rejection: ${event.reason instanceof Error ? event.reason.message : String(event.reason)}`, "error");
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, [log]);

  const clearJoinTimer = useCallback(() => {
    if (joinTimer.current) clearTimeout(joinTimer.current);
    joinTimer.current = null;
  }, []);

  /** Stop trying to join: no automatic re-join on reconnect, button enabled again. */
  const abandonJoin = useCallback(() => {
    clearJoinTimer();
    joinPayloadRef.current = null;
    setJoined(false);
    setConnection(null);
    setPhase("connect");
  }, [clearJoinTimer]);

  const categoryRef = useRef<WireMessage | null>(null);
  categoryRef.current = category;
  // Read by the join timer, which runs outside React's render cycle.
  const joinedRef = useRef(false);
  useEffect(() => {
    joinedRef.current = joined;
  }, [joined]);

  const applyScreen = useCallback((message: WireMessage, fromSnapshot = false) => {
    setLastScreen(message);
    switch (message.TypeString) {
      case TypeString.ClientHoldingScreen:
        setHoldingText(String(message.HoldingScreenText ?? "Look at the TV"));
        setHoldingType(typeof message.HoldingScreenType === "number" ? message.HoldingScreenType : null);
        setReadyEnabled(false);
        setPhase("holding");
        break;
      case TypeString.RejoiningProfile:
        setRejoining(true);
        setPlayerName(typeof message.Name === "string" ? message.Name : null);
        setSelectedAvatarId(typeof message.AvatarID === "string" ? message.AvatarID : null);
        setAvatarConfirmed(typeof message.AvatarID === "string");
        setProfileSubmitted(true);
        setPhase("holding");
        break;
      case TypeString.ClientQuizCommand: {
        const action = Number(message.action);
        if (action === QUIZ_ACTION.CONTINUE) {
          // Android EndOfGameFactFragment ignores "continue": the winner keeps reading the fact.
          // Here the fact stays on the continue screen too (ContinueScreen shows it).
          setPhase("continue");
        } else if (action === QUIZ_ACTION.READY) {
          // Android shows its start button only after this command. A player still on the
          // name/avatar screen stays there; the button is ready once they join.
          setReadyEnabled(true);
          setEndFact(null);
          setPhase((prev) => (prev === "setup" ? "setup" : "lobby"));
        } else if (action === QUIZ_ACTION.RESET_TO_NAME) {
          setReadyEnabled(false);
          setProfileSubmitted(false);
          setEndFact(null);
          setPhase("setup");
        } else if (action === QUIZ_ACTION.EXIT) {
          // The console ended the game and went back to its menu. The phone keeps its seat:
          // the next game on the console continues with action 31 (name and avatar again).
          setNotice(null);
          setPhase("gameOver");
        } else if (action === QUIZ_ACTION.PAUSED) {
          setNotice("Gra zatrzymana (pauza na konsoli).");
          setPhase("holding");
        } else if (action === QUIZ_ACTION.UNPAUSED) {
          setNotice(null);
          setPhase("holding");
        }
        break;
      }
      case TypeString.ServerCategorySelectChoices:
        // A new round of doors; a repeat inside the same round keeps the door already picked
        // (Android CategorySelectionFragment keeps selectedDoorIndex across updates).
        if (phaseRef.current !== "category") {
          categoryPickRef.current = null;
          setCategoryPick(null);
          setCategoryChoiceEnabled(false);
        }
        setCategory(message);
        setCategoryOverride(null);
        phaseRef.current = "category";
        setPhase("category");
        break;
      case TypeString.ServerRequestCategorySelectChoice:
        // The door time is over. Android answers right away with the door picked during the
        // countdown (or -1). Here a phone that picked nothing yet may still tap a door: that
        // late pick is what worked in every game so far, so it stays possible.
        setCategoryChoiceEnabled(true);
        if (!fromSnapshot && categoryPickRef.current != null) {
          sendRawRef.current({
            type: "bridge.command",
            message: { TypeString: TypeString.ClientCategorySelectChoice, ChosenCategoryIndex: categoryPickRef.current },
          });
        }
        break;
      case TypeString.ServerBeginCategorySelectOverride:
        overrideSentRef.current = false;
        setCategoryOverride(message);
        setPhase("categoryOverride");
        break;
      case TypeString.ServerStopCategorySelectOverride:
        // Android PowerPickFragment: Stop response only after console stop, with OverrideSent flag.
        sendRawRef.current({
          type: "bridge.command",
          message: {
            TypeString: TypeString.ClientStopCategorySelectOverrideResponse,
            OverrideSent: overrideSentRef.current,
          },
        });
        setCategoryOverride(null);
        if (!overrideSentRef.current) setPhase("holding");
        break;
      case TypeString.ServerCategorySelectOverrideSuccess:
        setCategoryOverride(null);
        setPhase("holding");
        break;
      case TypeString.ServerBeginTrivia: {
        const questionId = String(message.QuestionID ?? "");
        activeTriviaId.current = questionId;
        setTrivia(message);
        setPhase("trivia");
        break;
      }
      case TypeString.ServerBeginPowerPlay:
        setPowerPlay(message);
        setPhase("powerPlay");
        break;
      case TypeString.ServerRequestPowerPlayChoice:
        if (!fromSnapshot) setNotice("Power-play choice requested");
        break;
      case TypeString.ServerBeginLinking:
        setLinking(message);
        setPhase("linking");
        break;
      case TypeString.ServerBeginOrdering:
        setOrdering(message);
        setPhase("ordering");
        break;
      case TypeString.ServerBeginSorting:
        setSorting(message);
        setPhase("sorting");
        break;
      case TypeString.ServerBeginEliminating:
        setEliminating(message);
        setPhase("eliminating");
        break;
      case TypeString.ServerBeginMissingLetter:
        setMissingLetter(message);
        setPhase("missingLetter");
        break;
      case TypeString.ServerBeginMatching:
        setMatching(message);
        setPhase("matching");
        break;
      case TypeString.ClientEndOfGameFact:
        setEndFact(message);
        setPhase("endFact");
        break;
      case TypeString.ServerColour:
        setColour(message);
        break;
      case TypeString.ServerAvatarStatus: {
        const id = String(message.AvatarID ?? "");
        if (!id) break;
        setAvatars((prev) => {
          const next = new Map(prev.map((a) => [a.AvatarID, a]));
          next.set(id, { AvatarID: id, Available: Boolean(message.Available) });
          return [...next.values()];
        });
        break;
      }
      case TypeString.ServerAvatarRequestResponse:
        if (message.AvatarID === selectedAvatarRef.current) {
          if (message.Available === true) {
            setAvatarConfirmed(true);
          } else {
            // Someone else holds this card: never send a profile with it.
            setAvatarConfirmed(false);
            setSelectedAvatarId(null);
            setNotice(`Avatar ${String(message.AvatarID)} is taken. Pick another one.`);
          }
        } else if (message.Available === false) {
          setNotice(`Avatar ${String(message.AvatarID)} was not available`);
        }
        break;
      default:
        break;
    }
  }, []);

  const applySnapshot = useCallback(
    (frame: BridgeSnapshotFrame) => {
      setConnection(frame.connection);
      setPlayerId(frame.playerId);
      setSlotId(frame.slotId);
      setDisplayName(frame.displayName);
      setLocalAddress(frame.localAddress);
      setDecades(frame.decades);
      setSelectedAvatarId(frame.selectedAvatarId);
      setAvatarConfirmed(Boolean(frame.avatarConfirmed));
      setReadyEnabled(
        frame.lastScreen?.TypeString === TypeString.ClientQuizCommand && Number(frame.lastScreen.action) === QUIZ_ACTION.READY,
      );
      setPlayerName(frame.playerName);
      setAvatars(asAvatars(frame.avatars ?? []));
      setLastScreen(frame.lastScreen);
      setJoined(true);
      if (frame.playerName && frame.selectedAvatarId) setProfileSubmitted(true);
      if (frame.lastScreen) {
        applyScreen(frame.lastScreen, true);
        setPhase(
          phaseFromScreen(
            frame.lastScreen,
            frame.selectedAvatarId && frame.playerName ? "holding" : "setup",
          ),
        );
      } else if (frame.connection === "assigned") {
        setPhase(frame.selectedAvatarId && frame.playerName ? "lobby" : "setup");
      }
    },
    [applyScreen],
  );

  const handleFrame = useCallback(
    (raw: unknown) => {
      if (!raw || typeof raw !== "object") return;
      const frame = raw as Record<string, unknown>;
      switch (frame.type) {
        case "bridge.status":
          setStatus(frame as unknown as BridgeStatusBody);
          setReady(true);
          break;
        case "bridge.state": {
          const state = frame as unknown as BridgeStateFrame;
          if (state.connection === "assigned") setNotice((prev) => (prev === ADDING_SLOT_NOTICE ? null : prev));
          setConnection(state.connection);
          setPlayerId(state.playerId);
          setSlotId(state.slotId);
          setDisplayName(state.displayName);
          setLocalAddress(state.localAddress);
          setDecades(state.decades);
          if (state.connection === "assigned") {
            clearJoinTimer();
            // Next visit (or a page reload after a crash) rejoins this console by itself.
            const pending = joinPayloadRef.current;
            if (pending) {
              rememberJoinCode(pending.code);
              rememberConsole({ host: pending.consoleHost, port: pending.consolePort ?? 9066 });
              rememberActiveSession(pending.code);
            }
            setJoined(true);
            setPhase((prev) => (prev === "connect" ? "setup" : prev));
          }
          if (state.connection === "closed") {
            forgetActiveSession();
            clearJoinTimer();
            setJoined(false);
            setPhase("connect");
          }
          break;
        }
        case "bridge.snapshot":
          // A snapshot means the bridge reattached this phone to its running session (page
          // reload, camera, locked screen). The join succeeded: the 30 s join timer must stop,
          // or it later disconnects a live player in the middle of the game.
          clearJoinTimer();
          joinedRef.current = true;
          applySnapshot(frame as unknown as BridgeSnapshotFrame);
          break;
        case "bridge.event":
          if (frame.message && typeof frame.message === "object") {
            applyScreen(frame.message as WireMessage);
          }
          break;
        case "bridge.consoles":
          setDiscovering(false);
          setConsoles(Array.isArray(frame.consoles) ? (frame.consoles as ConsoleInfo[]) : []);
          break;
        case "bridge.error": {
          const err = frame as unknown as BridgeErrorFrame;
          pushError(err.code, err.detail);
          setNotice((prev) => (prev === ADDING_SLOT_NOTICE ? null : prev));
          // The bridge makes a new code on every start; a remembered one is then useless.
          if (err.code === "bad_join_code") forgetJoinCode();
          if (JOIN_REFUSED_CODES.has(err.code)) {
            // Without this the phone re-sent the same join on every WebSocket reconnect and
            // stayed on "Connecting…" forever while the real error was overwritten.
            abandonJoin();
          }
          break;
        }
        case "bridge.progress":
          if (frame.code === "adding_slot") setNotice(ADDING_SLOT_NOTICE);
          break;
        case "bridge.notice":
          // The bridge repairs lost fragments by itself; nothing for the player to do.
          if (frame.code === "nack_resent") break;
          setNotice(String(frame.detail ?? frame.code ?? "notice"));
          break;
        case "bridge.kicked":
          // Sent out from the PC page ("Wyrzuć" or "Nowa gra"). Back to the waiting room, and no
          // automatic rejoin: the player taps "Wejdź do gry" when they want to play again.
          forgetActiveSession();
          abandonJoin();
          setEndFact(null);
          setNotice(
            frame.reason === "room_reset"
              ? "Nowa gra: komputer wyczyścił pokój. Wybierz konsolę i wejdź jeszcze raz."
              : "Komputer wyrzucił ten telefon z pokoju. Możesz wejść jeszcze raz.",
          );
          break;
        case "bridge.rejected":
          pushError("not_joined", String(frame.reason ?? "not_joined"));
          break;
        default:
          break;
      }
    },
    [applySnapshot, applyScreen, pushError, abandonJoin, clearJoinTimer],
  );

  const connectSocket = useCallback(() => {
    if (wsRef.current && (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING)) {
      return;
    }
    intentionalClose.current = false;
    const ws = new WebSocket(sessionUrl());
    wsRef.current = ws;
    ws.addEventListener("open", () => {
      setSocketOpen(true);
      const pending = joinPayloadRef.current;
      if (pending) {
        ws.send(
          JSON.stringify({
            type: "bridge.join",
            code: pending.code,
            uid,
            consoleHost: pending.consoleHost,
            consolePort: pending.consolePort,
          }),
        );
      }
    });
    ws.addEventListener("message", (event) => {
      try {
        handleFrame(JSON.parse(String(event.data)));
      } catch {
        pushError("bad_json", "Could not parse bridge frame");
      }
    });
    ws.addEventListener("close", () => {
      setSocketOpen(false);
      wsRef.current = null;
      if (!intentionalClose.current && joinPayloadRef.current) {
        reconnectTimer.current = setTimeout(() => connectSocket(), 800);
      }
    });
    ws.addEventListener("error", () => {
      // A dropped socket reconnects by itself; never hide a real join/console error behind it.
      setError((prev) =>
        prev ?? { code: "socket_error", detail: "Connection to the PC bridge dropped", hint: errorHint("socket_error") },
      );
    });
  }, [handleFrame, pushError, uid]);

  useEffect(() => {
    connectSocket();
    const onVisible = () => {
      if (document.visibilityState === "visible") connectSocket();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      intentionalClose.current = true;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      clearJoinTimer();
      wsRef.current?.close();
    };
  }, [connectSocket, clearJoinTimer]);

  const send = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      pushError("not_connected", "WebSocket is not open");
      return;
    }
    ws.send(JSON.stringify(payload));
  }, [pushError]);
  sendRawRef.current = send;

  return {
    ready,
    socketOpen,
    status,
    connection,
    playerId,
    slotId,
    displayName,
    localAddress,
    decades,
    uid,
    joined,
    phase,
    avatars,
    selectedAvatarId,
    avatarConfirmed,
    readyEnabled,
    playerName,
    lastScreen,
    holdingText,
    holdingType,
    category,
    categoryOverride,
    trivia,
    powerPlay,
    linking,
    ordering,
    sorting,
    eliminating,
    missingLetter,
    matching,
    endFact,
    categoryChoiceEnabled,
    categoryPick,
    pickCategory: (index: number) => {
      if (categoryPickRef.current != null) return;
      categoryPickRef.current = index;
      setCategoryPick(index);
      send({ type: "bridge.command", message: { TypeString: TypeString.ClientCategorySelectChoice, ChosenCategoryIndex: index } });
    },
    consoles,
    discovering,
    error,
    notice,
    colour,
    profileSubmitted,
    rejoining,
    clearError: () => setError(null),
    discover: () => {
      setDiscovering(true);
      setConsoles([]);
      send({ type: "bridge.discover" });
    },
    join: (input) => {
      setError(null);
      joinPayloadRef.current = input;
      setPhase("connect");
      clearJoinTimer();
      joinTimer.current = setTimeout(() => {
        joinTimer.current = null;
        // Still not assigned: give up so the button works again and say why.
        if (joinPayloadRef.current !== input) return;
        // Never end a session that is already playing.
        if (joinedRef.current) return;
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "bridge.disconnect" }));
        abandonJoin();
        pushError(
          "join_timeout",
          `No answer from the console at ${input.consoleHost}:${input.consolePort ?? 9066} within ${JOIN_TIMEOUT_MS / 1000} s`,
        );
      }, JOIN_TIMEOUT_MS);
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        send({
          type: "bridge.join",
          code: input.code,
          uid,
          consoleHost: input.consoleHost,
          consolePort: input.consolePort,
        });
      } else {
        connectSocket();
      }
    },
    disconnect: () => {
      forgetActiveSession();
      clearJoinTimer();
      joinPayloadRef.current = null;
      send({ type: "bridge.disconnect" });
      setJoined(false);
      setConnection(null);
      setPhase("connect");
      setProfileSubmitted(false);
    },
    command: (message) => {
      if (message.TypeString === TypeString.ClientTriviaAnswer) {
        const currentId = activeTriviaId.current;
        const answerFor = typeof message._questionId === "string" ? message._questionId : currentId;
        if (answerFor && currentId && answerFor !== currentId) {
          setNotice("Ignored stale trivia answer after the next question started");
          return;
        }
        const { _questionId: _drop, ...wire } = message;
        send({ type: "bridge.command", message: wire });
        return;
      }
      if (message.TypeString === TypeString.ClientRequestAvatar && message.Request === true) {
        setSelectedAvatarId(typeof message.AvatarID === "string" ? message.AvatarID : null);
        setAvatarConfirmed(false);
      }
      if (message.TypeString === TypeString.ClientCategorySelectOverride) {
        overrideSentRef.current = true;
      }
      send({ type: "bridge.command", message });
    },
    sendPortrait: (name, imageBase64) => {
      setPlayerName(name);
      send({ type: "bridge.portrait", playerName: name, imageBase64 });
      setProfileSubmitted(true);
      setPhase("lobby");
    },
    requestImage: (guid) => send({ type: "bridge.requestImage", guid }),
    setLocalPlayerName: (name) => setPlayerName(name),
    markProfileSubmitted: () => {
      setProfileSubmitted(true);
      setPhase("lobby");
    },
    log,
  };
}
