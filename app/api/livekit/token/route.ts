import { NextRequest, NextResponse } from "next/server";
import { AccessToken } from "livekit-server-sdk";
import * as z from "zod";

export const runtime = "nodejs";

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

    if (
      !apiKey ||
      !apiSecret ||
      !wsUrl ||
      apiKey.startsWith("your_") ||
      wsUrl.includes("your-project")
    ) {
      return NextResponse.json(
        {
          configured: false,
          error:
            "LiveKit WebRTC credentials are not configured in .env.local.",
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

    const at = new AccessToken(apiKey, apiSecret, {
      identity: participantIdentity,
      name: participantName,
      metadata,
      ttl: "4h",
    });

    at.addGrant({
      room: roomName,
      roomJoin: true,
      canPublish: role === "student",
      canSubscribe: role === "teacher",
      canPublishData: true,
      roomAdmin: role === "teacher",
    });

    const token = await at.toJwt();

    return NextResponse.json({
      configured: true,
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
