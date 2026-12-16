import { randomBytes } from "crypto";
import { Chess } from "chess.js";
import { storeDelete, storeGet, storeSet, withLock } from "./store";
import {
  GameState,
  MoveRecord,
  PlayerColor,
  PublicGameState,
  QueueEntry,
  TIME_CONTROLS,
  TimeControlId,
} from "./types";

const QUEUE_KEY = "schach:queue";
const QUEUE_STALE_MS = 12_000;
const GAME_TTL_SECONDS = 60 * 60 * 4; // 4 hours
const MATCH_TTL_SECONDS = 180; // 3 minutes

function queueKeyForMatch(playerId: string): string {
  return `schach:player_match:${playerId}`;
}

function gameKey(gameId: string): string {
  return `schach:game:${gameId}`;
}

export function sanitizePlayerName(name: unknown): string {
  if (typeof name !== "string") return "Spieler";
  const cleaned = name.replace(/\s+/g, " ").trim().slice(0, 24);
  return cleaned.length > 0 ? cleaned : "Spieler";
}

export function isValidTimeControl(value: unknown): value is TimeControlId {
  return typeof value === "string" && value in TIME_CONTROLS;
}

function generateGameId(): string {
  return randomBytes(5).toString("hex");
}

function createNewGame(
  whitePlayer: { playerId: string; name: string },
  blackPlayer: { playerId: string; name: string },
  timeControl: TimeControlId,
  now: number
): GameState {
  const cfg = TIME_CONTROLS[timeControl];
  const chess = new Chess();

  return {
    id: generateGameId(),
    fen: chess.fen(),
    timeControl,
    white: {
      playerId: whitePlayer.playerId,
      name: whitePlayer.name,
      remainingMs: cfg.initialMs,
    },
    black: {
      playerId: blackPlayer.playerId,
      name: blackPlayer.name,
      remainingMs: cfg.initialMs,
    },
    turn: "w",
    status: "active",
    winner: null,
    statusReason: "",
    moves: [],
    lastMove: null,
    drawOfferBy: null,
    rematchOfferBy: null,
    rematchGameId: null,
    createdAt: now,
    lastMoveAt: now,
    version: 1,
  };
}

function applyClockTimeoutIfNeeded(game: GameState, now: number): boolean {
  if (
    game.status !== "active" ||
    game.timeControl === "unlimited" ||
    game.moves.length < 1
  ) {
    return false;
  }

  const elapsed = Math.max(0, now - game.lastMoveAt);
  const activeSlot = game.turn === "w" ? game.white : game.black;
  const remaining = activeSlot.remainingMs - elapsed;

  if (remaining <= 0) {
    activeSlot.remainingMs = 0;
    game.status = "timeout";
    game.winner = game.turn === "w" ? "b" : "w";
    game.statusReason = "Zeit abgelaufen";
    game.drawOfferBy = null;
    game.version += 1;
    return true;
  }

  return false;
}

export function toPublicGameState(
  game: GameState,
  viewerPlayerId: string | null,
  now: number
): PublicGameState {
  const yourColor: PlayerColor | null =
    viewerPlayerId === game.white.playerId
      ? "w"
      : viewerPlayerId === game.black.playerId
        ? "b"
        : null;

  const clockRunning =
    game.status === "active" &&
    game.timeControl !== "unlimited" &&
    game.moves.length >= 1;

  const elapsed = clockRunning ? Math.max(0, now - game.lastMoveAt) : 0;

  const whiteRemaining =
    clockRunning && game.turn === "w"
      ? Math.max(0, game.white.remainingMs - elapsed)
      : game.white.remainingMs;

  const blackRemaining =
    clockRunning && game.turn === "b"
      ? Math.max(0, game.black.remainingMs - elapsed)
      : game.black.remainingMs;

  return {
    id: game.id,
    fen: game.fen,
    timeControl: game.timeControl,
    yourColor,
    white: {
      name: game.white.name,
      remainingMs: whiteRemaining,
      isYou: yourColor === "w",
    },
    black: {
      name: game.black.name,
      remainingMs: blackRemaining,
      isYou: yourColor === "b",
    },
    turn: game.turn,
    status: game.status,
    winner: game.winner,
    statusReason: game.statusReason,
    moves: game.moves,
    lastMove: game.lastMove,
    drawOfferBy: game.drawOfferBy,
    rematchOfferBy: game.rematchOfferBy,
    rematchGameId: game.rematchGameId,
    createdAt: game.createdAt,
    lastMoveAt: game.lastMoveAt,
    serverNow: now,
    clockRunning,
    version: game.version,
  };
}

