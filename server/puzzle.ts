import type { InsertPuzzlePiece, PuzzlePiece, StagePuzzleConfig } from "../drizzle/schema";

export type GridPuzzleConfig = Pick<
  StagePuzzleConfig,
  "rows" | "columns" | "totalPieces" | "puzzleType"
>;

function assertValidGrid(config: GridPuzzleConfig) {
  if (config.puzzleType !== "grid") {
    throw new Error(`Unsupported puzzle type: ${config.puzzleType}`);
  }
  if (!Number.isInteger(config.rows) || config.rows < 1) {
    throw new Error("Puzzle rows must be a positive integer");
  }
  if (!Number.isInteger(config.columns) || config.columns < 1) {
    throw new Error("Puzzle columns must be a positive integer");
  }
  if (config.totalPieces !== config.rows * config.columns) {
    throw new Error("Puzzle totalPieces must equal rows × columns");
  }
}

const edge = (index: number, size: number) => Math.floor((100 * index) / size);

export function buildGridPuzzlePieces(
  stageId: number,
  config: GridPuzzleConfig
): InsertPuzzlePiece[] {
  if (!Number.isInteger(stageId) || stageId < 1) {
    throw new Error("Puzzle stageId must be a positive integer");
  }
  assertValidGrid(config);

  return Array.from({ length: config.totalPieces }, (_, pieceIndex) => {
    const rowIndex = Math.floor(pieceIndex / config.columns);
    const columnIndex = pieceIndex % config.columns;
    const xPercent = edge(columnIndex, config.columns);
    const yPercent = edge(rowIndex, config.rows);
    const nextX = edge(columnIndex + 1, config.columns);
    const nextY = edge(rowIndex + 1, config.rows);

    return {
      stageId,
      pieceIndex,
      rowIndex,
      columnIndex,
      xPercent,
      yPercent,
      widthPercent: nextX - xPercent,
      heightPercent: nextY - yPercent,
      shapeData: null,
    };
  });
}

export function selectNextPuzzlePiece(
  pieces: readonly PuzzlePiece[],
  discoveredPieceIds: ReadonlySet<number>
): PuzzlePiece | null {
  return (
    pieces
      .filter(piece => !discoveredPieceIds.has(piece.id))
      .sort((a, b) => a.pieceIndex - b.pieceIndex || a.id - b.id)[0] ?? null
  );
}

export function makePuzzleDiscoveryKey(
  sessionId: number,
  teamId: number,
  stageId: number,
  claimId: number
) {
  return `puzzle-discovery:${sessionId}:${teamId}:${stageId}:claim:${claimId}`;
}
