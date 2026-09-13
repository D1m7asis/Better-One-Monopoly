import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  getDiagnostics,
  getRoom,
  peerAuthorized,
  pushDiagnostic,
  rateLimit,
} from "@/server/signaling-store";

export const runtime = "nodejs";

const detailsSchema = z
  .record(
    z.string().max(40),
    z.union([z.string().max(300), z.number(), z.boolean(), z.null()]),
  )
  .refine((value) => Object.keys(value).length <= 20);

const eventSchema = z.object({
  peerId: z.string().min(1).max(100),
  token: z.string().min(16).max(100),
  category: z.enum([
    "transport",
    "signaling",
    "channel",
    "game",
    "animation",
    "error",
  ]),
  event: z.string().min(1).max(80),
  revision: z.number().int().nonnegative().optional(),
  details: detailsSchema.optional(),
  clientAt: z.number().positive(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ roomId: string }> },
) {
  const { roomId } = await context.params;
  const parsed = eventSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: "Некорректная диагностика." },
      { status: 400 },
    );
  const room = await getRoom(roomId.toUpperCase());
  if (!room || !peerAuthorized(room, parsed.data.peerId, parsed.data.token))
    return NextResponse.json({ error: "Нет доступа." }, { status: 403 });
  if (!(await rateLimit(`diagnostics:${parsed.data.peerId}`, 300)))
    return NextResponse.json(
      { error: "Слишком много событий." },
      { status: 429 },
    );

  const peer = room.peers.find(
    (candidate) => candidate.id === parsed.data.peerId,
  )!;
  const diagnostic = {
    peerId: peer.id,
    peerName: peer.name,
    role: peer.role,
    category: parsed.data.category,
    event: parsed.data.event,
    revision: parsed.data.revision,
    details: parsed.data.details,
    clientAt: parsed.data.clientAt,
    serverAt: Date.now(),
  };
  await pushDiagnostic(room.id, diagnostic);
  console.info("kalost-diagnostic", JSON.stringify(diagnostic));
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
  const host = room?.peers.find(
    (peer) => peer.id === peerId && peer.token === token,
  );
  if (!room || host?.role !== "host")
    return NextResponse.json({ error: "Нет доступа." }, { status: 403 });
  return NextResponse.json(
    { diagnostics: await getDiagnostics(room.id) },
    { headers: { "cache-control": "no-store" } },
  );
}
