"use client";
import { useState, type ReactNode } from "react";
import { T } from "../t";

/** Required-field check that speaks only after the person clicks submit. `checks` = [label, isMissing]. Call ok() first in the handler; render `note` near the button. */
export function useRequired(checks: Array<[string, boolean]>): { ok: () => boolean; note: ReactNode } {
  const [tried, setTried] = useState(false);
  const missing = checks.filter(([, bad]) => bad).map(([label]) => label);
  return {
    ok: () => { if (missing.length) { setTried(true); return false; } return true; },
    note: tried && missing.length ? <p role="alert" className="col-span-full text-sm text-danger"><T>Please fill in</T>: {missing.join(", ")}.</p> : null,
  };
}
