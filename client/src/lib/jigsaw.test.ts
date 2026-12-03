import { describe, expect, it } from "vitest";
import { boardSize, jigsawShapes, type JigsawPiece } from "./jigsaw";

function grid(rows: number, columns: number): JigsawPiece[] {
  const pieces: JigsawPiece[] = [];
  for (let row = 0; row < rows; row += 1)
    for (let column = 0; column < columns; column += 1)
      pieces.push({
        id: row * columns + column + 1,
        rowIndex: row,
        columnIndex: column,
        xPercent: (column * 100) / columns,
        yPercent: (row * 100) / rows,
        widthPercent: 100 / columns,
        heightPercent: 100 / rows,
      });
  return pieces;
}

const numbers = (path: string) => (path.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);

describe("jigsaw shapes", () => {
  it("draws a closed outline per piece, starting at its top-left corner", () => {
    const shapes = jigsawShapes(grid(3, 3), { width: 1000, height: 750 });
    expect(shapes).toHaveLength(9);
    expect(shapes[0].path.startsWith("M0 0")).toBe(true);
    expect(shapes.every(shape => shape.path.endsWith("Z"))).toBe(true);
  });

  it("keeps outer edges straight so the image border stays complete", () => {
    const [shape] = jigsawShapes(grid(1, 1), { width: 1000, height: 600 });
    expect(shape.path).toBe("M0 0 L1000 0 L1000 600 L0 600 L0 0 Z");
  });

  it("stays inside the board", () => {
    const shapes = jigsawShapes(grid(3, 4), { width: 1000, height: 1500 });
    for (const shape of shapes) {
      const values = numbers(shape.path);
      for (let index = 0; index < values.length; index += 2) {
        expect(values[index]).toBeGreaterThanOrEqual(0);
        expect(values[index]).toBeLessThanOrEqual(1000);
        expect(values[index + 1]).toBeGreaterThanOrEqual(0);
        expect(values[index + 1]).toBeLessThanOrEqual(1500);
      }
    }
  });

  it("draws a shared edge identically from both pieces (tab on one, socket on the other)", () => {
    const [left, right] = jigsawShapes(grid(1, 2), { width: 1000, height: 500 });
    // Left piece: right edge goes top→bottom; right piece: left edge goes bottom→top.
    const leftEdge = left.path.split(" L")[1] ? left.path.match(/L500 0((?: C[^C]+){4})/)?.[1] : null;
    const rightEdge = right.path.match(/L500 500((?: C[^C]+){4})/)?.[1];
    expect(leftEdge && rightEdge).toBeTruthy();
    const pointsOf = (edge: string) => {
      const values = numbers(edge);
      const points: string[] = [];
      for (let index = 0; index < values.length; index += 2) points.push(`${values[index]},${values[index + 1]}`);
      return points;
    };
    const forward = pointsOf(leftEdge!);
    const backward = pointsOf(rightEdge!);
    // Curve end points of the left piece's edge, reversed, are the right piece's.
    const ends = (points: string[]) => points.filter((_, index) => index % 3 === 2);
    expect(ends(forward).slice(0, -1).reverse()).toEqual(ends(backward).slice(0, -1));
  });

  it("gives every player the same shapes for the same seed", () => {
    const a = jigsawShapes(grid(3, 3), { width: 1000, height: 1000, seed: 42 });
    const b = jigsawShapes(grid(3, 3), { width: 1000, height: 1000, seed: 42 });
    expect(a).toEqual(b);
  });

  it("derives the board from the image ratio and rejects nonsense ratios", () => {
    expect(boardSize(2)).toEqual({ width: 1000, height: 500 });
    expect(boardSize(0.5)).toEqual({ width: 1000, height: 2000 });
    expect(boardSize(Number.NaN)).toEqual({ width: 1000, height: 750 });
  });
});
