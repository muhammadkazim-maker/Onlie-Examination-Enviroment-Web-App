import { NextResponse } from "next/server";
import { checkForDuplicateStudentAccount } from "@/lib/server-duplicate-guard";
import { sanitizeForPostgres } from "@/lib/utils/sanitize-db-text";

export const dynamic = "force-dynamic";

const NO_STORE_PRIVATE = { "Cache-Control": "no-store, private" };

export async function POST(req: Request) {
  try {
    const rawBody = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const body = sanitizeForPostgres(rawBody);

    const email = typeof body.email === "string" ? body.email.trim() : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const classId = typeof body.classId === "string" ? body.classId.trim() : "";
    const className = typeof body.className === "string" ? body.className.trim() : "";

    const result = await checkForDuplicateStudentAccount({
      email,
      name,
      classId,
      className,
      faceDescriptor: body.faceDescriptor,
    });

    if (result.blocked) {
      return NextResponse.json(
        {
          ok: false,
          duplicate: result.status === 409,
          reason: result.reason,
          error: result.message,
          maskedEmail: result.maskedEmail,
          suggestedEmail: result.suggestedEmail,
          suggestedDomain: result.suggestedDomain,
        },
        { status: result.status, headers: NO_STORE_PRIVATE }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        duplicate: false,
        normalizedEmail: result.normalizedEmail,
      },
      { status: 200, headers: NO_STORE_PRIVATE }
    );
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Unable to verify duplicate account status right now.",
      },
      { status: 500, headers: NO_STORE_PRIVATE }
    );
  }
}
