/**
 * Jigsaw outlines for the stage puzzle.
 *
 * The pieces stored for a stage are rectangles in percent of the image
 * (x, y, width, height) with a row and column index. This turns each one into
 * an interlocking jigsaw outline in an SVG coordinate system whose size matches
 * the image's aspect ratio, so a clipped copy of the full image shows exactly
 * the part of the picture under that piece.
 *
 * Every inner edge is shared by two pieces. Both pieces draw the same curve
 * (the tab template is symmetric), one with the tab sticking out and the other
 * with the matching socket, so adjacent pieces meet without gaps or overlaps.
 * Tab directions come from a seeded hash, so every player sees the same shapes.
 */

export type JigsawPiece = {
  id: number;
  rowIndex: number;
  columnIndex: number;
  xPercent: number;
  yPercent: number;
  widthPercent: number;
  heightPercent: number;
};

export type JigsawShape = { id: number; path: string };

type Point = { x: number; y: number };

// One tab along a unit edge: t runs along the edge, n is the offset along the
// outward normal in units of the tab size. Symmetric around t = 0.5, so the
// same curve traversed backwards is identical.
const TAB: Array<[number, number, number, number, number, number]> = [
  [0.35, 0, 0.42, 0.06, 0.39, 0.16],
  [0.35, 0.29, 0.4, 0.36, 0.5, 0.36],
  [0.6, 0.36, 0.65, 0.29, 0.61, 0.16],
  [0.58, 0.06, 0.65, 0, 1, 0],
];

/** Deterministic 32-bit hash → true/false, so tab directions are stable. */
function coin(seed: number, kind: number, row: number, column: number) {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(kind + 1, 0xc2b2ae35);
  h = Math.imul(h ^ (row + 0x27d4eb2f), 0x165667b1) ^ Math.imul(column + 0x7f4a7c15, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return (h & 1) === 1;
}

const round = (value: number) => Math.round(value * 100) / 100;

function edge(from: Point, to: Point, outward: Point, direction: number, tabSize: number) {
  if (direction === 0) return ` L${round(to.x)} ${round(to.y)}`;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const at = (t: number, n: number) => {
    const offset = n * tabSize * direction;
    return `${round(from.x + dx * t + outward.x * offset)} ${round(from.y + dy * t + outward.y * offset)}`;
  };
  return TAB.map(([t1, n1, t2, n2, t3, n3]) => ` C${at(t1, n1)} ${at(t2, n2)} ${at(t3, n3)}`).join("");
}

/**
 * Builds jigsaw outlines in a `width` × `height` coordinate space (use the
 * image's aspect ratio, e.g. 1000 × 1000 / ratio).
 */
export function jigsawShapes(
  pieces: JigsawPiece[],
  { width, height, seed = 1 }: { width: number; height: number; seed?: number }
): JigsawShape[] {
  if (!pieces.length) return [];
  const byCell = new Map(pieces.map(piece => [`${piece.rowIndex}:${piece.columnIndex}`, piece]));
  const has = (row: number, column: number) => byCell.has(`${row}:${column}`);
  // A row may hold fewer pieces than the one above it (7 pieces: 4 + 3), so
  // two pieces share a horizontal edge only when they span the same columns.
  const stacked = (piece: JigsawPiece, row: number) => {
    const other = byCell.get(`${row}:${piece.columnIndex}`);
    return Boolean(
      other &&
        Math.abs(other.xPercent - piece.xPercent) < 0.01 &&
        Math.abs(other.widthPercent - piece.widthPercent) < 0.01
    );
  };
  const rect = (piece: JigsawPiece) => ({
    left: (piece.xPercent / 100) * width,
    top: (piece.yPercent / 100) * height,
    right: ((piece.xPercent + piece.widthPercent) / 100) * width,
    bottom: ((piece.yPercent + piece.heightPercent) / 100) * height,
  });
  // One tab size for the whole board, so a shared edge is drawn identically
  // from both sides; 0.36 × size is how far a tab reaches into the neighbour.
  const smallest = Math.min(
    ...pieces.map(piece => {
      const r = rect(piece);
      return Math.min(r.right - r.left, r.bottom - r.top);
    })
  );
  const tabSize = Math.max(0, smallest * 0.9);

  // Horizontal edge below (row, column): true → the tab belongs to the upper piece.
  const downTab = (row: number, column: number) => coin(seed, 0, row, column);
  // Vertical edge right of (row, column): true → the tab belongs to the left piece.
  const rightTab = (row: number, column: number) => coin(seed, 1, row, column);

  return pieces.map(piece => {
    const { rowIndex: row, columnIndex: column } = piece;
    const r = rect(piece);
    const topLeft = { x: r.left, y: r.top };
    const topRight = { x: r.right, y: r.top };
    const bottomRight = { x: r.right, y: r.bottom };
    const bottomLeft = { x: r.left, y: r.bottom };

    const top = stacked(piece, row - 1) ? (downTab(row - 1, column) ? -1 : 1) : 0;
    const right = has(row, column + 1) ? (rightTab(row, column) ? 1 : -1) : 0;
    const bottom = stacked(piece, row + 1) ? (downTab(row, column) ? 1 : -1) : 0;
    const left = has(row, column - 1) ? (rightTab(row, column - 1) ? -1 : 1) : 0;

    const path =
      `M${round(topLeft.x)} ${round(topLeft.y)}` +
      edge(topLeft, topRight, { x: 0, y: -1 }, top, tabSize) +
      edge(topRight, bottomRight, { x: 1, y: 0 }, right, tabSize) +
      edge(bottomRight, bottomLeft, { x: 0, y: 1 }, bottom, tabSize) +
      edge(bottomLeft, topLeft, { x: -1, y: 0 }, left, tabSize) +
      " Z";
    return { id: piece.id, path };
  });
}

/** Board size for an image: 1000 units wide, height from its aspect ratio. */
export function boardSize(ratio: number) {
  const safe = Number.isFinite(ratio) && ratio > 0 ? Math.min(4, Math.max(0.25, ratio)) : 4 / 3;
  return { width: 1000, height: Math.round(1000 / safe) };
}
