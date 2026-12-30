/**
 * Paths on this origin that opening in place would be wrong for. The first
 * three are files and data served beside the app, not pages of it. The last two
 * stand outside the app's frame, so in an installed copy there would be no
 * chevron to come back by.
 */
const NOT_IN_APP = /^\/(api|photos|help-media|help|unsubscribe)(\/|$)/;

/**
 * The route a web address leads to when it is one of this app's own pages, or
 * null for anywhere else.
 *
 * People paste the app's addresses into messages. Opened like any other
 * address, in a new tab, one starts the whole app again, loading screen and all.
 */
export function inAppPath(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.origin !== window.location.origin) return null;
  // A dot in the path is a file, the same rule CloudFront's SpaFallback uses. A
  // leading "//" would be read by the router as another site's address.
  if (NOT_IN_APP.test(url.pathname) || url.pathname.includes(".")) return null;
  if (url.pathname.startsWith("//")) return null;
  return url.pathname + url.search + url.hash;
}