export type MatchmakingResult =
  | {
      status: "searching";
      queueCount: number;
    }
  | {
      status: "matched";
      game: PublicGameState;
    };

export async function joinMatchmaking(params: {
  playerId: string;
  playerName: string;
  timeControl: TimeControlId;
  initial?: boolean;
}): Promise<MatchmakingResult> {
  const playerId = params.playerId.trim();
  const playerName = sanitizePlayerName(params.playerName);
  const timeControl = params.timeControl;

  return withLock("matchmaking", async () => {
    const now = Date.now();

    if (params.initial) {
      await storeDelete(queueKeyForMatch(playerId));
    } else {
      const existingMatch = await storeGet<{ gameId: string }>(
        queueKeyForMatch(playerId)
      );
      if (existingMatch?.gameId) {
        const game = await storeGet<GameState>(gameKey(existingMatch.gameId));
        if (game && game.status === "active") {
          return {
            status: "matched",
            game: toPublicGameState(game, playerId, now),
          };
        }
        await storeDelete(queueKeyForMatch(playerId));
      }
    }

    const rawQueue = (await storeGet<QueueEntry[]>(QUEUE_KEY)) ?? [];
    const activeQueue = rawQueue.filter(
      (entry) => now - entry.lastSeenAt <= QUEUE_STALE_MS
    );

    const opponentIndex = activeQueue.findIndex(
      (entry) =>
        entry.playerId !== playerId && entry.timeControl === timeControl
    );

    if (opponentIndex !== -1) {
      const opponent = activeQueue[opponentIndex];
      const nextQueue = activeQueue.filter(
        (entry) =>
          entry.playerId !== opponent.playerId && entry.playerId !== playerId
      );
      await storeSet(QUEUE_KEY, nextQueue, 120);

      const whiteIsCurrent = Math.random() < 0.5;
      const whitePlayer = whiteIsCurrent
        ? { playerId, name: playerName }
        : { playerId: opponent.playerId, name: opponent.playerName };
      const blackPlayer = whiteIsCurrent
        ? { playerId: opponent.playerId, name: opponent.playerName }
        : { playerId, name: playerName };

      const game = createNewGame(whitePlayer, blackPlayer, timeControl, now);
      await storeSet(gameKey(game.id), game, GAME_TTL_SECONDS);
      await storeSet(
        queueKeyForMatch(opponent.playerId),
        { gameId: game.id },
        MATCH_TTL_SECONDS
      );
      await storeSet(
        queueKeyForMatch(playerId),
        { gameId: game.id },
        MATCH_TTL_SECONDS
      );

      return {
        status: "matched",
        game: toPublicGameState(game, playerId, now),
      };
    }

    const selfIndex = activeQueue.findIndex((e) => e.playerId === playerId);
    const updatedEntry: QueueEntry = {
      playerId,
      playerName,
      timeControl,
      joinedAt: selfIndex !== -1 ? activeQueue[selfIndex].joinedAt : now,
      lastSeenAt: now,
    };

    if (selfIndex !== -1) {
      activeQueue[selfIndex] = updatedEntry;
    } else {
      activeQueue.push(updatedEntry);
    }

    await storeSet(QUEUE_KEY, activeQueue, 120);

    return {
      status: "searching",
      queueCount: activeQueue.length,
    };
  });
}

export async function leaveMatchmaking(playerId: string): Promise<void> {
  const cleanId = playerId.trim();
  await withLock("matchmaking", async () => {
    const now = Date.now();
    const rawQueue = (await storeGet<QueueEntry[]>(QUEUE_KEY)) ?? [];
    const nextQueue = rawQueue.filter(
      (entry) =>
        entry.playerId !== cleanId && now - entry.lastSeenAt <= QUEUE_STALE_MS
    );
    await storeSet(QUEUE_KEY, nextQueue, 120);
    await storeDelete(queueKeyForMatch(cleanId));
  });
}

export async function getQueueOverview(): Promise<{
  searchingCount: number;
  byMode: Record<TimeControlId, number>;
}> {
  const now = Date.now();
  const rawQueue = (await storeGet<QueueEntry[]>(QUEUE_KEY)) ?? [];
  const active = rawQueue.filter(
    (entry) => now - entry.lastSeenAt <= QUEUE_STALE_MS
  );
  const byMode: Record<TimeControlId, number> = {
    bullet_3_2: 0,
    blitz_5_0: 0,
    rapid_10_0: 0,
    unlimited: 0,
  };
  for (const entry of active) {
    if (entry.timeControl in byMode) {
      byMode[entry.timeControl] += 1;
    }
  }
  return { searchingCount: active.length, byMode };
}

