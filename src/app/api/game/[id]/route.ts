import { NextRequest, NextResponse } from "next/server";
import { getGameForViewer } from "@/lib/chess-service";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const playerId = req.nextUrl.searchParams.get("playerId");
    const sinceParam = req.nextUrl.searchParams.get("sinceVersion");
    const sinceVersion =
      sinceParam !== null && /^\d+$/.test(sinceParam)
        ? Number(sinceParam)
        : undefined;

    const result = await getGameForViewer(id, playerId, sinceVersion);
    if (result.notFound) {
      return NextResponse.json(
        { error: "Partie nicht gefunden." },
        { status: 404 }
      );
    }

    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Fehler beim Laden der Partie.",
      },
      { status: 500 }
    );
  }
}
