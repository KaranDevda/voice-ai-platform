"use client";
import { useEffect, useRef } from "react";

export interface HeroBar { h: number; primary: boolean; delay: string; duration: string }

/**
 * Launchpad hero waveform. The bars always move like a voice; when the pointer is over the card, the bars next to it flatten and
 * hold still (a smooth dent that follows the pointer) and spring back when it leaves. Decorative, so hidden from screen readers.
 */
export function HeroWave({ bars }: { bars: HeroBar[] }) {
  const box = useRef<HTMLDivElement>(null);
  const wraps = useRef<(HTMLSpanElement | null)[]>([]);

  useEffect(() => {
    const el = box.current;
    const host = el?.closest("section");
    if (!el || !host) return;
    let frame = 0, x = 0, active = false;
    const paint = () => {
      frame = 0;
      for (const w of wraps.current) {
        if (!w) continue;
        if (!active) { w.style.setProperty("--d", "1"); continue; }
        const r = w.getBoundingClientRect();
        const dx = r.left + r.width / 2 - x;
        w.style.setProperty("--d", String(1 - 0.88 * Math.exp(-((dx / 55) ** 2))));
      }
    };
    const ask = () => { if (!frame) frame = requestAnimationFrame(paint); };
    const move = (e: MouseEvent) => { x = e.clientX; active = true; ask(); };
    const leave = () => { active = false; ask(); };
    host.addEventListener("mousemove", move);
    host.addEventListener("mouseleave", leave);
    return () => { host.removeEventListener("mousemove", move); host.removeEventListener("mouseleave", leave); if (frame) cancelAnimationFrame(frame); };
  }, []);

  return (
    <div ref={box} aria-hidden className="pointer-events-none absolute inset-y-0 end-0 flex w-1/2 items-center justify-end gap-[3px] pe-6 opacity-40 md:opacity-70">
      {bars.map((b, i) => (
        <span key={i} ref={(n) => { wraps.current[i] = n; }} className="hero-bar-wrap w-[3px]" style={{ height: b.h }}>
          <span className="hero-bar block h-full w-full rounded-full" style={{ background: b.primary ? "var(--primary)" : "var(--wave)", animationDelay: b.delay, animationDuration: b.duration }} />
        </span>
      ))}
    </div>
  );
}
