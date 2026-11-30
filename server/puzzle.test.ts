import { describe, expect, it } from "vitest";
import {
  buildGridPuzzlePieces,
  makePuzzleDiscoveryKey,
  selectNextPuzzlePiece,
} from "./puzzle";

const config = {
  puzzleType: "grid" as const,
  rows: 3,
  columns: 4,
  totalPieces: 12,
};

describe("puzzle grid service", () => {
  it("generates stable geometry that covers the whole image", () => {
    const pieces = buildGridPuzzlePieces(7, config);

    expect(pieces).toHaveLength(12);
    expect(pieces[0]).toMatchObject({
      stageId: 7,
      pieceIndex: 0,
      rowIndex: 0,
      columnIndex: 0,
      xPercent: 0,
      yPercent: 0,
      widthPercent: 25,
      heightPercent: 33,
    });
    expect(pieces.at(-1)).toMatchObject({
      pieceIndex: 11,
      rowIndex: 2,
      columnIndex: 3,
      xPercent: 75,
      yPercent: 66,
      widthPercent: 25,
      heightPercent: 34,
    });

    for (const row of [0, 1, 2]) {
      const rowPieces = pieces.filter(piece => piece.rowIndex === row);
      expect(rowPieces.reduce((sum, piece) => sum + piece.widthPercent, 0)).toBe(100);
      expect(rowPieces.reduce((sum, piece) => sum + piece.heightPercent, 0)).toBe(4 * rowPieces[0].heightPercent);
    }
  });

  it("rejects invalid dimensions instead of creating malformed geometry", () => {
    expect(() => buildGridPuzzlePieces(7, { ...config, totalPieces: 11 })).toThrow(
      "totalPieces must equal rows × columns"
    );
    expect(() => buildGridPuzzlePieces(7, { ...config, rows: 0 })).toThrow(
      "rows must be a positive integer"
    );
  });

  it("selects the lowest undiscovered piece deterministically", () => {
    const pieces = buildGridPuzzlePieces(7, config).map((piece, id) => ({
      ...piece,
      id: id + 100,
      shapeData: piece.shapeData ?? null,
      createdAt: new Date(0),
    }));

    expect(selectNextPuzzlePiece(pieces, new Set())).toMatchObject({ pieceIndex: 0 });
    expect(selectNextPuzzlePiece(pieces, new Set([100, 101]))).toMatchObject({ pieceIndex: 2 });
    expect(selectNextPuzzlePiece(pieces, new Set(pieces.map(piece => piece.id)))).toBeNull();
  });

  it("builds a scoped idempotency key", () => {
    expect(makePuzzleDiscoveryKey(2, 3, 7, 11)).toBe(
      "puzzle-discovery:2:3:7:claim:11"
    );
  });
});
