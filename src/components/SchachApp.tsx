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
  const [theme, setTheme] = useState<"dark" | "light">("dark");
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

      const savedTheme = localStorage.getItem("schach_theme");
      if (savedTheme === "light" || savedTheme === "dark") {
        setTheme(savedTheme);
      }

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

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    localStorage.setItem("schach_theme", next);
  };

  const isDark = theme === "dark";

  useEffect(() => {
    document.documentElement.style.colorScheme = theme;
  }, [theme]);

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
            setErrorMsg("Partie nicht mehr verfügbar.");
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
        title: "Unentschieden",
        subtitle: game.statusReason,
        tone: "neutral" as const,
      };
    }
    if (game.yourColor === null) {
      return {
        title:
          game.winner === "w"
            ? `${game.white.name} gewinnt`
            : `${game.black.name} gewinnt`,
        subtitle: game.statusReason,
        tone: "neutral" as const,
      };
    }
    const won = game.winner === game.yourColor;
    return {
      title: won ? "Sieg" : "Niederlage",
      subtitle: game.statusReason,
      tone: won ? ("win" as const) : ("loss" as const),
    };
  }, [game]);

  return (
    <div
      className={`min-h-dvh flex flex-col transition-colors ${
        isDark ? "bg-[#030712] text-slate-100" : "bg-slate-50 text-slate-900"
      }`}
    >
      {/* Top Navbar */}
      <header
        className={`pt-[env(safe-area-inset-top)] border-b backdrop-blur-md transition-colors ${
          isDark
            ? "border-blue-950/80 bg-[#070d1a]/85"
            : "border-slate-200 bg-white/85"
        }`}
      >
        <div className="max-w-6xl mx-auto px-3 sm:px-4 h-14 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={phase === "searching" ? cancelSearch : backToLobby}
            className="flex items-center gap-2.5 text-left cursor-pointer group"
          >
            <div
              className={`w-8 h-8 rounded-lg border flex items-center justify-center transition ${
                isDark
                  ? "bg-blue-600/15 border-blue-500/35 group-hover:bg-blue-600/25"
                  : "bg-blue-50 border-blue-200 group-hover:bg-blue-100"
              }`}
            >
              <div className="w-6 h-6">
                <ChessPiece piece="wN" />
              </div>
            </div>
            <div>
              <span
                className={`font-bold tracking-tight text-lg ${
                  isDark ? "text-white" : "text-slate-900"
                }`}
              >
                SchachOnline
              </span>
              <span
                className={`hidden sm:inline-block ml-2 text-xs font-medium px-2 py-0.5 rounded-full border ${
                  isDark
                    ? "text-blue-400 bg-blue-500/10 border-blue-500/25"
                    : "text-blue-700 bg-blue-50 border-blue-200"
                }`}
              >
                1v1
              </span>
            </div>
          </button>

          <div className="flex items-center gap-2">
            {health && phase === "lobby" && (
              <div
                className={`hidden sm:flex items-center gap-2 text-xs px-3 py-1.5 rounded-full border ${
                  isDark
                    ? "text-slate-300 bg-[#0c162b] border-blue-900/60"
                    : "text-slate-600 bg-slate-100 border-slate-200"
                }`}
              >
                <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
                <span>
                  {health.searchingCount === 1
                    ? "1 wartend"
                    : `${health.searchingCount} wartend`}
                </span>
              </div>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              data-testid="theme-toggle-btn"
              title={isDark ? "Heller Modus" : "Dunkler Modus"}
              className={`min-h-[40px] sm:min-h-[36px] px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer whitespace-nowrap ${
                isDark
                  ? "bg-[#0c162b] hover:bg-[#132240] border-blue-900/60 text-slate-200"
                  : "bg-slate-100 hover:bg-slate-200 border-slate-200 text-slate-700"
              }`}
            >
              {isDark ? "☀️ Hell" : "🌙 Dunkel"}
            </button>

            <button
              type="button"
              onClick={toggleMute}
              title={muted ? "Ton einschalten" : "Ton stummschalten"}
              className={`min-h-[40px] sm:min-h-[36px] px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer whitespace-nowrap ${
                isDark
                  ? "bg-[#0c162b] hover:bg-[#132240] border-blue-900/60 text-slate-200"
                  : "bg-slate-100 hover:bg-slate-200 border-slate-200 text-slate-700"
              }`}
            >
              {muted ? "🔇" : "🔊"}
              <span className="hidden xs:inline sm:inline ml-1">
                {muted ? "Ton aus" : "Ton an"}
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 flex flex-col items-center justify-center px-3 py-4 sm:p-6 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {errorMsg && (
          <div
            className={`mb-4 max-w-xl w-full border px-4 py-3 rounded-xl text-sm flex items-center justify-between gap-3 ${
              isDark
                ? "bg-red-500/10 border-red-500/40 text-red-200"
                : "bg-red-50 border-red-200 text-red-700"
            }`}
          >
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="font-bold cursor-pointer opacity-75 hover:opacity-100"
            >
              ✕
            </button>
          </div>
        )}

        {/* LOBBY VIEW */}
        {phase === "lobby" && (
          <div className="max-w-xl w-full space-y-5">
            <div
              className={`border rounded-3xl p-6 sm:p-8 shadow-2xl ${
                isDark
                  ? "bg-[#0a1120] border-blue-950/90"
                  : "bg-white border-slate-200"
              }`}
            >
              <div className="text-center mb-7">
                <div
                  className={`inline-flex items-center justify-center w-16 h-16 rounded-2xl border mb-4 ${
                    isDark
                      ? "bg-gradient-to-br from-blue-600/20 to-blue-900/10 border-blue-500/35"
                      : "bg-blue-50 border-blue-200"
                  }`}
                >
                  <div className="w-12 h-12">
                    <ChessPiece piece="wK" />
                  </div>
                </div>
                <h1
                  className={`text-2xl sm:text-3xl font-bold tracking-tight ${
                    isDark ? "text-white" : "text-slate-900"
                  }`}
                >
                  Online-Schach
                </h1>
                <p
                  className={`text-sm mt-2 ${
                    isDark ? "text-slate-400" : "text-slate-500"
                  }`}
                >
                  1v1 Live-Partien mit automatischer Gegnersuche.
                </p>
              </div>

              {/* Player Name */}
              <div className="mb-5">
                <label
                  htmlFor="player-name"
                  className={`block text-xs font-semibold uppercase tracking-wider mb-2 ${
                    isDark ? "text-slate-400" : "text-slate-500"
                  }`}
                >
                  Spielername
                </label>
                <input
                  id="player-name"
                  type="text"
                  maxLength={24}
                  value={playerName}
                  onChange={(e) => handleNameChange(e.target.value)}
                  placeholder="Spielername"
                  className={`w-full min-h-[44px] px-4 py-2.5 rounded-xl border focus:outline-none focus:border-blue-500 transition text-base sm:text-sm ${
                    isDark
                      ? "bg-[#050914] border-blue-950 text-white placeholder-slate-500"
                      : "bg-slate-50 border-slate-200 text-slate-900 placeholder-slate-400"
                  }`}
                />
              </div>

              {/* Time Controls */}
              <div className="mb-6">
                <span
                  className={`block text-xs font-semibold uppercase tracking-wider mb-2 ${
                    isDark ? "text-slate-400" : "text-slate-500"
                  }`}
                >
                  Zeitmodus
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
                        className={`min-h-[68px] p-3 rounded-xl border text-left transition cursor-pointer ${
                          selected
                            ? isDark
                              ? "bg-blue-600/20 border-blue-500 text-white shadow-sm shadow-blue-500/20"
                              : "bg-blue-50 border-blue-600 text-slate-900 shadow-sm"
                            : isDark
                              ? "bg-[#050914] border-blue-950/90 text-slate-300 hover:border-blue-800 hover:bg-[#0d172c]"
                              : "bg-slate-50 border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-100"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="font-semibold text-sm">{cfg.label}</span>
                          <span
                            className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full border ${
                              waitingInMode > 0
                                ? isDark
                                  ? "bg-blue-500/25 text-blue-300 border-blue-400/40"
                                  : "bg-blue-100 text-blue-700 border-blue-300"
                                : isDark
                                  ? "bg-slate-900 text-slate-400 border-slate-800"
                                  : "bg-slate-100 text-slate-500 border-slate-200"
                            }`}
                          >
                            {waitingInMode === 1
                              ? "1 wartet"
                              : `${waitingInMode} warten`}
                          </span>
                        </div>
                        <div
                          className={`text-xs mt-0.5 ${
                            isDark ? "text-slate-400" : "text-slate-500"
                          }`}
                        >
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
                className="w-full min-h-[52px] py-4 px-6 rounded-2xl bg-gradient-to-r from-blue-600 to-blue-500 hover:from-blue-500 hover:to-blue-400 active:scale-[0.99] disabled:opacity-50 text-white font-bold text-lg shadow-lg shadow-blue-600/25 transition flex items-center justify-center gap-3 cursor-pointer"
              >
                <span>Gegner suchen</span>
              </button>

              {health && (
                <div
                  className={`mt-4 flex items-center justify-center gap-2 text-xs ${
                    isDark ? "text-slate-400" : "text-slate-500"
                  }`}
                >
                  <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
                  <span>
                    {health.searchingCount === 1
                      ? "1 Spieler in der Warteschlange"
                      : `${health.searchingCount} Spieler in der Warteschlange`}
                  </span>
                </div>
              )}
            </div>
          </div>
        )}

        {/* SEARCHING VIEW */}
        {phase === "searching" && (
          <div
            className={`max-w-md w-full border rounded-3xl p-8 shadow-2xl text-center ${
              isDark
                ? "bg-[#0a1120] border-blue-950/90"
                : "bg-white border-slate-200"
            }`}
          >
            <div className="relative mx-auto w-24 h-24 mb-6 flex items-center justify-center">
              <span className="absolute inset-0 rounded-full border-2 border-blue-500/40 animate-ping" />
              <span className="absolute inset-2 rounded-full border-2 border-blue-400/60 animate-pulse" />
              <div
                className={`relative w-16 h-16 rounded-2xl border flex items-center justify-center ${
                  isDark
                    ? "bg-[#0f1b33] border-blue-500/40"
                    : "bg-blue-50 border-blue-200"
                }`}
              >
                <div className="w-11 h-11">
                  <ChessPiece piece="wN" />
                </div>
              </div>
            </div>

            <h2
              data-testid="searching-heading"
              className={`text-2xl font-bold ${
                isDark ? "text-white" : "text-slate-900"
              }`}
            >
              Suche nach Gegner...
            </h2>
            <p
              className={`text-sm mt-2 ${
                isDark ? "text-slate-400" : "text-slate-500"
              }`}
            >
              Modus:{" "}
              <span className="text-blue-500 font-medium">
                {TIME_CONTROLS[timeControl].label}
              </span>
            </p>

            <div
              className={`mt-5 inline-flex items-center gap-3 px-4 py-2 rounded-full border text-sm font-mono ${
                isDark
                  ? "bg-[#050914] border-blue-950 text-slate-200"
                  : "bg-slate-50 border-slate-200 text-slate-700"
              }`}
            >
              <span>{formatSearchElapsed(searchSeconds)}</span>
              <span className="opacity-40">•</span>
              <span
                className={`text-xs font-sans ${
                  isDark ? "text-slate-400" : "text-slate-500"
                }`}
              >
                {queueCount} in der Warteschlange
              </span>
            </div>

            <p
              className={`text-xs mt-5 leading-relaxed ${
                isDark ? "text-slate-400" : "text-slate-500"
              }`}
            >
              Warten auf einen zweiten Spieler im gewählten Zeitmodus.
            </p>

            <button
              type="button"
              data-testid="cancel-search-btn"
              onClick={cancelSearch}
              className={`mt-6 w-full py-3 px-5 rounded-xl border font-semibold text-sm transition cursor-pointer ${
                isDark
                  ? "bg-[#0f1b33] hover:bg-[#17284a] border-blue-900/70 text-slate-200"
                  : "bg-slate-100 hover:bg-slate-200 border-slate-200 text-slate-800"
              }`}
            >
              Suche abbrechen
            </button>
          </div>
        )}

        {/* PLAYING VIEW */}
        {phase === "playing" && game && topPlayer && bottomPlayer && (
          <div className="w-full max-w-[560px] md:max-w-2xl lg:max-w-5xl grid grid-cols-1 lg:grid-cols-[minmax(0,560px)_1fr] gap-4 sm:gap-6 items-start">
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
                isDark={isDark}
              />

              {/* Chess Board */}
              <ChessBoard
                fen={game.fen}
                orientation={orientation}
                canMove={canMove}
                lastMove={game.lastMove}
                isDark={isDark}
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
                isDark={isDark}
              />
            </div>

            {/* Side Info & Controls Column */}
            <div
              className={`border rounded-2xl p-4 sm:p-5 shadow-xl space-y-4 ${
                isDark
                  ? "bg-[#0a1120] border-blue-950/90"
                  : "bg-white border-slate-200"
              }`}
            >
              {/* Header info */}
              <div
                className={`flex items-center justify-between border-b pb-3 ${
                  isDark ? "border-blue-950" : "border-slate-200"
                }`}
              >
                <div>
                  <div
                    className={`text-xs uppercase tracking-wider font-semibold ${
                      isDark ? "text-slate-400" : "text-slate-500"
                    }`}
                  >
                    {TIME_CONTROLS[game.timeControl].label}
                  </div>
                  <div
                    className={`text-sm font-medium mt-0.5 ${
                      isDark ? "text-slate-200" : "text-slate-800"
                    }`}
                  >
                    {game.status === "active"
                      ? game.yourColor === null
                        ? `${game.turn === "w" ? "Weiß" : "Schwarz"} am Zug`
                        : game.turn === game.yourColor
                          ? "Am Zug"
                          : "Gegner am Zug"
                      : "Partie beendet"}
                  </div>
                </div>
                <span
                  className={`text-xs font-mono px-2.5 py-1 rounded-lg border ${
                    isDark
                      ? "text-slate-400 bg-[#050914] border-blue-950"
                      : "text-slate-500 bg-slate-50 border-slate-200"
                  }`}
                >
                  #{game.id}
                </span>
              </div>

              {/* Game Over Banner */}
              {resultHeadline && (
                <div
                  data-testid="game-result-banner"
                  className={`rounded-xl p-4 border ${
                    resultHeadline.tone === "win"
                      ? isDark
                        ? "bg-blue-600/15 border-blue-500/45 text-blue-100"
                        : "bg-blue-50 border-blue-300 text-blue-950"
                      : resultHeadline.tone === "loss"
                        ? isDark
                          ? "bg-rose-500/15 border-rose-500/40 text-rose-100"
                          : "bg-rose-50 border-rose-300 text-rose-900"
                        : isDark
                          ? "bg-[#0f1b33] border-blue-900/60 text-slate-100"
                          : "bg-slate-100 border-slate-200 text-slate-900"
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
                          className="flex-1 py-2.5 px-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs cursor-pointer transition"
                        >
                          Revanche annehmen
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={game.rematchOfferBy === game.yourColor}
                          onClick={() => handleAction("offer_rematch")}
                          className={`flex-1 py-2.5 px-3 rounded-xl disabled:opacity-60 border font-semibold text-xs cursor-pointer transition ${
                            isDark
                              ? "bg-[#0f1b33] hover:bg-[#17284a] border-blue-800 text-white"
                              : "bg-white hover:bg-slate-50 border-slate-300 text-slate-800"
                          }`}
                        >
                          {game.rematchOfferBy === game.yourColor
                            ? "Revanche angefragt..."
                            : "Revanche anbieten"}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => startSearch(game.timeControl)}
                        className="flex-1 py-2.5 px-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs cursor-pointer transition"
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
                  <div
                    className={`rounded-xl p-3 border text-xs ${
                      isDark
                        ? "bg-blue-500/10 border-blue-500/35 text-blue-200"
                        : "bg-blue-50 border-blue-200 text-blue-900"
                    }`}
                  >
                    {game.drawOfferBy !== game.yourColor ? (
                      <div className="space-y-2">
                        <p className="font-medium">
                          Remis-Angebot erhalten.
                        </p>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => handleAction("accept_draw")}
                            className="flex-1 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-bold cursor-pointer"
                          >
                            Annehmen
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAction("decline_draw")}
                            className={`flex-1 py-1.5 rounded-lg cursor-pointer ${
                              isDark
                                ? "bg-[#0f1b33] hover:bg-[#17284a] text-slate-200"
                                : "bg-white hover:bg-slate-100 text-slate-700 border border-slate-200"
                            }`}
                          >
                            Ablehnen
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p>Remis-Angebot gesendet.</p>
                    )}
                  </div>
                )}

              {/* Move History */}
              <div>
                <div
                  className={`text-xs font-semibold uppercase tracking-wider mb-2 ${
                    isDark ? "text-slate-400" : "text-slate-500"
                  }`}
                >
                  Zugverlauf ({game.moves.length})
                </div>
                <div
                  ref={moveListRef}
                  className={`h-40 sm:h-52 lg:h-56 overflow-y-auto rounded-xl border p-2 font-mono text-xs ${
                    isDark
                      ? "bg-[#050914] border-blue-950/90"
                      : "bg-slate-50 border-slate-200"
                  }`}
                >
                  {movePairs.length === 0 ? (
                    <div
                      className={`h-full flex items-center justify-center font-sans ${
                        isDark ? "text-slate-500" : "text-slate-400"
                      }`}
                    >
                      Weiß beginnt.
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      {movePairs.map((pair) => (
                        <div
                          key={pair.moveNumber}
                          className={`grid grid-cols-[36px_1fr_1fr] items-center px-2 py-1 rounded ${
                            isDark ? "hover:bg-blue-950/40" : "hover:bg-slate-100"
                          }`}
                        >
                          <span className="text-slate-500">
                            {pair.moveNumber}.
                          </span>
                          <span
                            className={`font-semibold ${
                              isDark ? "text-slate-100" : "text-slate-900"
                            }`}
                          >
                            {pair.white}
                          </span>
                          <span
                            className={`font-semibold ${
                              isDark ? "text-slate-300" : "text-slate-700"
                            }`}
                          >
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
                    className={`flex-1 min-h-[44px] py-2.5 px-3 rounded-xl disabled:opacity-50 border text-xs font-semibold transition cursor-pointer ${
                      isDark
                        ? "bg-[#0f1b33] hover:bg-[#17284a] border-blue-900/70 text-slate-200"
                        : "bg-slate-100 hover:bg-slate-200 border-slate-200 text-slate-800"
                    }`}
                  >
                    Remis anbieten
                  </button>

                  {!confirmResign ? (
                    <button
                      type="button"
                      onClick={() => setConfirmResign(true)}
                      className={`flex-1 min-h-[44px] py-2.5 px-3 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                        isDark
                          ? "bg-[#0f1b33] hover:bg-rose-950/60 border-blue-900/70 hover:border-rose-500/50 text-slate-200 hover:text-rose-200"
                          : "bg-slate-100 hover:bg-rose-50 border-slate-200 hover:border-rose-300 text-slate-800 hover:text-rose-700"
                      }`}
                    >
                      Aufgeben
                    </button>
                  ) : (
                    <div className="flex-1 flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleAction("resign")}
                        className="flex-1 py-2.5 px-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold transition cursor-pointer"
                      >
                        Bestätigen
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmResign(false)}
                        className={`px-2.5 py-2.5 rounded-xl text-xs transition cursor-pointer ${
                          isDark
                            ? "bg-[#0f1b33] hover:bg-[#17284a] text-slate-300"
                            : "bg-slate-200 hover:bg-slate-300 text-slate-700"
                        }`}
                      >
                        Abbrechen
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Back to Lobby */}
              <button
                type="button"
                onClick={backToLobby}
                className={`w-full py-2 text-xs transition cursor-pointer ${
                  isDark
                    ? "text-slate-400 hover:text-slate-200"
                    : "text-slate-500 hover:text-slate-800"
                }`}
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
  isDark: boolean;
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
  isDark,
}: PlayerBarProps) {
  const isLowTime = !unlimited && remainingMs < 20_000;

  return (
    <div
      className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl border transition ${
        isTurn
          ? isDark
            ? "bg-[#0f1b33] border-blue-500/70 shadow-md shadow-blue-500/10"
            : "bg-blue-50 border-blue-500 shadow-sm"
          : isDark
            ? "bg-[#0a1120] border-blue-950/90"
            : "bg-white border-slate-200"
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
            <span
              className={`font-semibold text-sm truncate ${
                isDark ? "text-white" : "text-slate-900"
              }`}
            >
              {name}
            </span>
            {isYou && (
              <span
                className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded border ${
                  isDark
                    ? "bg-blue-500/20 text-blue-300 border-blue-500/30"
                    : "bg-blue-100 text-blue-700 border-blue-200"
                }`}
              >
                Ich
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
                <span
                  className={`ml-1.5 text-[11px] font-semibold ${
                    isDark ? "text-slate-400" : "text-slate-500"
                  }`}
                >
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
            ? isDark
              ? "bg-[#050914] border-blue-950 text-slate-400"
              : "bg-slate-100 border-slate-200 text-slate-500"
            : isTurn
              ? isLowTime
                ? "bg-rose-500/20 border-rose-500 text-rose-400 animate-pulse"
                : isDark
                  ? "bg-blue-500/15 border-blue-500/50 text-blue-200"
                  : "bg-blue-600 border-blue-600 text-white"
              : isDark
                ? "bg-[#050914] border-blue-950 text-slate-400"
                : "bg-slate-100 border-slate-200 text-slate-500"
        }`}
      >
        {unlimited ? "∞" : formatClock(remainingMs)}
      </div>
    </div>
  );
}
