import { NextRequest, NextResponse } from "next/server";
import { AccessToken } from "livekit-server-sdk";
import * as z from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TokenRequestSchema = z.object({
  roomName: z.string().min(1).max(128),
  participantIdentity: z.string().min(1).max(128),
  participantName: z.string().min(1).max(128),
  role: z.enum(["teacher", "student"]),
  metadata: z.string().max(1024).optional(),
});

export async function POST(request: NextRequest) {
  try {
    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;
    const wsUrl = process.env.NEXT_PUBLIC_LIVEKIT_URL;

    const missingVars: string[] = [];
    if (!apiKey || apiKey.startsWith("your_")) missingVars.push("LIVEKIT_API_KEY");
    if (!apiSecret || apiSecret.startsWith("your_")) {
      missingVars.push("LIVEKIT_API_SECRET");
    }
    if (!wsUrl || wsUrl.includes("your-project")) {
      missingVars.push("NEXT_PUBLIC_LIVEKIT_URL");
    }

    if (missingVars.length > 0 || !apiKey || !apiSecret || !wsUrl) {
      return NextResponse.json(
        {
          configured: false,
          missingEnvVars: missingVars,
          error: `LiveKit WebRTC credentials (${missingVars.join(", ")}) are not configured on the server. Local AI proctoring and violation snapshots remain active.`,
        },
        { status: 200 }
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Malformed JSON request payload." },
        { status: 400 }
      );
    }
    const parsed = TokenRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid LiveKit token request payload." },
        { status: 400 }
      );
    }

    const { roomName, participantIdentity, participantName, role, metadata } =
      parsed.data;
    const normalizedRoomName = roomName.replace(/^exam_/, "exam-");

    const at = new AccessToken(apiKey, apiSecret, {
      identity: participantIdentity,
      name: participantName,
      metadata,
      ttl: "4h",
    });

    at.addGrant({
      room: normalizedRoomName,
      roomJoin: true,
      canPublish: role === "student",
      canSubscribe: role === "teacher",
      canPublishData: true,
      roomAdmin: role === "teacher",
    });

    const token = await at.toJwt();

    return NextResponse.json({
      configured: true,
      roomName: normalizedRoomName,
      token,
      url: wsUrl,
    });
  } catch (err) {
    console.warn("LiveKit token generation error:", err);
    return NextResponse.json(
      { error: "Failed to generate LiveKit room token." },
      { status: 500 }
    );
  }
}
