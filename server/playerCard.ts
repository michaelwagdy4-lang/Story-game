import type { Card } from "../drizzle/schema";

/**
 * Fields that gameplay clients are allowed to receive for a card.
 * Keep answer keys, correctness metadata, and authoring notes server-only.
 */
export type PlayerSafeCard = Pick<Card, "id" | "title" | "body" | "biblicalReference">;

export function toPlayerSafeCard(card: Card): PlayerSafeCard {
  return {
    id: card.id,
    title: card.title,
    body: card.body,
    biblicalReference: card.biblicalReference,
  };
}
