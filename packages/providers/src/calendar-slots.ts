/**
 * Free-slot maths for booking, in India time (IST, UTC+5:30), with no network and no database so it can be tested exactly.
 * A slot is [start, start + slotMinutes). It is free when it lies inside the working hours of a working day and no busy period overlaps it.
 */
export interface WorkSettings {
  /** "HH:MM", India time. */
  workStart: string;
  workEnd: string;
  /** Working days, 0 = Sunday ... 6 = Saturday. */
  days: number[];
  slotMinutes: number;
}
export interface BusyPeriod { start: Date; end: Date }
export type SlotCheck = { ok: true } | { ok: false; reason: "closed" | "busy" | "past" };

const IST_MS = 330 * 60_000;
const MIN = 60_000;

const toMinutes = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return (h ?? 0) * 60 + (m ?? 0); };
/** The India calendar day and minute-of-day of an instant. */
function ist(d: Date) {
  const t = new Date(d.getTime() + IST_MS);
  return { day: t.getUTCDay(), minutes: t.getUTCHours() * 60 + t.getUTCMinutes(), ymd: `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}` };
}
/** The instant of an India date (YYYY-MM-DD) at a minute of the day. */
const instantOf = (ymd: string, minutes: number) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!, 0, 0) + minutes * MIN - IST_MS);
};
const addDays = (ymd: string, n: number) => {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y!, m! - 1, d! + n));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
};

/** Merges overlapping or touching busy periods so a check only walks a short sorted list. */
export function mergeBusy(busy: BusyPeriod[]): BusyPeriod[] {
  const sorted = busy.filter((b) => b.end > b.start).map((b) => ({ start: new Date(b.start), end: new Date(b.end) })).sort((a, b) => a.start.getTime() - b.start.getTime());
  const out: BusyPeriod[] = [];
  for (const b of sorted) {
    const last = out[out.length - 1];
    if (last && b.start <= last.end) { if (b.end > last.end) last.end = b.end; } else out.push(b);
  }
  return out;
}

export function checkSlot(at: Date, s: WorkSettings, busy: BusyPeriod[], now: Date): SlotCheck {
  if (at.getTime() <= now.getTime()) return { ok: false, reason: "past" };
  const { day, minutes } = ist(at);
  const open = toMinutes(s.workStart), close = toMinutes(s.workEnd);
  if (!s.days.includes(day) || minutes < open || minutes + s.slotMinutes > close) return { ok: false, reason: "closed" };
  const end = new Date(at.getTime() + s.slotMinutes * MIN);
  if (busy.some((b) => b.start < end && b.end > at)) return { ok: false, reason: "busy" };
  return { ok: true };
}

/**
 * The next free slots at or after `from` (at most `count`, looking up to `daysAhead` days). Slots start on the working-hours grid
 * (for example 10:00, 10:30, 11:00 for 30-minute slots), so suggestions always sound like round times.
 */
export function suggestSlots(from: Date, s: WorkSettings, busy: BusyPeriod[], now: Date, count = 2, daysAhead = 7): Date[] {
  const open = toMinutes(s.workStart), close = toMinutes(s.workEnd);
  const out: Date[] = [];
  const start = ist(new Date(Math.max(from.getTime(), now.getTime())));
  for (let i = 0; i <= daysAhead && out.length < count; i++) {
    const ymd = addDays(start.ymd, i);
    const dayOfWeek = (start.day + i) % 7;
    if (!s.days.includes(dayOfWeek)) continue;
    for (let m = open; m + s.slotMinutes <= close && out.length < count; m += s.slotMinutes) {
      const at = instantOf(ymd, m);
      if (at.getTime() < from.getTime() || at.getTime() <= now.getTime()) continue;
      if (checkSlot(at, s, busy, now).ok) out.push(at);
    }
  }
  return out;
}

export const DEFAULT_WORK: WorkSettings = { workStart: "10:00", workEnd: "18:00", days: [1, 2, 3, 4, 5, 6], slotMinutes: 30 };
