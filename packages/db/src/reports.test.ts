import { describe, expect, it } from "vitest";
import { csvCell } from "./reports";

describe("csvCell", () => {
  it("writes dates as ISO text a spreadsheet can read", () => {
    expect(csvCell(new Date("2026-11-19T13:19:00Z"))).toBe('"2026-11-19T13:19:00.000Z"');
  });
  it("keeps real phone numbers clean", () => {
    expect(csvCell("+919686690063")).toBe('"+919686690063"');
    expect(csvCell("+91 98765-43210")).toBe('"+91 98765-43210"');
  });
  it("still blocks spreadsheet formulas", () => {
    expect(csvCell("=HYPERLINK(\"x\")")).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell("+cmd|' /C calc'!A0")).toBe('"\'+cmd|\' /C calc\'!A0"');
    expect(csvCell("@SUM(1)")).toBe("\"'@SUM(1)\"");
  });
});
