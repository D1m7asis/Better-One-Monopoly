import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { signalPayloadSchema } from "@/network/protocol";
import {
  drainSignals,
  getRoom,
  peerAuthorized,
  pushSignal,
  touchRoom,
} from "@/server/signaling-store";

export const runtime = "nodejs";

const postSchema = z.object({
  senderId: z.string().min(1).max(80),
  token: z.string().min(16).max(64),
  targetId: z.string().min(1).max(80),
  payload: signalPayloadSchema,
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ roomId: string }> },
) {
  const { roomId } = await context.params;
  const parsed = postSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: "Некорректный сигнал." },
      { status: 400 },
    );
  const room = await getRoom(roomId.toUpperCase());
  if (!room || !peerAuthorized(room, parsed.data.senderId, parsed.data.token))
    return NextResponse.json({ error: "Нет доступа." }, { status: 403 });
  if (!room.peers.some((peer) => peer.id === parsed.data.targetId))
    return NextResponse.json(
      { error: "Получатель не найден." },
      { status: 404 },
    );
  await pushSignal(room.id, parsed.data.targetId, {
    senderId: parsed.data.senderId,
    payload: parsed.data.payload,
    createdAt: Date.now(),
  });
  await touchRoom(room);
  return NextResponse.json({ ok: true });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ roomId: string }> },
) {
  const { roomId } = await context.params;
  const peerId = request.nextUrl.searchParams.get("peerId") ?? "";
  const token = request.nextUrl.searchParams.get("token") ?? "";
  const room = await getRoom(roomId.toUpperCase());
  if (!room || !peerAuthorized(room, peerId, token))
    return NextResponse.json({ error: "Нет доступа." }, { status: 403 });
  const signals = await drainSignals(room.id, peerId);
  await touchRoom(room);
  return NextResponse.json({ signals });
}
