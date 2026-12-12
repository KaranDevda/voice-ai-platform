import { describe, expect, it } from "vitest";
import { checkSlot, mergeBusy, suggestSlots, DEFAULT_WORK, type WorkSettings } from "./calendar-slots";

// All times below are written in India time and converted: IST = UTC + 5:30.
const ist = (s: string) => new Date(new Date(`${s}:00Z`).getTime() - 330 * 60_000);
const W: WorkSettings = { workStart: "10:00", workEnd: "18:00", days: [1, 2, 3, 4, 5], slotMinutes: 30 }; // Monday to Friday
const NOW = ist("2026-12-14T09:00"); // a Monday morning

describe("checkSlot", () => {
  it("accepts a free slot inside working hours", () => {
    expect(checkSlot(ist("2026-12-14T11:00"), W, [], NOW)).toEqual({ ok: true });
  });
  it("refuses the past", () => {
    expect(checkSlot(ist("2026-12-14T08:00"), W, [], NOW)).toEqual({ ok: false, reason: "past" });
  });
  it("refuses outside hours, on non-working days, and a slot that would end after closing", () => {
    expect(checkSlot(ist("2026-12-14T09:30"), W, [], NOW)).toEqual({ ok: false, reason: "closed" });
    expect(checkSlot(ist("2026-12-19T11:00"), W, [], NOW)).toEqual({ ok: false, reason: "closed" }); // Saturday
    expect(checkSlot(ist("2026-12-14T17:45"), W, [], NOW)).toEqual({ ok: false, reason: "closed" });
    expect(checkSlot(ist("2026-12-14T17:30"), W, [], NOW)).toEqual({ ok: true });
  });
  it("refuses a slot that overlaps a busy period, even partly, but not one that only touches it", () => {
    const busy = [{ start: ist("2026-12-14T11:00"), end: ist("2026-12-14T12:00") }];
    expect(checkSlot(ist("2026-12-14T11:30"), W, busy, NOW)).toEqual({ ok: false, reason: "busy" });
    expect(checkSlot(ist("2026-12-14T10:45"), W, busy, NOW)).toEqual({ ok: false, reason: "busy" });
    expect(checkSlot(ist("2026-12-14T10:30"), W, busy, NOW)).toEqual({ ok: true });
    expect(checkSlot(ist("2026-12-14T12:00"), W, busy, NOW)).toEqual({ ok: true });
  });
});

describe("suggestSlots", () => {
  it("offers the next two free round-time slots on the same day", () => {
    const busy = [{ start: ist("2026-12-14T11:00"), end: ist("2026-12-14T12:00") }];
    expect(suggestSlots(ist("2026-12-14T11:00"), W, busy, NOW)).toEqual([ist("2026-12-14T12:00"), ist("2026-12-14T12:30")]);
  });
  it("moves to the next working day when the rest of the day is full, skipping the weekend", () => {
    const fridayAfternoon = ist("2026-12-18T16:00");
    const busy = [{ start: ist("2026-12-18T16:00"), end: ist("2026-12-18T18:00") }];
    expect(suggestSlots(fridayAfternoon, W, busy, NOW)).toEqual([ist("2026-12-21T10:00"), ist("2026-12-21T10:30")]);
  });
  it("never suggests the past, and finds nothing when everything is busy", () => {
    expect(suggestSlots(ist("2026-12-14T08:00"), W, [], NOW)[0]).toEqual(ist("2026-12-14T10:00"));
    const all = [{ start: ist("2026-12-01T00:00"), end: ist("2027-01-30T00:00") }];
    expect(suggestSlots(NOW, W, all, NOW)).toEqual([]);
  });
  it("uses a different slot length on a grid from opening time", () => {
    const s = { ...W, slotMinutes: 60 };
    expect(suggestSlots(ist("2026-12-14T10:10"), s, [], NOW)).toEqual([ist("2026-12-14T11:00"), ist("2026-12-14T12:00")]);
  });
});

describe("mergeBusy", () => {
  it("merges overlapping and touching periods and drops empty ones", () => {
    const m = mergeBusy([
      { start: ist("2026-12-14T12:00"), end: ist("2026-12-14T13:00") },
      { start: ist("2026-12-14T10:00"), end: ist("2026-12-14T11:00") },
      { start: ist("2026-12-14T11:00"), end: ist("2026-12-14T12:30") },
      { start: ist("2026-12-14T15:00"), end: ist("2026-12-14T15:00") },
    ]);
    expect(m).toEqual([{ start: ist("2026-12-14T10:00"), end: ist("2026-12-14T13:00") }]);
  });
  it("has sensible defaults", () => { expect(DEFAULT_WORK.slotMinutes).toBe(30); });
});
