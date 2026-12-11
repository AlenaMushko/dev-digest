"use client";

import { useEffect, useState } from "react";

const TICK_MS = 250;

/**
 * Whole seconds left until `deadline` (epoch ms), 0 when there is none or it has passed.
 * Derived from the deadline on every render, so a late or skipped tick never drifts the value.
 */
export function useCountdown(deadline: number | null): number {
  const [, setTick] = useState(0);
  const active = deadline !== null && deadline > Date.now();

  useEffect(() => {
    if (deadline === null) return;
    const id = setInterval(() => {
      setTick((n) => n + 1);
      if (Date.now() >= deadline) clearInterval(id);
    }, TICK_MS);
    return () => clearInterval(id);
  }, [deadline]);

  return active ? Math.ceil((deadline - Date.now()) / 1000) : 0;
}