export async function getGameForViewer(
  gameId: string,
  viewerPlayerId: string | null,
  sinceVersion?: number
): Promise<
  | { notFound: true }
  | {
      notFound: false;
      unchanged: true;
      version: number;
      serverNow: number;
      whiteRemainingMs: number;
      blackRemainingMs: number;
    }
  | {
      notFound: false;
      unchanged: false;
      game: PublicGameState;
    }
> {
  const now = Date.now();
  const game = await storeGet<GameState>(gameKey(gameId));
  if (!game) {
    return { notFound: true };
  }

  // Check if active game timed out on clock
  if (
    game.status === "active" &&
    game.timeControl !== "unlimited" &&
    game.moves.length >= 1
  ) {
    const elapsed = Math.max(0, now - game.lastMoveAt);
    const activeSlot = game.turn === "w" ? game.white : game.black;
    if (activeSlot.remainingMs - elapsed <= 0) {
      const finalized = await withLock(`game:${gameId}`, async () => {
        const latest = await storeGet<GameState>(gameKey(gameId));
        if (!latest) return null;
        if (applyClockTimeoutIfNeeded(latest, Date.now())) {
          await storeSet(gameKey(gameId), latest, GAME_TTL_SECONDS);
        }
        return latest;
      });
      if (!finalized) return { notFound: true };
      return {
        notFound: false,
        unchanged: false,
        game: toPublicGameState(finalized, viewerPlayerId, Date.now()),
      };
    }
  }

  const pub = toPublicGameState(game, viewerPlayerId, now);

  if (sinceVersion !== undefined && game.version === sinceVersion) {
    return {
      notFound: false,
      unchanged: true,
      version: game.version,
      serverNow: now,
      whiteRemainingMs: pub.white.remainingMs,
      blackRemainingMs: pub.black.remainingMs,
    };
  }

  return {
    notFound: false,
    unchanged: false,
    game: pub,
  };
}

export class GameRuleError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

export async function submitMove(params: {
  gameId: string;
  playerId: string;
  from: string;
  to: string;
  promotion?: string;
}): Promise<PublicGameState> {
  const { gameId, playerId, from, to, promotion } = params;

  return withLock(`game:${gameId}`, async () => {
    const now = Date.now();
    const game = await storeGet<GameState>(gameKey(gameId));
    if (!game) {
      throw new GameRuleError("Partie wurde nicht gefunden.", 404);
    }

    const playerColor: PlayerColor | null =
      playerId === game.white.playerId
        ? "w"
        : playerId === game.black.playerId
          ? "b"
          : null;

    if (!playerColor) {
      throw new GameRuleError("Du bist kein Teilnehmer dieser Partie.", 403);
    }

    if (game.status !== "active") {
      throw new GameRuleError("Diese Partie ist bereits beendet.", 409);
    }

    if (applyClockTimeoutIfNeeded(game, now)) {
      await storeSet(gameKey(gameId), game, GAME_TTL_SECONDS);
      throw new GameRuleError("Die Zeit ist leider abgelaufen.", 409);
    }

    if (game.turn !== playerColor) {
      throw new GameRuleError("Du bist gerade nicht am Zug.", 409);
    }

    const chess = new Chess(game.fen);
    let moveResult;
    try {
      moveResult = chess.move({
        from,
        to,
        promotion: (promotion as "q" | "r" | "b" | "n" | undefined) ?? "q",
      });
    } catch {
      throw new GameRuleError("Ungültiger Schachzug.", 400);
    }

    if (!moveResult) {
      throw new GameRuleError("Ungültiger Schachzug.", 400);
    }

    const cfg = TIME_CONTROLS[game.timeControl];
    if (game.timeControl !== "unlimited" && game.moves.length >= 1) {
      const elapsed = Math.max(0, now - game.lastMoveAt);
      const slot = playerColor === "w" ? game.white : game.black;
      slot.remainingMs = Math.max(0, slot.remainingMs - elapsed) + cfg.incrementMs;
    }

    const record: MoveRecord = {
      san: moveResult.san,
      from: moveResult.from,
      to: moveResult.to,
      color: playerColor,
      fen: chess.fen(),
      captured: moveResult.captured,
      promotion: moveResult.promotion,
      timestamp: now,
    };

    game.fen = chess.fen();
    game.turn = chess.turn();
    game.moves.push(record);
    game.lastMove = { from: moveResult.from, to: moveResult.to };
    game.lastMoveAt = now;
    game.drawOfferBy = null;

    if (chess.isCheckmate()) {
      game.status = "checkmate";
      game.winner = playerColor;
      game.statusReason = "Schachmatt";
    } else if (chess.isStalemate()) {
      game.status = "stalemate";
      game.winner = "draw";
      game.statusReason = "Patt";
    } else if (chess.isThreefoldRepetition()) {
      game.status = "draw";
      game.winner = "draw";
      game.statusReason = "Dreifache Stellungswiederholung";
    } else if (chess.isInsufficientMaterial()) {
      game.status = "draw";
      game.winner = "draw";
      game.statusReason = "Ungenügendes Material";
    } else if (chess.isDraw()) {
      game.status = "draw";
      game.winner = "draw";
      game.statusReason = "Remis (50-Züge-Regel)";
    }

    game.version += 1;
    await storeSet(gameKey(gameId), game, GAME_TTL_SECONDS);

    return toPublicGameState(game, playerId, now);
  });
}

