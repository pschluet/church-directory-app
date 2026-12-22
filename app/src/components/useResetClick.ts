import type { MouseEvent } from "react";
import { useNavStack } from "./NavStack";

/**
 * A click handler for a link that starts over at `path`: the stack is discarded
 * and the chevron goes with it, so that page becomes the start of the session
 * again rather than one more rung to climb back down.
 *
 * Shared by the parish name in the desktop header and the tabs in the phone's
 * bottom bar.
 *
 * All of them stay real links. They keep their `href`, so cmd-click and
 * right-click behave and a screen reader still announces where they go; only a
 * plain left click is taken over here. Modified and non-primary clicks are
 * handed straight back, which is what the guard is for -- React Router's Link
 * calls this first and defers to `defaultPrevented`, so declining to prevent is
 * how it is told to carry on as normal.
 */
export function useResetClick() {
  const { resetTo } = useNavStack();
  return (event: MouseEvent<HTMLAnchorElement>, path: string, direction: "back" | "tab") => {
    if (event.defaultPrevented) return;
    if (event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    resetTo(path, direction);
  };
}
