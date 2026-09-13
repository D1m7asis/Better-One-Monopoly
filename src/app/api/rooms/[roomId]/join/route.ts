import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  getRoom,
  publicRoom,
  rateLimit,
  saveRoom,
} from "@/server/signaling-store";

export const runtime = "nodejs";

const schema = z.object({
  inviteToken: z.string().min(16).max(64).optional(),
  name: z.string().trim().min(1).max(20),
  peerId: z.string().max(100).optional(),
  peerToken: z.string().max(100).optional(),
});
const token = () => crypto.randomUUID().replaceAll("-", "");

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ roomId: string }> },
) {
  const { roomId } = await context.params;
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0] ?? "local";
  if (!(await rateLimit(`join:${ip}`, 20)))
    return NextResponse.json(
      { error: "Слишком много попыток входа." },
      { status: 429 },
    );
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: "Проверьте приглашение и имя." },
      { status: 400 },
    );
  const normalizedRoomId = roomId.trim().toUpperCase();
  if (!/^[A-F0-9]{8}$/.test(normalizedRoomId))
    return NextResponse.json(
      { error: "Неверный код комнаты." },
      { status: 400 },
    );
  const room = await getRoom(normalizedRoomId);
  if (!room)
    return NextResponse.json(
      { error: "Комната не найдена или уже уснула." },
      { status: 404 },
    );
  if (parsed.data.inviteToken && room.inviteToken !== parsed.data.inviteToken)
    return NextResponse.json(
      { error: "Приглашение устарело." },
      { status: 404 },
    );
  const returning = room.peers.find(
    (peer) =>
      peer.id === parsed.data.peerId &&
      peer.token === parsed.data.peerToken &&
      peer.role === "guest",
  );
  if (returning) {
    returning.name = parsed.data.name;
    await saveRoom(room);
    return NextResponse.json({
      room: publicRoom(room),
      peerId: returning.id,
      peerToken: returning.token,
    });
  }
  if (room.peers.length >= room.maxPlayers)
    return NextResponse.json(
      { error: "В комнате уже нет мест." },
      { status: 409 },
    );

  const peer = {
    id: `guest_${token().slice(0, 12)}`,
    name: parsed.data.name,
    token: token(),
    role: "guest" as const,
    joinedAt: Date.now(),
  };
  room.peers.push(peer);
  await saveRoom(room);
  return NextResponse.json({
    room: publicRoom(room),
    peerId: peer.id,
    peerToken: peer.token,
  });
}
