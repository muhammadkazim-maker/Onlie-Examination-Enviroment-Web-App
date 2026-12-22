import { NextResponse } from "next/server";
import { fetchAuditLogsServer, requireAuthorizedProfile } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    await requireAuthorizedProfile(req, { allowedRoles: ["admin"] });
    const url = new URL(req.url);
    const limit = Number(url.searchParams.get("limit") || 150);
    const logs = await fetchAuditLogsServer(Number.isFinite(limit) ? limit : 150);
    return NextResponse.json(
      { logs },
      { status: 200, headers: { "Cache-Control": "no-store, private" } }
    );
  } catch (err) {
    const status =
      err && typeof err === "object" && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load audit logs." },
      { status }
    );
  }
}
