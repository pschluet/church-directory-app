import { useEffect, useState } from "react";

/**
 * Whether to keep something rendered: true while `open`, and for `exitMs` after
 * it closes, so there is still something on screen to animate away.
 */
export function usePresence(open: boolean, exitMs: number): boolean {
  const [lingering, setLingering] = useState(open);
  useEffect(() => {
    if (open) {
      setLingering(true);
      return;
    }
    const timer = window.setTimeout(() => setLingering(false), exitMs);
    return () => window.clearTimeout(timer);
  }, [open, exitMs]);
  return open || lingering;
}
