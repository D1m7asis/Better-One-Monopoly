import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getRoom, peerAuthorized, rateLimit } from "@/server/signaling-store";

export const runtime = "nodejs";

const requestSchema = z.object({
  roomId: z.string().regex(/^[A-F0-9]{8}$/),
  peerId: z.string().min(1).max(100),
  token: z.string().min(16).max(100),
});

const responseSchema = z.object({
  iceServers: z.array(
    z.object({
      urls: z.union([z.string(), z.array(z.string())]),
      username: z.string().optional(),
      credential: z.string().optional(),
    }),
  ),
});

export async function POST(request: NextRequest) {
  const parsed = requestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success)
    return NextResponse.json(
      { error: "Некорректный запрос." },
      { status: 400 },
    );

  const room = await getRoom(parsed.data.roomId);
  if (!room || !peerAuthorized(room, parsed.data.peerId, parsed.data.token))
    return NextResponse.json({ error: "Нет доступа." }, { status: 403 });
  if (!(await rateLimit(`turn:${parsed.data.peerId}`, 10)))
    return NextResponse.json(
      { error: "Слишком много запросов TURN." },
      { status: 429 },
    );

  const keyId = process.env.CLOUDFLARE_TURN_KEY_ID;
  const apiToken = process.env.CLOUDFLARE_TURN_API_TOKEN;
  if (!keyId || !apiToken)
    return NextResponse.json(
      { error: "TURN пока не настроен." },
      { status: 503 },
    );

  try {
    const response = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${keyId}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ ttl: 21_600 }),
        cache: "no-store",
      },
    );
    if (!response.ok) throw new Error("Cloudflare TURN rejected credentials");
    const credentials = responseSchema.parse(await response.json());
    return NextResponse.json(credentials, {
      headers: { "cache-control": "no-store" },
    });
  } catch {
    return NextResponse.json(
      { error: "Не удалось получить TURN-доступ." },
      { status: 502 },
    );
  }
}
