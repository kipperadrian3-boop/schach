export type TimeControlId = "bullet_3_2" | "blitz_5_0" | "rapid_10_0" | "unlimited";

export interface TimeControlConfig {
  id: TimeControlId;
  label: string;
  shortLabel: string;
  description: string;
  initialMs: number;
  incrementMs: number;
}

export const TIME_CONTROLS: Record<TimeControlId, TimeControlConfig> = {
  bullet_3_2: {
    id: "bullet_3_2",
    label: "3 + 2 Blitz",
    shortLabel: "3+2",
    description: "3 Min + 2 Sek pro Zug",
    initialMs: 3 * 60 * 1000,
    incrementMs: 2 * 1000,
  },
  blitz_5_0: {
    id: "blitz_5_0",
    label: "5 Min Blitz",
    shortLabel: "5 Min",
    description: "5 Minuten ohne Inkrement",
    initialMs: 5 * 60 * 1000,
    incrementMs: 0,
  },
  rapid_10_0: {
    id: "rapid_10_0",
    label: "10 Min Rapid",
    shortLabel: "10 Min",
    description: "10 Minuten pro Spieler",
    initialMs: 10 * 60 * 1000,
    incrementMs: 0,
  },
  unlimited: {
    id: "unlimited",
    label: "Ohne Zeitlimit",
    shortLabel: "∞",
    description: "Entspannt ohne Schachuhr",
    initialMs: 0,
    incrementMs: 0,
  },
};

export interface QueueEntry {
  playerId: string;
  playerName: string;
  timeControl: TimeControlId;
  joinedAt: number;
  lastSeenAt: number;
}

export type PlayerColor = "w" | "b";

export type GameStatus =
  | "active"
  | "checkmate"
  | "stalemate"
  | "draw"
  | "resigned"
  | "timeout";

export interface MoveRecord {
  san: string;
  from: string;
  to: string;
  color: PlayerColor;
  fen: string;
  captured?: string;
  promotion?: string;
  timestamp: number;
}

export interface PlayerSlot {
  playerId: string;
  name: string;
  remainingMs: number;
}

export interface GameState {
  id: string;
  fen: string;
  timeControl: TimeControlId;
  white: PlayerSlot;
  black: PlayerSlot;
  turn: PlayerColor;
  status: GameStatus;
  winner: PlayerColor | "draw" | null;
  statusReason: string;
  moves: MoveRecord[];
  lastMove: { from: string; to: string } | null;
  drawOfferBy: PlayerColor | null;
  rematchOfferBy: PlayerColor | null;
  rematchGameId: string | null;
  createdAt: number;
  lastMoveAt: number;
  version: number;
}

export interface PublicPlayerView {
  name: string;
  remainingMs: number;
  isYou: boolean;
}

export interface PublicGameState {
  id: string;
  fen: string;
  timeControl: TimeControlId;
  yourColor: PlayerColor | null;
  white: PublicPlayerView;
  black: PublicPlayerView;
  turn: PlayerColor;
  status: GameStatus;
  winner: PlayerColor | "draw" | null;
  statusReason: string;
  moves: MoveRecord[];
  lastMove: { from: string; to: string } | null;
  drawOfferBy: PlayerColor | null;
  rematchOfferBy: PlayerColor | null;
  rematchGameId: string | null;
  createdAt: number;
  lastMoveAt: number;
  serverNow: number;
  clockRunning: boolean;
  version: number;
}
