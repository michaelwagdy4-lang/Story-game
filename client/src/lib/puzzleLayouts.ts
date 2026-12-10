/**
 * Puzzle layouts this page already holds, keyed by the server's `piecesKey`
 * (stage, piece count and id range: a recut gives a new key).
 *
 * A stage's pieces never change during a game and are by far the largest part
 * of `game.state` (up to 400 pieces, ~50 KB), which every player reloads after
 * every move. The client names the layouts it holds in `x-sq-known-pieces`;
 * the server then sends `pieces: null` for them and the board fills them in
 * from here.
 */
const MAX_LAYOUTS = 20;
const layouts = new Map<string, unknown[]>();

export function rememberLayout(key: string | null | undefined, pieces: unknown[] | null | undefined) {
  if (!key || !Array.isArray(pieces) || pieces.length === 0 || layouts.has(key)) return;
  layouts.set(key, pieces);
  while (layouts.size > MAX_LAYOUTS) layouts.delete(layouts.keys().next().value as string);
}

export function layoutFor<T>(key: string | null | undefined): T[] | null {
  return key ? ((layouts.get(key) as T[] | undefined) ?? null) : null;
}

/** Header value for the API client, or null when nothing is held yet. */
export function knownLayoutsHeader() {
  return layouts.size ? [...layouts.keys()].join(",") : null;
}

export function forgetLayouts() {
  layouts.clear();
}
