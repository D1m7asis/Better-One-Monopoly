import { NextRequest, NextResponse } from "next/server";
import {
  getRoom,
  peerAuthorized,
  publicRoom,
  touchRoom,
} from "@/server/signaling-store";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ roomId: string }> },
) {
  const { roomId } = await context.params;
  const room = await getRoom(roomId.toUpperCase());
  if (!room)
    return NextResponse.json(
      { error: "Комната не найдена или уже уснула." },
      { status: 404 },
    );
  const peerId = request.nextUrl.searchParams.get("peerId") ?? "";
  const token = request.nextUrl.searchParams.get("token") ?? "";
  const invite = request.nextUrl.searchParams.get("invite") ?? "";
  if (!peerAuthorized(room, peerId, token) && room.inviteToken !== invite)
    return NextResponse.json(
      { error: "Нет доступа к комнате." },
      { status: 403 },
    );
  await touchRoom(room);
  return NextResponse.json({ room: publicRoom(room) });
}
