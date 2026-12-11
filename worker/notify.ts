// Worker → Durable Object notifications.
//
// The Durable Object is only reachable through the binding, never through a
// public URL: `worker/index.ts` forwards *only* WebSocket upgrades to it, so a
// browser cannot POST a fake `game:update`. These calls happen after an
// authoritative mutation has already been committed by SQL.

import type { DurableObjectNamespace } from "@cloudflare/workers-types";
import type { Env } from "./env";
import { gameUpdateSchema, type GameUpdate } from "../shared/realtime";

function roomStub(env: Env, roomCode: string) {
  const namespace = env.ROOM_COORDINATOR as unknown as DurableObjectNamespace;
  return namespace.get(namespace.idFromName(roomCode.trim().toUpperCase()));
}

/** Internal POST to a room object; never routed from a public URL. */
function internalRequest(path: string, body: unknown) {
  return new Request(`https://room.internal${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as unknown as Parameters<ReturnType<typeof roomStub>["fetch"]>[0];
}

/** Best effort: a failed notification must never fail the mutation itself. */
/**
 * The update a card move sends to the room. A move that ends the game is a
 * change of the room's status for everyone: it goes out without an author, so
 * no page treats it as "another team's move" and delays it (those refresh
 * lazily), and every player sees the finish at once.
 */
export function moveUpdate(
  reason: "placeCard" | "submitAnswer",
  playerId: number,
  claimId: number,
  result: { storyCompleted?: unknown }
): GameUpdate {
  if (result.storyCompleted === true) return { type: "game:update", reason: "room:status" };
  return { type: "game:update", reason, playerId, claimId };
}

export async function notifyRoom(env: Env | undefined, roomCode: string | null | undefined, event: GameUpdate) {
  if (!env || !roomCode) return;
  const parsed = gameUpdateSchema.safeParse(event);
  if (!parsed.success) return;
  try {
    await roomStub(env, roomCode).fetch(internalRequest("/broadcast", parsed.data));
  } catch (error) {
    console.warn("[realtime] notify failed", roomCode, (error as Error)?.message);
  }
}

/**
 * Starts the authoritative countdown from the HTTP API (host console).
 * Returns the deadline the Durable Object chose, or null when it refused.
 */
export async function startRoomCountdown(
  env: Env | undefined,
  input: { roomCode: string; hostProfileId: string; allowUnready?: boolean }
): Promise<{ ok: true; endsAt: number; seconds: number } | { ok: false; code: string; message: string } | null> {
  if (!env) return null;
  try {
    const response = await roomStub(env, input.roomCode).fetch(
      internalRequest("/start", {
        roomCode: input.roomCode.toUpperCase(),
        hostProfileId: input.hostProfileId,
        ...(input.allowUnready ? { allowUnready: true } : {}),
      })
    );
    if (!response.ok) return { ok: false, code: "START_FAILED", message: "Could not start the countdown" };
    return (await response.json()) as { ok: true; endsAt: number; seconds: number };
  } catch (error) {
    console.warn("[realtime] start failed", input.roomCode, (error as Error)?.message);
    return { ok: false, code: "START_FAILED", message: "Could not start the countdown" };
  }
}
