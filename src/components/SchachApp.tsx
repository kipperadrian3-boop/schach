"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import { ChessBoard } from "./ChessBoard";
import { ChessPiece, PieceCode } from "./ChessPiece";
import { playChessSound } from "@/lib/sounds";
import {
  PlayerColor,
  PublicGameState,
  TIME_CONTROLS,
  TimeControlId,
} from "@/lib/types";

type AppPhase = "lobby" | "searching" | "playing";

interface HealthInfo {
  storageMode: "redis" | "memory";
  isVercelWithoutRedis: boolean;
  searchingCount: number;
  byMode?: Record<TimeControlId, number>;
}

const PIECE_VALUES: Record<string, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
};

const START_COUNTS: Record<string, number> = {
  p: 8,
  n: 2,
  b: 2,
  r: 2,
  q: 1,
};

function generateRandomId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `p_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
}

function generateDefaultName(): string {
  const names = ["Springer", "Läufer", "Turm", "Dame", "König", "Bauer"];
  const pick = names[Math.floor(Math.random() * names.length)];
  const num = Math.floor(100 + Math.random() * 900);
  return `${pick}_${num}`;
}

function formatClock(ms: number): string {
  const clamped = Math.max(0, ms);
  if (clamped < 10_000) {
    return (clamped / 1000).toFixed(1).replace(".", ",") + "s";
  }
  const totalSec = Math.ceil(clamped / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatSearchElapsed(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function computeCapturedAndMaterial(fen: string) {
  const chess = new Chess(fen);
  const board = chess.board();
  const current: Record<"w" | "b", Record<string, number>> = {
    w: { p: 0, n: 0, b: 0, r: 0, q: 0 },
    b: { p: 0, n: 0, b: 0, r: 0, q: 0 },
  };

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const sq = board[r][c];
      if (sq && sq.type !== "k") {
        current[sq.color][sq.type] = (current[sq.color][sq.type] ?? 0) + 1;
      }
    }
  }

  const order = ["q", "r", "b", "n", "p"] as const;
  const capturedByWhite: PieceCode[] = [];
  const capturedByBlack: PieceCode[] = [];
  let whiteMaterial = 0;
  let blackMaterial = 0;

  for (const t of order) {
    const missingBlack = Math.max(0, START_COUNTS[t] - current.b[t]);
    for (let i = 0; i < missingBlack; i++) {
      capturedByWhite.push(`b${t.toUpperCase()}` as PieceCode);
    }
    const missingWhite = Math.max(0, START_COUNTS[t] - current.w[t]);
    for (let i = 0; i < missingWhite; i++) {
      capturedByBlack.push(`w${t.toUpperCase()}` as PieceCode);
    }
    whiteMaterial += current.w[t] * PIECE_VALUES[t];
    blackMaterial += current.b[t] * PIECE_VALUES[t];
  }

  return {
    capturedByWhite,
    capturedByBlack,
    whiteAdvantage: whiteMaterial - blackMaterial,
    blackAdvantage: blackMaterial - whiteMaterial,
  };
}

export function SchachApp() {
  const [playerId, setPlayerId] = useState<string>("");
  const [playerName, setPlayerName] = useState<string>("");
  const [timeControl, setTimeControl] = useState<TimeControlId>("blitz_5_0");
  const [phase, setPhase] = useState<AppPhase>("lobby");
  const [searchSeconds, setSearchSeconds] = useState<number>(0);
  const [queueCount, setQueueCount] = useState<number>(0);
  const [game, setGame] = useState<PublicGameState | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [muted, setMuted] = useState<boolean>(false);
  const [confirmResign, setConfirmResign] = useState<boolean>(false);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [liveTickNow, setLiveTickNow] = useState<number>(0);
  const [lastSyncClientMs, setLastSyncClientMs] = useState<number>(0);

  const searchActiveRef = useRef(false);
  const gameVersionRef = useRef<number>(0);
  const isSubmittingMoveRef = useRef<boolean>(false);
  const prevMovesLenRef = useRef<number>(0);
  const prevStatusRef = useRef<string>("active");
  const moveListRef = useRef<HTMLDivElement | null>(null);

  // Initialize player ID per browser tab & load saved name / game URL
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      let pid = sessionStorage.getItem("schach_player_id");
      if (!pid) {
        pid = generateRandomId();
        sessionStorage.setItem("schach_player_id", pid);
      }
      setPlayerId(pid);

      let savedName = localStorage.getItem("schach_player_name");
      if (!savedName) {
        savedName = generateDefaultName();
        localStorage.setItem("schach_player_name", savedName);
      }
      setPlayerName(savedName);

      const savedMuted = localStorage.getItem("schach_muted");
      if (savedMuted === "true") setMuted(true);

      const params = new URLSearchParams(window.location.search);
      const gid = params.get("game");
      if (gid) {
        fetch(`/api/game/${encodeURIComponent(gid)}?playerId=${encodeURIComponent(pid)}`)
          .then(async (res) => {
            if (!res.ok || cancelled) return;
            const data = (await res.json()) as {
              unchanged?: boolean;
              game?: PublicGameState;
            };
            if (data.game && !cancelled) {
              gameVersionRef.current = data.game.version;
              setGame(data.game);
              setLastSyncClientMs(Date.now());
              prevMovesLenRef.current = data.game.moves.length;
              prevStatusRef.current = data.game.status;
              setPhase("playing");
            }
          })
          .catch(() => undefined);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Poll health / queue count while in lobby
  useEffect(() => {
    if (phase !== "lobby") return;
    let cancelled = false;
    const loadHealth = async () => {
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as HealthInfo & { ok: boolean };
        if (!cancelled && data.ok) {
          setHealth(data);
        }
      } catch {
        // Ignore transient network errors
      }
    };
    loadHealth();
    const timer = setInterval(loadHealth, 4000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [phase]);

  const handleNameChange = (value: string) => {
    setPlayerName(value);
    localStorage.setItem("schach_player_name", value);
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    localStorage.setItem("schach_muted", String(next));
  };

  const openGame = useCallback(
    (newGame: PublicGameState) => {
      searchActiveRef.current = false;
      gameVersionRef.current = newGame.version;
      setGame(newGame);
      setLastSyncClientMs(Date.now());
      setConfirmResign(false);
      setErrorMsg(null);
      prevMovesLenRef.current = newGame.moves.length;
      prevStatusRef.current = newGame.status;
      setPhase("playing");
      const url = new URL(window.location.href);
      url.searchParams.set("game", newGame.id);
      window.history.replaceState({}, "", url.toString());
      playChessSound("match", muted);
    },
    [muted]
  );

  const startSearch = async (overrideTimeControl?: TimeControlId) => {
    if (!playerId) return;
    const tc = overrideTimeControl ?? timeControl;
    setTimeControl(tc);
    setErrorMsg(null);
    setSearchSeconds(0);
    setQueueCount(1);
    searchActiveRef.current = true;
    setPhase("searching");

    // Clear game param if coming from finished game
    const url = new URL(window.location.href);
    url.searchParams.delete("game");
    window.history.replaceState({}, "", url.toString());

    try {
      const res = await fetch("/api/matchmaking/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          playerId,
          playerName: playerName.trim() || "Spieler",
          timeControl: tc,
          initial: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Suche konnte nicht gestartet werden.");
      }
      if (!searchActiveRef.current) return;
      if (data.status === "matched" && data.game) {
        openGame(data.game);
      } else {
        setQueueCount(data.queueCount ?? 1);
      }
    } catch (err) {
      searchActiveRef.current = false;
      setPhase("lobby");
      setErrorMsg(
        err instanceof Error ? err.message : "Fehler bei der Gegnersuche."
      );
    }
  };

  const cancelSearch = useCallback(async () => {
    searchActiveRef.current = false;
    setPhase("lobby");
    if (!playerId) return;
    await fetch("/api/matchmaking/leave", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ playerId }),
    }).catch(() => undefined);
  }, [playerId]);

  // Matchmaking polling & elapsed timer
  useEffect(() => {
    if (phase !== "searching" || !playerId) return;

    const secTimer = setInterval(() => {
      setSearchSeconds((s) => s + 1);
    }, 1000);

    const pollTimer = setInterval(async () => {
      if (!searchActiveRef.current) return;
      try {
        const res = await fetch("/api/matchmaking/join", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            playerId,
            playerName: playerName.trim() || "Spieler",
            timeControl,
            initial: false,
          }),
        });
        if (!res.ok || !searchActiveRef.current) return;
        const data = await res.json();
        if (data.status === "matched" && data.game) {
          openGame(data.game);
        } else if (typeof data.queueCount === "number") {
          setQueueCount(data.queueCount);
        }
      } catch {
        // Retry on next poll
      }
    }, 750);

    const handleUnload = () => {
      if (searchActiveRef.current && navigator.sendBeacon) {
        const blob = new Blob([JSON.stringify({ playerId })], {
          type: "application/json",
        });
        navigator.sendBeacon("/api/matchmaking/leave", blob);
      }
    };
    window.addEventListener("pagehide", handleUnload);

    return () => {
      clearInterval(secTimer);
      clearInterval(pollTimer);
      window.removeEventListener("pagehide", handleUnload);
    };
  }, [phase, playerId, playerName, timeControl, openGame]);

  // Poll live game state sequentially with monotonic version guard
  useEffect(() => {
    if (phase !== "playing" || !game?.id || !playerId) return;

    const gameId = game.id;
    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;
    let notFoundStreak = 0;

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      timeoutId = setTimeout(pollGame, delayMs);
    };

    const pollGame = async () => {
      if (cancelled) return;
      if (isSubmittingMoveRef.current) {
        scheduleNext(250);
        return;
      }

      controller = new AbortController();
      let nextDelay = game.status === "active" ? 500 : 1200;

      try {
        const res = await fetch(
          `/api/game/${encodeURIComponent(gameId)}?playerId=${encodeURIComponent(
            playerId
          )}&sinceVersion=${gameVersionRef.current}`,
          { cache: "no-store", signal: controller.signal }
        );

        if (cancelled) return;

        if (res.status === 404) {
          notFoundStreak += 1;
          if (notFoundStreak >= 2) {
            setErrorMsg(
              health?.isVercelWithoutRedis
                ? "Partie auf diesem Server nicht gefunden (Vercel läuft ohne Redis im Arbeitsspeicher). Bitte verbinde Upstash Redis im Vercel-Dashboard unter Storage."
                : "Die Partie wurde auf dem Server nicht mehr gefunden."
            );
            nextDelay = 2500;
          }
          scheduleNext(nextDelay);
          return;
        }

        if (!res.ok) {
          scheduleNext(1000);
          return;
        }

        notFoundStreak = 0;
        const data = (await res.json()) as
          | {
              unchanged: true;
              whiteRemainingMs: number;
              blackRemainingMs: number;
              serverNow: number;
            }
          | {
              unchanged: false;
              game: PublicGameState;
            };

        if (cancelled || isSubmittingMoveRef.current) {
          scheduleNext(nextDelay);
          return;
        }

        if (!data.unchanged && data.game) {
          const next = data.game;
          if (next.version < gameVersionRef.current) {
            scheduleNext(nextDelay);
            return;
          }

          // Sound triggers
          if (next.moves.length > prevMovesLenRef.current) {
            const latestMove = next.moves[next.moves.length - 1];
            const checker = new Chess(next.fen);
            if (next.status !== "active") {
              playChessSound("end", muted);
            } else if (checker.inCheck()) {
              playChessSound("check", muted);
            } else if (latestMove?.captured) {
              playChessSound("capture", muted);
            } else {
              playChessSound("move", muted);
            }
          } else if (
            prevStatusRef.current === "active" &&
            next.status !== "active"
          ) {
            playChessSound("end", muted);
          }

          gameVersionRef.current = next.version;
          prevMovesLenRef.current = next.moves.length;
          prevStatusRef.current = next.status;
          setGame(next);
          setLastSyncClientMs(Date.now());
          nextDelay = next.status === "active" ? 500 : 1200;

          // Automatically transition if rematch game was created
          if (next.rematchGameId) {
            const rRes = await fetch(
              `/api/game/${encodeURIComponent(
                next.rematchGameId
              )}?playerId=${encodeURIComponent(playerId)}`,
              { cache: "no-store" }
            );
            if (rRes.ok && !cancelled) {
              const rData = await rRes.json();
              if (rData.game) {
                openGame(rData.game);
                return;
              }
            }
          }
        }
      } catch {
        // Ignore transient abort/network errors and retry
      }

      scheduleNext(nextDelay);
    };

    scheduleNext(game.status === "active" ? 450 : 1000);
    return () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
      if (controller) controller.abort();
    };
  }, [phase, game?.id, game?.status, playerId, muted, openGame, health?.isVercelWithoutRedis]);

  // Smooth client-side clock interpolation
  useEffect(() => {
    if (phase !== "playing" || !game?.clockRunning) return;
    const timer = setInterval(() => {
      setLiveTickNow(Date.now());
    }, 100);
    return () => clearInterval(timer);
  }, [phase, game?.clockRunning]);

  // Auto-scroll move history
  useEffect(() => {
    if (moveListRef.current) {
      moveListRef.current.scrollTop = moveListRef.current.scrollHeight;
    }
  }, [game?.moves.length]);

  const handleMove = async (from: string, to: string, promotion?: string) => {
    if (!game || !playerId || game.status !== "active") return;
    setErrorMsg(null);

    // Optimistic preview
    const prevGame = game;
    try {
      const chess = new Chess(game.fen);
      const moveRes = chess.move({
        from,
        to,
        promotion: (promotion as "q" | "r" | "b" | "n" | undefined) ?? "q",
      });
      if (!moveRes) return;

      if (chess.isCheckmate()) {
        playChessSound("end", muted);
      } else if (chess.inCheck()) {
        playChessSound("check", muted);
      } else if (moveRes.captured) {
        playChessSound("capture", muted);
      } else {
        playChessSound("move", muted);
      }

      setGame((curr) =>
        curr
          ? {
              ...curr,
              fen: chess.fen(),
              turn: chess.turn(),
              lastMove: { from: moveRes.from, to: moveRes.to },
              drawOfferBy: null,
            }
          : curr
      );
    } catch {
      return;
    }

    isSubmittingMoveRef.current = true;
    try {
      let lastError: Error | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await fetch(
            `/api/game/${encodeURIComponent(game.id)}/move`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ playerId, from, to, promotion }),
            }
          );
          const data = await res.json();
          if (!res.ok) {
            const err = new Error(data.error || "Zug wurde abgelehnt.");
            // Only retry transient 5xx server errors, not 4xx rule/404 errors
            if (res.status >= 500 && attempt === 0) {
              lastError = err;
              continue;
            }
            throw err;
          }
          if (data.game) {
            gameVersionRef.current = data.game.version;
            prevMovesLenRef.current = data.game.moves.length;
            prevStatusRef.current = data.game.status;
            setGame(data.game);
            setLastSyncClientMs(Date.now());
          }
          lastError = null;
          break;
        } catch (err) {
          lastError =
            err instanceof Error
              ? err
              : new Error("Fehler beim Senden des Zuges.");
          if (attempt === 1) throw lastError;
        }
      }
      if (lastError) throw lastError;
    } catch (err) {
      setGame(prevGame);
      setErrorMsg(
        err instanceof Error ? err.message : "Fehler beim Senden des Zuges."
      );
    } finally {
      isSubmittingMoveRef.current = false;
    }
  };

  const handleAction = async (
    action:
      | "resign"
      | "offer_draw"
      | "accept_draw"
      | "decline_draw"
      | "offer_rematch"
  ) => {
    if (!game || !playerId) return;
    setErrorMsg(null);
    setConfirmResign(false);
    try {
      const res = await fetch(`/api/game/${encodeURIComponent(game.id)}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ playerId, action }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Aktion fehlgeschlagen.");
      }
      if (data.game) {
        const updated = data.game as PublicGameState;
        gameVersionRef.current = updated.version;
        prevStatusRef.current = updated.status;
        setGame(updated);
        setLastSyncClientMs(Date.now());
        if (updated.rematchGameId) {
          const rRes = await fetch(
            `/api/game/${encodeURIComponent(
              updated.rematchGameId
            )}?playerId=${encodeURIComponent(playerId)}`,
            { cache: "no-store" }
          );
          if (rRes.ok) {
            const rData = await rRes.json();
            if (rData.game) {
              openGame(rData.game);
            }
          }
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Aktion fehlgeschlagen.");
    }
  };

  const backToLobby = () => {
    searchActiveRef.current = false;
    setGame(null);
    setConfirmResign(false);
    setErrorMsg(null);
    setPhase("lobby");
    const url = new URL(window.location.href);
    url.searchParams.delete("game");
    window.history.replaceState({}, "", url.toString());
  };

  const materialInfo = useMemo(
    () => (game ? computeCapturedAndMaterial(game.fen) : null),
    [game]
  );

  // Move pairs for notation table
  const movePairs = useMemo(() => {
    if (!game) return [];
    const pairs: { moveNumber: number; white?: string; black?: string }[] = [];
    for (let i = 0; i < game.moves.length; i += 2) {
      pairs.push({
        moveNumber: Math.floor(i / 2) + 1,
        white: game.moves[i]?.san,
        black: game.moves[i + 1]?.san,
      });
    }
    return pairs;
  }, [game]);

  // Live interpolated clocks
  const elapsedSinceSync = game?.clockRunning
    ? Math.max(0, liveTickNow - lastSyncClientMs)
    : 0;
  const whiteLiveMs = game
    ? game.clockRunning && game.turn === "w"
      ? Math.max(0, game.white.remainingMs - elapsedSinceSync)
      : game.white.remainingMs
    : 0;
  const blackLiveMs = game
    ? game.clockRunning && game.turn === "b"
      ? Math.max(0, game.black.remainingMs - elapsedSinceSync)
      : game.black.remainingMs
    : 0;

  const orientation: PlayerColor = game?.yourColor ?? "w";
  const topColor: PlayerColor = orientation === "w" ? "b" : "w";
  const bottomColor: PlayerColor = orientation;

  const getPlayerPanelData = (color: PlayerColor) => {
    if (!game || !materialInfo) return null;
    const slot = color === "w" ? game.white : game.black;
    const ms = color === "w" ? whiteLiveMs : blackLiveMs;
    const captured =
      color === "w"
        ? materialInfo.capturedByWhite
        : materialInfo.capturedByBlack;
    const advantage =
      color === "w" ? materialInfo.whiteAdvantage : materialInfo.blackAdvantage;
    const isTurn = game.status === "active" && game.turn === color;
    return { slot, ms, captured, advantage, isTurn };
  };

  const topPlayer = getPlayerPanelData(topColor);
  const bottomPlayer = getPlayerPanelData(bottomColor);

  const canMove =
    Boolean(game) &&
    game?.status === "active" &&
    game?.yourColor !== null &&
    game?.turn === game?.yourColor;

  const resultHeadline = useMemo(() => {
    if (!game || game.status === "active") return null;
    if (game.winner === "draw") {
      return {
        title: "Unentschieden!",
        subtitle: game.statusReason,
        tone: "neutral" as const,
      };
    }
    if (game.yourColor === null) {
      return {
        title:
          game.winner === "w"
            ? `${game.white.name} gewinnt!`
            : `${game.black.name} gewinnt!`,
        subtitle: game.statusReason,
        tone: "neutral" as const,
      };
    }
    const won = game.winner === game.yourColor;
    return {
      title: won ? "Du hast gewonnen!" : "Du hast verloren",
      subtitle: game.statusReason,
      tone: won ? ("win" as const) : ("loss" as const),
    };
  }, [game]);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Top Navbar */}
      <header className="border-b border-slate-800/80 bg-slate-900/70 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 h-14 flex items-center justify-between">
          <button
            type="button"
            onClick={phase === "searching" ? cancelSearch : backToLobby}
            className="flex items-center gap-2.5 text-left cursor-pointer group"
          >
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center group-hover:bg-emerald-500/25 transition">
              <div className="w-6 h-6">
                <ChessPiece piece="wN" />
              </div>
            </div>
            <div>
              <span className="font-bold tracking-tight text-white text-lg">
                SchachOnline
              </span>
              <span className="hidden sm:inline-block ml-2 text-xs text-emerald-400 font-medium bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
                1v1 Live
              </span>
            </div>
          </button>

          <div className="flex items-center gap-3">
            {health && phase === "lobby" && (
              <div className="hidden sm:flex items-center gap-2 text-xs text-slate-400 bg-slate-800/70 px-3 py-1.5 rounded-full border border-slate-700/60">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                <span>
                  {health.searchingCount === 1
                    ? "1 Spieler sucht gerade"
                    : `${health.searchingCount} Spieler suchen gerade`}
                </span>
              </div>
            )}

            <button
              type="button"
              onClick={toggleMute}
              title={muted ? "Ton einschalten" : "Ton stummschalten"}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 transition cursor-pointer"
            >
              {muted ? "🔇 Ton aus" : "🔊 Ton an"}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 flex flex-col items-center justify-center p-4 sm:p-6">
        {errorMsg && (
          <div className="mb-4 max-w-xl w-full bg-red-500/10 border border-red-500/40 text-red-200 px-4 py-3 rounded-xl text-sm flex items-center justify-between gap-3">
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-red-300 hover:text-white font-bold cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        {/* LOBBY VIEW */}
        {phase === "lobby" && (
          <div className="max-w-xl w-full space-y-5">
            <div className="bg-slate-900/90 border border-slate-800 rounded-3xl p-6 sm:p-8 shadow-2xl">
              <div className="text-center mb-7">
                <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-gradient-to-br from-emerald-500/20 to-teal-500/10 border border-emerald-500/30 mb-4">
                  <div className="w-12 h-12">
                    <ChessPiece piece="wK" />
                  </div>
                </div>
                <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
                  Online gegen echte Spieler
                </h1>
                <p className="text-slate-400 text-sm mt-2">
                  Drücke auf <strong className="text-slate-200">Gegner suchen</strong>, warte bis jemand anderes auch drückt – und spielt sofort los!
                </p>
              </div>

              {/* Player Name */}
              <div className="mb-5">
                <label
                  htmlFor="player-name"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2"
                >
                  Dein Spielername
                </label>
                <input
                  id="player-name"
                  type="text"
                  maxLength={24}
                  value={playerName}
                  onChange={(e) => handleNameChange(e.target.value)}
                  placeholder="z.B. Großmeister_Max"
                  className="w-full px-4 py-3 rounded-xl bg-slate-950/80 border border-slate-700/80 text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 transition text-sm"
                />
              </div>

              {/* Time Controls */}
              <div className="mb-6">
                <span className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                  Zeitmodus wählen
                </span>
                <div className="grid grid-cols-2 gap-2.5">
                  {(Object.keys(TIME_CONTROLS) as TimeControlId[]).map((id) => {
                    const cfg = TIME_CONTROLS[id];
                    const selected = timeControl === id;
                    const waitingInMode = health?.byMode?.[id] ?? 0;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setTimeControl(id)}
                        className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                          selected
                            ? "bg-emerald-500/15 border-emerald-500 text-white shadow-sm shadow-emerald-500/20"
                            : "bg-slate-950/50 border-slate-800 text-slate-300 hover:border-slate-700 hover:bg-slate-800/50"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="font-semibold text-sm">{cfg.label}</span>
                          {waitingInMode > 0 && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                              {waitingInMode} wartet
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-400 mt-0.5">
                          {cfg.description}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Main CTA */}
              <button
                type="button"
                data-testid="find-opponent-btn"
                onClick={() => startSearch()}
                disabled={!playerId}
                className="w-full py-4 px-6 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 active:scale-[0.99] disabled:opacity-50 text-slate-950 font-bold text-lg shadow-lg shadow-emerald-500/25 transition flex items-center justify-center gap-3 cursor-pointer"
              >
                <span>⚔️</span>
                <span>Gegner suchen</span>
              </button>

              {health && (
                <div className="mt-4 flex items-center justify-center gap-2 text-xs text-slate-400">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                  <span>
                    {health.searchingCount === 0
                      ? "Aktuell wartet noch niemand in der Suche"
                      : health.searchingCount === 1
                        ? "1 Spieler wartet gerade auf einen Gegner!"
                        : `${health.searchingCount} Spieler suchen gerade`}
                  </span>
                </div>
              )}
            </div>

            {health?.isVercelWithoutRedis ? (
              <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-4 text-xs text-amber-200 leading-relaxed space-y-1.5">
                <div className="font-bold text-amber-100">
                  ⚠️ Wichtig für zuverlässiges Online-Spielen auf Vercel:
                </div>
                <p>
                  Aktuell läuft der Server ohne gemeinsame Datenbank (nur im
                  lokalen RAM). Dadurch kann bei mehreren Vercel-Servern
                  „Partie nicht gefunden“ erscheinen.
                </p>
                <p className="text-amber-100/90">
                  <strong>Lösung (1 Minute, kostenlos):</strong> Öffne in Vercel
                  dein Projekt → <em>Storage → Create Database → Upstash Redis</em>{" "}
                  (oder <em>Redis</em>), verbinde die Datenbank mit{" "}
                  <strong>schach22</strong> und klicke auf <strong>Redeploy</strong>.
                </p>
              </div>
            ) : health?.storageMode === "redis" ? (
              <div className="bg-emerald-500/10 border border-emerald-500/25 rounded-2xl px-4 py-2.5 text-xs text-emerald-300 flex items-center justify-center gap-2">
                <span className="w-2 h-2 rounded-full bg-emerald-400" />
                <span>Online-Datenbank (Redis) aktiv – Matchmaking &amp; Züge synchron</span>
              </div>
            ) : null}
          </div>
        )}

        {/* SEARCHING VIEW */}
        {phase === "searching" && (
          <div className="max-w-md w-full bg-slate-900/90 border border-slate-800 rounded-3xl p-8 shadow-2xl text-center">
            <div className="relative mx-auto w-24 h-24 mb-6 flex items-center justify-center">
              <span className="absolute inset-0 rounded-full border-2 border-emerald-500/40 animate-ping" />
              <span className="absolute inset-2 rounded-full border-2 border-emerald-400/60 animate-pulse" />
              <div className="relative w-16 h-16 rounded-2xl bg-slate-800 border border-emerald-500/40 flex items-center justify-center">
                <div className="w-11 h-11">
                  <ChessPiece piece="wN" />
                </div>
              </div>
            </div>

            <h2
              data-testid="searching-heading"
              className="text-2xl font-bold text-white"
            >
              Suche nach Gegner...
            </h2>
            <p className="text-slate-400 text-sm mt-2">
              Modus:{" "}
              <span className="text-emerald-400 font-medium">
                {TIME_CONTROLS[timeControl].label}
              </span>
            </p>

            <div className="mt-5 inline-flex items-center gap-3 px-4 py-2 rounded-full bg-slate-950/80 border border-slate-800 text-sm font-mono text-slate-200">
              <span>⏱ {formatSearchElapsed(searchSeconds)}</span>
              <span className="text-slate-600">•</span>
              <span className="text-xs font-sans text-slate-400">
                {queueCount} in der Warteschlange
              </span>
            </div>

            <p className="text-xs text-slate-500 mt-5 leading-relaxed">
              Sobald ein anderer Spieler ebenfalls auf{" "}
              <strong className="text-slate-300">Gegner suchen</strong> drückt,
              startet das Schachbrett automatisch.
            </p>

            <button
              type="button"
              data-testid="cancel-search-btn"
              onClick={cancelSearch}
              className="mt-6 w-full py-3 px-5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-semibold text-sm transition cursor-pointer"
            >
              Suche abbrechen
            </button>
          </div>
        )}

        {/* PLAYING VIEW */}
        {phase === "playing" && game && topPlayer && bottomPlayer && (
          <div className="max-w-5xl w-full grid grid-cols-1 lg:grid-cols-[minmax(0,560px)_1fr] gap-6 items-start">
            {/* Board Column */}
            <div className="w-full space-y-2.5">
              {/* Top Player Bar (Opponent) */}
              <PlayerBar
                name={topPlayer.slot.name}
                isYou={topPlayer.slot.isYou}
                color={topColor}
                remainingMs={topPlayer.ms}
                unlimited={game.timeControl === "unlimited"}
                isTurn={topPlayer.isTurn}
                captured={topPlayer.captured}
                advantage={topPlayer.advantage}
              />

              {/* Chess Board */}
              <ChessBoard
                fen={game.fen}
                orientation={orientation}
                canMove={canMove}
                lastMove={game.lastMove}
                onMove={handleMove}
              />

              {/* Bottom Player Bar (You) */}
              <PlayerBar
                name={bottomPlayer.slot.name}
                isYou={bottomPlayer.slot.isYou}
                color={bottomColor}
                remainingMs={bottomPlayer.ms}
                unlimited={game.timeControl === "unlimited"}
                isTurn={bottomPlayer.isTurn}
                captured={bottomPlayer.captured}
                advantage={bottomPlayer.advantage}
              />
            </div>

            {/* Side Info & Controls Column */}
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-4 sm:p-5 shadow-xl space-y-4">
              {/* Header info */}
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div>
                  <div className="text-xs text-slate-400 uppercase tracking-wider font-semibold">
                    {TIME_CONTROLS[game.timeControl].label}
                  </div>
                  <div className="text-sm font-medium text-slate-200 mt-0.5">
                    {game.status === "active"
                      ? game.yourColor === null
                        ? `${
                            game.turn === "w" ? "Weiß" : "Schwarz"
                          } ist am Zug`
                        : game.turn === game.yourColor
                          ? "🟢 Du bist am Zug"
                          : "⏳ Gegner überlegt..."
                      : "Partie beendet"}
                  </div>
                </div>
                <span className="text-xs font-mono text-slate-500 bg-slate-950 px-2.5 py-1 rounded-lg border border-slate-800">
                  #{game.id}
                </span>
              </div>

              {/* Game Over Banner */}
              {resultHeadline && (
                <div
                  data-testid="game-result-banner"
                  className={`rounded-xl p-4 border ${
                    resultHeadline.tone === "win"
                      ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-100"
                      : resultHeadline.tone === "loss"
                        ? "bg-rose-500/15 border-rose-500/40 text-rose-100"
                        : "bg-slate-800/80 border-slate-700 text-slate-100"
                  }`}
                >
                  <div className="text-lg font-bold">{resultHeadline.title}</div>
                  <div className="text-xs opacity-85 mt-0.5">
                    Grund: {resultHeadline.subtitle}
                  </div>

                  {game.yourColor !== null && (
                    <div className="mt-4 flex flex-col sm:flex-row gap-2">
                      {game.rematchOfferBy &&
                      game.rematchOfferBy !== game.yourColor ? (
                        <button
                          type="button"
                          onClick={() => handleAction("offer_rematch")}
                          className="flex-1 py-2.5 px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs cursor-pointer transition"
                        >
                          Revanche annehmen!
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={game.rematchOfferBy === game.yourColor}
                          onClick={() => handleAction("offer_rematch")}
                          className="flex-1 py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-60 border border-slate-600 text-white font-semibold text-xs cursor-pointer transition"
                        >
                          {game.rematchOfferBy === game.yourColor
                            ? "Revanche angefragt..."
                            : "Revanche anbieten"}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => startSearch(game.timeControl)}
                        className="flex-1 py-2.5 px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs cursor-pointer transition"
                      >
                        Neuen Gegner suchen
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Draw Offer Banner */}
              {game.status === "active" &&
                game.yourColor !== null &&
                game.drawOfferBy && (
                  <div className="rounded-xl p-3 bg-amber-500/10 border border-amber-500/35 text-xs">
                    {game.drawOfferBy !== game.yourColor ? (
                      <div className="space-y-2">
                        <p className="text-amber-200 font-medium">
                          Dein Gegner bietet ein Remis (Unentschieden) an.
                        </p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => handleAction("accept_draw")}
                            className="flex-1 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold cursor-pointer"
                          >
                            Annehmen
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAction("decline_draw")}
                            className="flex-1 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                          >
                            Ablehnen
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="text-amber-200">
                        Remis-Angebot gesendet – warte auf Antwort...
                      </p>
                    )}
                  </div>
                )}

              {/* Move History */}
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                  Zugverlauf ({game.moves.length})
                </div>
                <div
                  ref={moveListRef}
                  className="h-56 overflow-y-auto rounded-xl bg-slate-950/70 border border-slate-800/80 p-2 font-mono text-xs"
                >
                  {movePairs.length === 0 ? (
                    <div className="h-full flex items-center justify-center text-slate-500 font-sans">
                      Weiß beginnt die Partie...
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      {movePairs.map((pair) => (
                        <div
                          key={pair.moveNumber}
                          className="grid grid-cols-[36px_1fr_1fr] items-center px-2 py-1 rounded hover:bg-slate-800/50"
                        >
                          <span className="text-slate-500">
                            {pair.moveNumber}.
                          </span>
                          <span className="text-slate-100 font-semibold">
                            {pair.white}
                          </span>
                          <span className="text-slate-300 font-semibold">
                            {pair.black ?? ""}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Active Game Actions */}
              {game.status === "active" && game.yourColor !== null && (
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    disabled={game.drawOfferBy === game.yourColor}
                    onClick={() => handleAction("offer_draw")}
                    className="flex-1 py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-slate-200 text-xs font-semibold transition cursor-pointer"
                  >
                    🤝 Remis anbieten
                  </button>

                  {!confirmResign ? (
                    <button
                      type="button"
                      onClick={() => setConfirmResign(true)}
                      className="flex-1 py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-rose-950/60 border border-slate-700 hover:border-rose-500/50 text-slate-200 hover:text-rose-200 text-xs font-semibold transition cursor-pointer"
                    >
                      🏳️ Aufgeben
                    </button>
                  ) : (
                    <div className="flex-1 flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleAction("resign")}
                        className="flex-1 py-2.5 px-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold transition cursor-pointer"
                      >
                        Ja, aufgeben
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmResign(false)}
                        className="px-2.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs transition cursor-pointer"
                      >
                        Nein
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Back to Lobby */}
              <button
                type="button"
                onClick={backToLobby}
                className="w-full py-2 text-xs text-slate-400 hover:text-slate-200 transition cursor-pointer"
              >
                ← Zurück zur Startseite
              </button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

interface PlayerBarProps {
  name: string;
  isYou: boolean;
  color: PlayerColor;
  remainingMs: number;
  unlimited: boolean;
  isTurn: boolean;
  captured: PieceCode[];
  advantage: number;
}

function PlayerBar({
  name,
  isYou,
  color,
  remainingMs,
  unlimited,
  isTurn,
  captured,
  advantage,
}: PlayerBarProps) {
  const isLowTime = !unlimited && remainingMs < 20_000;

  return (
    <div
      className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl border transition ${
        isTurn
          ? "bg-slate-800/95 border-emerald-500/60 shadow-md shadow-emerald-500/10"
          : "bg-slate-900/80 border-slate-800"
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span
          className={`w-3.5 h-3.5 rounded-full shrink-0 border ${
            color === "w"
              ? "bg-white border-slate-400"
              : "bg-slate-900 border-slate-500"
          }`}
          title={color === "w" ? "Weiß" : "Schwarz"}
        />
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-sm text-white truncate">
              {name}
            </span>
            {isYou && (
              <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                Du
              </span>
            )}
          </div>
          {captured.length > 0 && (
            <div className="flex items-center gap-0.5 mt-0.5 flex-wrap">
              {captured.map((p, idx) => (
                <div key={`${p}-${idx}`} className="w-4 h-4 -mr-0.5">
                  <ChessPiece piece={p} />
                </div>
              ))}
              {advantage > 0 && (
                <span className="ml-1.5 text-[11px] font-semibold text-slate-400">
                  +{advantage}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      <div
        className={`px-3 py-1.5 rounded-lg font-mono text-sm sm:text-base font-bold tabular-nums border ${
          unlimited
            ? "bg-slate-950/60 border-slate-800 text-slate-400"
            : isTurn
              ? isLowTime
                ? "bg-rose-500/20 border-rose-500 text-rose-200 animate-pulse"
                : "bg-emerald-500/15 border-emerald-500/50 text-emerald-200"
              : "bg-slate-950/80 border-slate-800 text-slate-400"
        }`}
      >
        {unlimited ? "∞" : formatClock(remainingMs)}
      </div>
    </div>
  );
}
