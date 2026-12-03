import type { JigsawPiece } from "@/lib/jigsaw";
import { useEffect, useState } from "react";

export type BoardPicture = {
  stageId: number;
  imageUrl: string | null | undefined;
  blurredImageUrl: string | null | undefined;
  pieces: JigsawPiece[];
  discoveredIds: number[];
};

/** How long a just-completed picture stays on screen before the next stage. */
export const FINALE_MS = 3200;

/**
 * The completed picture to hold on screen, if the stage just changed.
 *
 * The server moves a team to its next stage in the same update that reveals
 * the last piece, so the board used to jump straight to the next, empty
 * picture: the finished image was never seen. When the stage changes (or the
 * board has no stage any more), the previous picture is shown whole.
 */
export function finaleFor(previous: BoardPicture | null, current: BoardPicture | null): BoardPicture | null {
  if (!previous || previous.pieces.length === 0) return null;
  if (current && current.stageId === previous.stageId) return null;
  return { ...previous, discoveredIds: previous.pieces.map(piece => piece.id) };
}

export function usePictureFinale(current: BoardPicture | null): BoardPicture | null {
  const key = current ? `${current.stageId}:${current.pieces.length}:${current.discoveredIds.join(",")}` : "none";
  const [previous, setPrevious] = useState<{ key: string; picture: BoardPicture | null }>({ key, picture: current });
  const [finale, setFinale] = useState<BoardPicture | null>(null);
  // React's "information from the previous render" pattern: no flash of the
  // next stage between the update and the finale.
  if (previous.key !== key) {
    const next = finaleFor(previous.picture, current);
    if (next) setFinale(next);
    setPrevious({ key, picture: current });
  }
  useEffect(() => {
    if (!finale) return;
    const timer = window.setTimeout(() => setFinale(null), FINALE_MS);
    return () => window.clearTimeout(timer);
  }, [finale]);
  return finale;
}
