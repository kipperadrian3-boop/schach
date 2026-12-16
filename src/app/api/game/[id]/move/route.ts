import { NextRequest, NextResponse } from "next/server";
import { GameRuleError, submitMove } from "@/lib/chess-service";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = (await req.json()) as {
      playerId?: unknown;
      from?: unknown;
      to?: unknown;
      promotion?: unknown;
    };

    if (
      typeof body.playerId !== "string" ||
      typeof body.from !== "string" ||
      typeof body.to !== "string"
    ) {
      return NextResponse.json(
        { error: "Fehlende Zugdaten." },
        { status: 400 }
      );
    }

    const game = await submitMove({
      gameId: id,
      playerId: body.playerId,
      from: body.from,
      to: body.to,
      promotion: typeof body.promotion === "string" ? body.promotion : undefined,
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
            : "Fehler beim Ausführen des Zuges.",
      },
      { status: 500 }
    );
  }
}