export type GameActionType =
  | "resign"
  | "offer_draw"
  | "accept_draw"
  | "decline_draw"
  | "offer_rematch";

export async function performGameAction(params: {
  gameId: string;
  playerId: string;
  action: GameActionType;
}): Promise<PublicGameState> {
  const { gameId, playerId, action } = params;

  return withLock(`game:${gameId}`, async () => {
    const now = Date.now();
    const game = await storeGet<GameState>(gameKey(gameId));
    if (!game) {
      throw new GameRuleError("Partie wurde nicht gefunden.", 404);
    }

    const playerColor: PlayerColor | null =
      playerId === game.white.playerId
        ? "w"
        : playerId === game.black.playerId
          ? "b"
          : null;

    if (!playerColor) {
      throw new GameRuleError("Du bist kein Teilnehmer dieser Partie.", 403);
    }

    const opponentColor: PlayerColor = playerColor === "w" ? "b" : "w";

    if (action === "resign") {
      if (game.status !== "active") {
        throw new GameRuleError("Partie ist bereits beendet.", 409);
      }
      game.status = "resigned";
      game.winner = opponentColor;
      game.statusReason = "Aufgabe";
      game.drawOfferBy = null;
      game.version += 1;
    } else if (action === "offer_draw") {
      if (game.status !== "active") {
        throw new GameRuleError("Partie ist bereits beendet.", 409);
      }
      game.drawOfferBy = playerColor;
      game.version += 1;
    } else if (action === "accept_draw") {
      if (game.status !== "active") {
        throw new GameRuleError("Partie ist bereits beendet.", 409);
      }
      if (game.drawOfferBy !== opponentColor) {
        throw new GameRuleError("Kein aktives Remis-Angebot vorhanden.", 400);
      }
      game.status = "draw";
      game.winner = "draw";
      game.statusReason = "Einvernehmliches Remis";
      game.drawOfferBy = null;
      game.version += 1;
    } else if (action === "decline_draw") {
      if (game.drawOfferBy === opponentColor) {
        game.drawOfferBy = null;
        game.version += 1;
      }
    } else if (action === "offer_rematch") {
      if (game.status === "active") {
        throw new GameRuleError("Partie läuft noch.", 409);
      }
      if (game.rematchGameId) {
        // Already created
      } else if (game.rematchOfferBy === opponentColor) {
        // Swap colors for rematch!
        const nextGame = createNewGame(
          { playerId: game.black.playerId, name: game.black.name },
          { playerId: game.white.playerId, name: game.white.name },
          game.timeControl,
          now
        );
        await storeSet(gameKey(nextGame.id), nextGame, GAME_TTL_SECONDS);
        game.rematchGameId = nextGame.id;
        game.rematchOfferBy = null;
        game.version += 1;
      } else {
        game.rematchOfferBy = playerColor;
        game.version += 1;
      }
    } else {
      throw new GameRuleError("Unbekannte Aktion.", 400);
    }

    await storeSet(gameKey(gameId), game, GAME_TTL_SECONDS);
    return toPublicGameState(game, playerId, now);
  });
}
