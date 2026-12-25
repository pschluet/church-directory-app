import { launchLoadingScreenSchema, type LaunchLoadingScreen } from "@shared";

/**
 * The church's loading screen, remembered for the next time the app opens.
 *
 * It has to be: the screen is up before the app knows who is signed in, let
 * alone what their church chose. One of the few things kept on the device (see
 * *Client cache* in the README) -- a greeting, a few style choices, the path
 * of a picture and how long to show it, with nothing about any member. Signing out forgets it.
 *
 * The consequence is that a change is seen on the open *after* the one that
 * fetched it.
 */
const STORAGE_KEY = "directory.loadingScreen";

export function rememberedLoadingScreen(): LaunchLoadingScreen | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    // Checked, because an older version of the app may have written it.
    const parsed = launchLoadingScreenSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function rememberLoadingScreen(design: LaunchLoadingScreen | null): void {
  try {
    if (design) localStorage.setItem(STORAGE_KEY, JSON.stringify(design));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage is unavailable; the plain spinner it is.
  }
  /*
   * Fetched now, while the photo cookies are fresh, so the browser already has
   * it next time. They may have expired by then, but an immutable file in the
   * browser's cache needs no permission to be shown.
   */
  if (design?.imageUrl) new Image().src = design.imageUrl;
}
