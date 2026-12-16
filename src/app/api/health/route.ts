import { NextResponse } from "next/server";
import { getQueueOverview } from "@/lib/chess-service";
import { getStorageMode, isVercelWithoutRedis } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const overview = await getQueueOverview();
    return NextResponse.json({
      ok: true,
      storageMode: getStorageMode(),
      isVercelWithoutRedis: isVercelWithoutRedis(),
      searchingCount: overview.searchingCount,
      byMode: overview.byMode,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Serverfehler",
      },
      { status: 500 }
    );
  }
}
