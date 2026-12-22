/**
 * What the phone's bottom bar makes of a URL: which tab is lit, and whether the
 * bar is there at all. Pure functions of the path, so TabBar and BackButton
 * cannot disagree about a page.
 */

export const HOME_PATH = "/groups";

export type TabKey = "groups" | "directory" | "prayer" | "menu";

function under(pathname: string, ...roots: string[]): boolean {
  return roots.some((root) => pathname === root || pathname.startsWith(`${root}/`));
}

/** The tab a page belongs to. Every page that is not a tab's own is in the menu. */
export function activeTab(pathname: string): TabKey {
  // `/` is Groups, one redirect away: until that lands the bar would otherwise
  // light Menu for a frame, and the highlight slide across from it on every launch.
  if (pathname === "/" || under(pathname, "/groups")) return "groups";
  if (under(pathname, "/directory", "/people", "/map")) return "directory";
  if (under(pathname, "/prayer-requests")) return "prayer";
  return "menu";
}

/**
 * Where "back" leads from a conversation -- a group's messages, or one thread --
 * and null for every other page.
 *
 * These are the pages with a message box along the bottom, so the bar gives the
 * room up to it. That leaves the chevron as the only way out, and a
 * conversation opened from a push notification has no history to go back to:
 * this is where it goes instead.
 */
export function conversationParent(pathname: string): string | null {
  const [root, groupId, section, postId] = pathname.split("/").filter(Boolean);
  if (root !== "groups" || !groupId) return null;
  if (!section || section === "messages") return HOME_PATH;
  if (section === "threads" && postId) return `/groups/${groupId}`;
  return null;
}
