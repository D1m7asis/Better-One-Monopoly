import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  publicRoom,
  rateLimit,
  saveRoom,
  type SignalRoom,
} from "@/server/signaling-store";

export const runtime = "nodejs";

const bodySchema = z.object({
  hostName: z.string().trim().min(1).max(20),
  maxPlayers: z.union([
    z.literal(1),
    z.literal(2),
    z.literal(3),
    z.literal(4),
    z.literal(5),
    z.literal(6),
  ]),
});

const token = () => crypto.randomUUID().replaceAll("-", "");
const code = () => token().slice(0, 8).toUpperCase();

export async function POST(request: NextRequest) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0] ?? "local";
  if (!(await rateLimit(`create:${ip}`, 10)))
    return NextResponse.json(
      { error: "Слишком много комнат. Попробуйте через минуту." },
      { status: 429 },
    );
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: "Проверьте имя и число игроков." },
      { status: 400 },
    );

  const host = {
    id: `host_${token().slice(0, 12)}`,
    name: parsed.data.hostName,
    token: token(),
    role: "host" as const,
    joinedAt: Date.now(),
  };
  const room: SignalRoom = {
    id: code(),
    inviteToken: token(),
    maxPlayers: parsed.data.maxPlayers,
    peers: [host],
    createdAt: Date.now(),
    expiresAt: 0,
  };
  await saveRoom(room);
  return NextResponse.json({
    room: publicRoom(room),
    inviteToken: room.inviteToken,
    peerId: host.id,
    peerToken: host.token,
  });
}
