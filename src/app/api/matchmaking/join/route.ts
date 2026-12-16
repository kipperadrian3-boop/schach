import { NextRequest, NextResponse } from "next/server";
import {
  isValidTimeControl,
  joinMatchmaking,
  sanitizePlayerName,
} from "@/lib/chess-service";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      playerId?: unknown;
      playerName?: unknown;
      timeControl?: unknown;
      initial?: unknown;
    };

    if (typeof body.playerId !== "string" || body.playerId.trim().length < 4) {
      return NextResponse.json(
        { error: "Ungültige Spieler-ID." },
        { status: 400 }
      );
    }

    const timeControl = isValidTimeControl(body.timeControl)
      ? body.timeControl
      : "blitz_5_0";

    const result = await joinMatchmaking({
      playerId: body.playerId,
      playerName: sanitizePlayerName(body.playerName),
      timeControl,
      initial: Boolean(body.initial),
    });

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Fehler bei der Gegnersuche.",
      },
      { status: 500 }
    );
  }
}
