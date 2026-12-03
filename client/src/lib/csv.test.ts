import { describe, expect, it } from "vitest";
import { csvCell, toCsv } from "./csv";

describe("csv export", () => {
  it("quotes commas, quotes and line breaks", () => {
    expect(csvCell('فريق "الذهب", الأول')).toBe('"فريق ""الذهب"", الأول"');
    expect(csvCell("سطر\nثانٍ")).toBe('"سطر\nثانٍ"');
  });

  it("keeps player names from running as spreadsheet formulas", () => {
    expect(csvCell("=HYPERLINK(\"http://x\")")).toBe("\"'=HYPERLINK(\"\"http://x\"\")\"");
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell("-2")).toBe("'-2");
  });

  it("leaves numbers (including negative scores) as numbers", () => {
    expect(csvCell(-3)).toBe("-3");
    expect(csvCell(12)).toBe("12");
    expect(csvCell(null)).toBe("");
  });

  it("starts with a byte-order mark so Excel reads Arabic as UTF-8", () => {
    const csv = toCsv([["الفريق", "النقاط"], ["الذهب", 5]]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toBe("\uFEFFالفريق,النقاط\r\nالذهب,5\r\n");
  });
});
