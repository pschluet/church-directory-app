import { createContext, useContext } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * A place in the phone's top row, between the back chevron and the bell, that a
 * page can fill with its own title -- the way a group puts its name and a
 * member count there instead of in a heading of its own (see GroupHeader).
 *
 * AppShell owns the row and hands the element down; a page renders into it
 * with <HeaderSlot>. A portal rather than a prop because the page is an Outlet
 * away from the shell and the row is a sibling of it. Outside the shell -- a
 * page rendered on its own, from `md` up where the slot is hidden -- there is
 * no element, and nothing is rendered.
 */
const HeaderSlotContext = createContext<HTMLElement | null>(null);

export const HeaderSlotProvider = HeaderSlotContext.Provider;

export function HeaderSlot({ children }: { children: ReactNode }) {
  const slot = useContext(HeaderSlotContext);
  return slot ? createPortal(children, slot) : null;
}
