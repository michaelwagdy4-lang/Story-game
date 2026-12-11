// Procedures that never look at the signed-in user. A request made only of
// these skips resolving the user, which costs two sequential round trips to
// Supabase (the auth check and the profile) on every call. That mattered most
// for a host who plays in their own room while signed in: every refresh of
// the game snapshot paid for it.
const GUEST_ONLY_PROCEDURES = new Set([
  "game.state",
  "game.leaderboard",
  "game.drawCard",
  "game.returnCard",
  "game.placeCard",
  "game.submitAnswer",
  "rooms.getLobby",
  "rooms.mySeat",
  // Sign-up happens before there is a session.
  "auth.register",
]);

/** False when every procedure in a (possibly batched) tRPC path is guest-only. */
export function trpcPathNeedsUser(pathname: string): boolean {
  const prefix = "/api/trpc/";
  if (!pathname.startsWith(prefix)) return true;
  const names = decodeURIComponent(pathname.slice(prefix.length)).split(",").filter(Boolean);
  if (names.length === 0) return true;
  return names.some(name => !GUEST_ONLY_PROCEDURES.has(name));
}
