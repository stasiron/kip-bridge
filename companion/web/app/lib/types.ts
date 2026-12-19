/** Mirror of bridge `/api/status` and WebSocket envelopes the controller consumes. */

export interface BridgeStatusBody {
  service: string;
  gameplay: boolean;
  controllerUi?: boolean;
  protocol?: boolean;
  reason: string;
  httpPort: number;
  sessionPath: string;
  playlink: { bound: boolean; serverPort: number; clientListenPort: number };
  sessions?: { active: number; endpoints: number; free: number };
  reference: { repository: string; commit: string };
}

export type ConnectionState = "probing" | "handshaking" | "assigned" | "closed";

export interface ColorTint {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface WireMessage {
  TypeString: string;
  [key: string]: unknown;
}

export interface ConsoleInfo {
  host: string;
  hostId: string;
  hostName: string;
  hostType: string;
  awake: boolean;
  gamePort: number;
  hostRequestPort?: number;
}

export interface AvatarStatus {
  AvatarID: string;
  Available: boolean;
}

export interface TriviaAnswer {
  DisplayIndex: number;
  DisplayText: string;
  IsCorrect: boolean;
}

export interface PowerPlayPlayer {
  SlotIndex: number;
  Name: string;
  ImageGUID: string;
  Colour: ColorTint;
  Self: boolean;
  Away: boolean;
}

export interface ActivePowerPlay {
  PowerType: number;
  Count: number;
  Culprits: number[];
}

export interface CategoryChoice {
  DisplayText: string;
  Colour?: ColorTint;
  DoorIndex: number;
  ChoiceType: number;
}

export interface PowerPlayOption {
  DisplayIndex: number;
  PowerType: number;
  PowerTypes: number[];
  PowerTarget: number;
  PowerPlayTargets: number[];
  New: boolean;
  TargetCount: number;
}

export interface LinkingAnswer {
  DisplayText: string;
  AnswerID: string;
  MatchIndex: number;
  Direction: number;
}

export interface SortingAnswer {
  DisplayText: string;
  AnswerID: string;
  AnswerDirection: number;
}

export interface BridgeStateFrame {
  type: "bridge.state";
  connection: ConnectionState;
  playerId: number | null;
  slotId: number | null;
  displayName: string | null;
  decades: boolean;
  localAddress: string;
}

export interface BridgeSnapshotFrame {
  type: "bridge.snapshot";
  connection: ConnectionState;
  playerId: number | null;
  slotId: number | null;
  displayName: string | null;
  localAddress: string;
  decades: boolean;
  gameId: string | null;
  selectedAvatarId: string | null;
  avatarConfirmed?: boolean;
  playerName: string | null;
  avatars: WireMessage[];
  images: { guid: string; bytes: number }[];
  lastScreen: WireMessage | null;
}

export interface BridgeErrorFrame {
  type: "bridge.error";
  code: string;
  detail: string;
}

export const TypeString = {
  ClientQuizCommand: "ClientQuizCommandMessage",
  ClientHoldingScreen: "ClientHoldingScreenCommandMessage",
  ServerAvatarStatus: "KnowledgeIsPower.ServerAvatarStatusMessage",
  ServerAvatarRequestResponse: "KnowledgeIsPower.ServerAvatarRequestResponseMessage",
  ClientRequestAvatar: "KnowledgeIsPower.ClientRequestAvatarMessage",
  ClientPlayerProfile: "ClientPlayerProfileMessage",
  StartGame: "StartGameButtonPressedResponseMessage",
  Continue: "ContinuePressedResponseMessage",
  ServerCategorySelectChoices: "KnowledgeIsPower.ServerCategorySelectChoices",
  ServerRequestCategorySelectChoice: "KnowledgeIsPower.ServerRequestCategorySelectChoice",
  ClientCategorySelectChoice: "KnowledgeIsPower.ClientCategorySelectChoice",
  ServerBeginCategorySelectOverride: "KnowledgeIsPower.ServerBeginCategorySelectOverride",
  ClientCategorySelectOverride: "KnowledgeIsPower.ClientCategorySelectOverride",
  ServerStopCategorySelectOverride: "KnowledgeIsPower.ServerStopCategorySelectOverride",
  ClientStopCategorySelectOverrideResponse: "KnowledgeIsPower.ClientStopCategorySelectOverrideResponse",
  ServerCategorySelectOverrideSuccess: "KnowledgeIsPower.ServerCategorySelectOverrideSuccess",
  ServerBeginTrivia: "KnowledgeIsPower.ServerBeginTriviaAnsweringPhase",
  ServerBeginPowerPlay: "KnowledgeIsPower.ServerBeginPowerPlayPhase",
  ServerRequestPowerPlayChoice: "KnowledgeIsPower.ServerRequestPowerPlayChoice",
  ClientTriviaAnswer: "KnowledgeIsPower.ClientTriviaAnswer",
  ClientPowerPlayChoice: "KnowledgeIsPower.ClientPowerPlayChoice",
  ServerBeginLinking: "KnowledgeIsPower.ServerBeginLinkingAnsweringPhase",
  ClientLinkingAnswer: "KnowledgeIsPower.ClientLinkingAnswer",
  ServerBeginOrdering: "KnowledgeIsPower.ServerBeginOrderingAnsweringPhase",
  ClientOrderingAnswer: "KnowledgeIsPower.ClientToServerOrderingAnswer",
  ServerBeginSorting: "KnowledgeIsPower.ServerBeginSortingAnsweringPhase",
  ClientSortingAnswer: "KnowledgeIsPower.ClientSortingAnswer",
  ServerBeginEliminating: "KnowledgeIsPower.ServerBeginEliminatingAnsweringPhase",
  ClientEliminatingAnswer: "KnowledgeIsPower.ClientToServerEliminatingAnswer",
  ServerBeginMissingLetter: "KnowledgeIsPower.ServerBeginMissingLetterAnsweringPhase",
  ClientMissingLetterAnswer: "KnowledgeIsPower.PrototypeClientToServerMissingLetterAnswer",
  ServerBeginMatching: "KnowledgeIsPower.ServerBeginMatchingAnsweringPhase",
  ClientMatchingAnswer: "KnowledgeIsPower.ClientToServerMatchingAnswer",
  ClientOngoingChallenge: "KnowledgeIsPower.ClientToServerOngoingChallengeMessage",
  ClientEndOfGameFact: "ClientEndOfGameFactCommandMessage",
  RejoiningProfile: "RejoiningClientOwnProfileMessage",
  ServerColour: "KnowledgeIsPower.ServerColourMessage",
  PlayerJoined: "PlayerJoinedMessage",
  PlayerLeft: "PlayerLeftMessage",
} as const;

export const QUIZ_ACTION = {
  CONTINUE: 4,
  READY: 14,
  EXIT: 15,
  PAUSED: 29,
  UNPAUSED: 30,
  RESET_TO_NAME: 31,
} as const;

export const POWER_TYPE_LABELS: Record<number, string> = {
  1: "Zakład",
  4: "Zamrożenie",
  5: "Bomby",
  6: "Dziobaki",
  7: "Glut",
  8: "Disco premia",
  10: "Kupa kłopotów (lód + glut)",
  11: "Kupa kłopotów (lód + bomby)",
  12: "Kupa kłopotów (dziobaki + glut)",
  20: "Blokada",
  22: "Zamki",
  24: "Robal",
  25: "Podwójne punkty",
  26: "Pół na pół",
  28: "Skaczące litery",
  29: "Disco Inferno",
};

/**
 * What a power does, in one line for the power-pick screen. From Android GameMessages.kt
 * PowerType and TriviaAnsweringFragment (which ones draw over the answers).
 */
export const POWER_TYPE_HINTS: Record<number, string> = {
  1: "Obstawiasz, że ta osoba odpowie dobrze. Jeśli tak, dostajesz punkty.",
  4: "Odpowiedzi tej osoby zamarzają: musi stukać, żeby rozbić lód.",
  5: "Na odpowiedziach tej osoby latają bomby: dotknięcie bomby blokuje ją na chwilę.",
  6: "Dziobaki zjadają litery w odpowiedziach tej osoby.",
  7: "Glut zakrywa odpowiedzi tej osoby: musi go zetrzeć palcem.",
  8: "Dodatkowe punkty w tej rundzie. Działa na wszystkich, nic nie zasłania.",
  10: "Lód i glut naraz.",
  11: "Lód i bomby naraz.",
  12: "Dziobaki i glut naraz.",
  25: "Twoje punkty liczą się podwójnie, jeśli odpowiesz dobrze.",
  26: "Znikają dwie złe odpowiedzi.",
  29: "Kolorowe migające światła nad odpowiedziami tej osoby.",
};

/** PowerType -1 marks an empty power slot: the console sends it where the player has no power. */
export const EMPTY_POWER_TYPE = -1;

export type ScreenKind =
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
  | "unsupported";

export function errorHint(code: string): string {
  const hints: Record<string, string> = {
    bad_join_code: "Join code does not match the running bridge.",
    bad_uid: "Device id must be 32 hex characters.",
    bad_console_address: "Console address must be a private IPv4 address.",
    not_private_network: "This page can only talk to a LAN bridge.",
    no_lan_address: "Bridge has no usable LAN address.",
    endpoint_exhausted: "The bridge supports at most 6 players, and all 6 seats are taken.",
    slots_unavailable: "More phones need the bridge installed with KIP-Bridge-Setup.exe.",
    slot_add_failed:
      "Komputer nie dodał miejsca dla kolejnego telefonu. Jeśli laptop jest na baterii, podłącz ładowarkę (tryb oszczędzania energii to blokuje) i stuknij konsolę ponownie.",
    udp_bind_failed: "UDP 9060 is already taken on that address.",
    connect_timeout:
      "Konsola nie odpowiedziała. Jeśli ten telefon przed chwilą grał, konsola mogła jeszcze nie zauważyć, że wyszedł: odczekaj minutę i stuknij konsolę ponownie.",
    avatar_not_confirmed: "Wait until the console confirms your avatar, or pick another one.",
    bad_command: "Ten wybór nie został wysłany, bo wywaliłby grę. Zgłoś to razem z plikiem bledy z folderu Logi.",
    join_timeout: "Joining took too long. Check the [playlink] lines in the PC bridge window.",
    socket_error: "Lost the connection to the PC bridge; reconnecting.",
    not_connected: "Wait until the console acknowledges the session.",
    ack_timeout: "Console did not acknowledge a command. Session stays up; command was not resent.",
    nack: "Console sent a NACK. Session stays up; command was not resent.",
    avatar_required: "Select an avatar before sending a portrait.",
    not_jpeg: "Portrait must be a JPEG.",
    image_too_large: "Portrait is too large (max 400 KB).",
    session_conflict: "This device id is already on a different console.",
    already_joined: "This socket already joined.",
    discover_failed: "Discovery failed.",
    encode_error: "Command fields did not match the protocol schema.",
    unknown_type: "Unknown message type.",
    server_message: "Cannot send a console-originated message type.",
  };
  return hints[code] ?? code;
}
