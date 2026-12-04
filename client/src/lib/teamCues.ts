import type { TeamActivityItem } from "@/components/game/TeamActivityFeed";

/**
 * What a teammate just did that this player should notice: a card they placed
 * correctly, or a stage the team completed (stage events carry no player;
 * the caller skips the one its own placement just completed). Only events that arrived
 * since the last snapshot count (`known` is null on the first snapshot, which
 * is history, not news), and the player's own moves are left out: those
 * already have their own sound and feedback.
 */
export function freshTeammateEvents(
  known: ReadonlySet<string> | null,
  items: readonly TeamActivityItem[],
  playerId: number
): TeamActivityItem[] {
  if (!known) return [];
  return items.filter(
    item =>
      !known.has(item.id) &&
      item.playerId !== playerId &&
      (item.kind === "correct" || item.kind === "stage")
  );
}
