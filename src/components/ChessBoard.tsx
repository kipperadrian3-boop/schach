"use client";

import React, { useMemo, useRef, useState } from "react";
import { Chess, Square } from "chess.js";
import { ChessPiece, PieceCode } from "./ChessPiece";
import { PlayerColor } from "@/lib/types";

interface ChessBoardProps {
  fen: string;
  orientation: PlayerColor;
  canMove: boolean;
  lastMove: { from: string; to: string } | null;
  isDark?: boolean;
  onMove: (from: string, to: string, promotion?: string) => void;
}

const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"] as const;
const RANKS_WHITE = ["8", "7", "6", "5", "4", "3", "2", "1"] as const;
const RANKS_BLACK = ["1", "2", "3", "4", "5", "6", "7", "8"] as const;

interface PendingPromotion {
  from: string;
  to: string;
}

interface DragState {
  from: Square;
  piece: PieceCode;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  active: boolean;
}

export function ChessBoard({
  fen,
  orientation,
  canMove,
  lastMove,
  isDark = true,
  onMove,
}: ChessBoardProps) {
  const boardRef = useRef<HTMLDivElement | null>(null);
  const [selectedSquare, setSelectedSquare] = useState<Square | null>(null);
  const [pendingPromo, setPendingPromo] = useState<PendingPromotion | null>(
    null
  );
  const [drag, setDrag] = useState<DragState | null>(null);

  const chess = useMemo(() => new Chess(fen), [fen]);

  const files = orientation === "w" ? FILES : [...FILES].reverse();
  const ranks = orientation === "w" ? RANKS_WHITE : RANKS_BLACK;

  const legalMovesForSelected = useMemo(() => {
    if (!selectedSquare || !canMove) return new Map<string, boolean>();
    const moves = chess.moves({ square: selectedSquare, verbose: true });
    const map = new Map<string, boolean>();
    for (const m of moves) {
      map.set(m.to, Boolean(m.captured));
    }
    return map;
  }, [chess, selectedSquare, canMove]);

  const kingInCheckSquare = useMemo(() => {
    if (!chess.inCheck()) return null;
    const turn = chess.turn();
    const board = chess.board();
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const p = board[r][c];
        if (p && p.type === "k" && p.color === turn) {
          return `${FILES[c]}${8 - r}` as Square;
        }
      }
    }
    return null;
  }, [chess]);

  const getPieceAt = (sq: Square): PieceCode | null => {
    const p = chess.get(sq);
    if (!p) return null;
    return `${p.color}${p.type.toUpperCase()}` as PieceCode;
  };

  const tryExecuteMove = (from: Square, to: Square) => {
    const moves = chess.moves({ square: from, verbose: true });
    const matching = moves.filter((m) => m.to === to);
    if (matching.length === 0) return false;

    const needsPromotion = matching.some((m) => Boolean(m.promotion));
    if (needsPromotion) {
      setPendingPromo({ from, to });
      setSelectedSquare(null);
      return true;
    }

    setSelectedSquare(null);
    onMove(from, to);
    return true;
  };

  const squareFromClientPoint = (
    clientX: number,
    clientY: number
  ): Square | null => {
    const el = boardRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (
      clientX < rect.left ||
      clientX > rect.right ||
      clientY < rect.top ||
      clientY > rect.bottom
    ) {
      return null;
    }
    const col = Math.floor(((clientX - rect.left) / rect.width) * 8);
    const row = Math.floor(((clientY - rect.top) / rect.height) * 8);
    const file = files[Math.min(7, Math.max(0, col))];
    const rank = ranks[Math.min(7, Math.max(0, row))];
    return `${file}${rank}` as Square;
  };

  const handleSquareClick = (sq: Square) => {
    if (!canMove || pendingPromo) return;

    if (selectedSquare === sq) {
      setSelectedSquare(null);
      return;
    }

    if (selectedSquare && legalMovesForSelected.has(sq)) {
      tryExecuteMove(selectedSquare, sq);
      return;
    }

    const piece = chess.get(sq);
    if (piece && piece.color === orientation && chess.turn() === orientation) {
      setSelectedSquare(sq);
    } else {
      setSelectedSquare(null);
    }
  };

  const handlePointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    sq: Square
  ) => {
    if (!canMove || pendingPromo || e.button !== 0) return;
    const p = chess.get(sq);
    if (!p || p.color !== orientation || chess.turn() !== orientation) return;

    const code = `${p.color}${p.type.toUpperCase()}` as PieceCode;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({
      from: sq,
      piece: code,
      startX: e.clientX,
      startY: e.clientY,
      currentX: e.clientX,
      currentY: e.clientY,
      active: false,
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
    setDrag((prev) =>
      prev
        ? {
            ...prev,
            currentX: e.clientX,
            currentY: e.clientY,
            active: prev.active || dist > 6,
          }
        : null
    );
    if (dist > 6 && selectedSquare !== drag.from) {
      setSelectedSquare(drag.from);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const wasDragging = drag.active;
    const fromSq = drag.from;
    setDrag(null);

    if (wasDragging) {
      const targetSq = squareFromClientPoint(e.clientX, e.clientY);
      if (targetSq && targetSq !== fromSq) {
        tryExecuteMove(fromSq, targetSq);
      }
    }
  };

  return (
    <div
      onContextMenu={(e) => e.preventDefault()}
      className="chess-board-surface relative select-none touch-none w-full max-w-[min(560px,calc(100vw-1.25rem),60dvh)] sm:max-w-[min(560px,74dvh)] aspect-square mx-auto"
    >
      <div
        ref={boardRef}
        className={`grid grid-cols-8 grid-rows-8 w-full h-full rounded-xl overflow-hidden border-2 shadow-2xl touch-none ${
          isDark ? "border-blue-900/70" : "border-slate-300"
        }`}
      >
        {ranks.map((rank, rIdx) =>
          files.map((file, cIdx) => {
            const sq = `${file}${rank}` as Square;
            const fileIndex = FILES.indexOf(file);
            const rankNum = Number(rank);
            const isLight = (fileIndex + rankNum) % 2 === 1;
            const piece = getPieceAt(sq);
            const isSelected = selectedSquare === sq;
            const isLastFrom = lastMove?.from === sq;
            const isLastTo = lastMove?.to === sq;
            const isCheck = kingInCheckSquare === sq;
            const isTarget = legalMovesForSelected.has(sq);
            const isCaptureTarget = legalMovesForSelected.get(sq) === true;
            const isHiddenWhileDragging = drag?.active && drag.from === sq;

            const isOwnMovable =
              canMove &&
              piece !== null &&
              piece.startsWith(orientation) &&
              chess.turn() === orientation;

            let squareColor = isLight ? "#e2e8f0" : "#4b7399";
            if (isSelected) {
              squareColor = isLight ? "#93c5fd" : "#2563eb";
            } else if (isLastFrom || isLastTo) {
              squareColor = isLight ? "#bfdbfe" : "#3b82f6";
            }

            return (
              <div
                key={sq}
                data-square={sq}
                role="button"
                aria-label={piece ? `${sq} ${piece}` : sq}
                onClick={() => handleSquareClick(sq)}
                onPointerDown={(e) => handlePointerDown(e, sq)}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={() => setDrag(null)}
                style={{ backgroundColor: squareColor, forcedColorAdjust: "none" }}
                className={`relative flex items-center justify-center touch-none ${
                  isOwnMovable || isTarget ? "cursor-pointer" : "cursor-default"
                }`}
              >
                {/* Check glow */}
                {isCheck && (
                  <div
                    className="absolute inset-0 pointer-events-none"
                    style={{
                      background:
                        "radial-gradient(circle, rgba(239,68,68,0.85) 0%, rgba(220,38,38,0.45) 55%, transparent 78%)",
                    }}
                  />
                )}

                {/* Rank coordinate on leftmost column */}
                {cIdx === 0 && (
                  <span
                    className={`absolute top-0.5 left-1 text-[10px] sm:text-xs font-bold leading-none pointer-events-none ${
                      isLight ? "text-[#4b7399]" : "text-[#e2e8f0]"
                    }`}
                  >
                    {rank}
                  </span>
                )}

                {/* File coordinate on bottom row */}
                {rIdx === 7 && (
                  <span
                    className={`absolute bottom-0.5 right-1 text-[10px] sm:text-xs font-bold leading-none pointer-events-none ${
                      isLight ? "text-[#4b7399]" : "text-[#e2e8f0]"
                    }`}
                  >
                    {file}
                  </span>
                )}

                {/* Legal move indicator (empty square) */}
                {isTarget && !isCaptureTarget && (
                  <div className="w-[28%] h-[28%] rounded-full bg-slate-900/25 pointer-events-none z-10" />
                )}

                {/* Legal capture indicator */}
                {isTarget && isCaptureTarget && (
                  <div className="absolute inset-[6%] rounded-full border-[4px] sm:border-[5px] border-slate-900/25 pointer-events-none z-10" />
                )}

                {/* Piece */}
                {piece && !isHiddenWhileDragging && (
                  <div className="w-[84%] h-[84%] z-20 pointer-events-none transition-transform duration-75">
                    <ChessPiece piece={piece} />
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Floating dragged piece */}
      {drag?.active && (
        <div
          className="fixed pointer-events-none z-50 w-14 h-14 sm:w-16 sm:h-16 -translate-x-1/2 -translate-y-1/2 drop-shadow-2xl"
          style={{ left: drag.currentX, top: drag.currentY }}
        >
          <ChessPiece piece={drag.piece} />
        </div>
      )}

      {/* Pawn Promotion Modal */}
      {pendingPromo && (
        <div className="absolute inset-0 z-40 bg-slate-950/75 backdrop-blur-xs rounded-xl flex items-center justify-center p-4">
          <div
            className={`rounded-2xl p-5 shadow-2xl text-center max-w-xs w-full border ${
              isDark
                ? "bg-[#0a1120] border-blue-900/70"
                : "bg-white border-slate-200"
            }`}
          >
            <h3
              className={`text-base font-semibold mb-3 ${
                isDark ? "text-white" : "text-slate-900"
              }`}
            >
              Bauer umwandeln
            </h3>
            <p
              className={`text-xs mb-4 ${
                isDark ? "text-slate-400" : "text-slate-500"
              }`}
            >
              Umwandlungsfigur wählen:
            </p>
            <div className="grid grid-cols-4 gap-2">
              {(
                [
                  { code: "q", label: "Dame" },
                  { code: "r", label: "Turm" },
                  { code: "b", label: "Läufer" },
                  { code: "n", label: "Springer" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.code}
                  type="button"
                  onClick={() => {
                    const { from, to } = pendingPromo;
                    setPendingPromo(null);
                    onMove(from, to, opt.code);
                  }}
                  className={`flex flex-col items-center gap-1 p-2 rounded-xl border transition cursor-pointer ${
                    isDark
                      ? "bg-slate-900 hover:bg-blue-600/30 border-blue-900/60 hover:border-blue-500"
                      : "bg-slate-50 hover:bg-blue-50 border-slate-200 hover:border-blue-500"
                  }`}
                >
                  <div className="w-10 h-10">
                    <ChessPiece
                      piece={
                        `${orientation}${opt.code.toUpperCase()}` as PieceCode
                      }
                    />
                  </div>
                  <span
                    className={`text-[11px] font-medium ${
                      isDark ? "text-slate-200" : "text-slate-700"
                    }`}
                  >
                    {opt.label}
                  </span>
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setPendingPromo(null)}
              className={`mt-4 text-xs underline cursor-pointer ${
                isDark
                  ? "text-slate-400 hover:text-slate-200"
                  : "text-slate-500 hover:text-slate-800"
              }`}
            >
              Abbrechen
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
