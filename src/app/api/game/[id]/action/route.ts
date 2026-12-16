import { NextRequest, NextResponse } from "next/server";
import {
  GameActionType,
  GameRuleError,
  performGameAction,
} from "@/lib/chess-service";

export const dynamic = "force-dynamic";

const ALLOWED_ACTIONS = new Set<GameActionType>([
  "resign",
  "offer_draw",
  "accept_draw",
  "decline_draw",
  "offer_rematch",
]);

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = (await req.json()) as {
      playerId?: unknown;
      action?: unknown;
    };

    if (
      typeof body.playerId !== "string" ||
      typeof body.action !== "string" ||
      !ALLOWED_ACTIONS.has(body.action as GameActionType)
    ) {
      return NextResponse.json(
        { error: "Ungültige Spielaktion." },
        { status: 400 }
      );
    }

    const game = await performGameAction({
      gameId: id,
      playerId: body.playerId,
      action: body.action as GameActionType,
    });

    return NextResponse.json({ game });
  } catch (err) {
    if (err instanceof GameRuleError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Fehler bei der Spielaktion.",
      },
      { status: 500 }
    );
  }
}
