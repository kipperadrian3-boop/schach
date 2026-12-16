import { NextRequest, NextResponse } from "next/server";
import { leaveMatchmaking } from "@/lib/chess-service";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { playerId?: unknown };
    if (typeof body.playerId !== "string" || body.playerId.trim().length < 4) {
      return NextResponse.json(
        { error: "Ungültige Spieler-ID." },
        { status: 400 }
      );
    }

    await leaveMatchmaking(body.playerId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Fehler beim Verlassen der Warteschlange.",
      },
      { status: 500 }
    );
  }
}
