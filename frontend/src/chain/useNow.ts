import { useEffect, useState } from "react";

/** Current time, refreshed so that countdowns and expired deadlines update on their own. */
export function useNow(fixedMs?: number, intervalMs = 15_000): number {
  const [now, setNow] = useState(() => fixedMs ?? Date.now());

  useEffect(() => {
    if (fixedMs !== undefined) return;
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [fixedMs, intervalMs]);

  return fixedMs ?? now;
}
