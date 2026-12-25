import { useEffect, useState } from "react";
import { rememberedLoadingScreen } from "../lib/loadingScreen";
import { FullScreenLoadingScreen } from "./LoadingScreen";

/** Long enough to read the greeting. */
export const LAUNCH_SCREEN_MS = 2000;
const LEAVE_MS = 300;

/** Once per page load: signing out and back in is not opening the app. */
let launched = false;

/** For tests, which open the app many times in one page load. */
export function resetLaunchScreen(): void {
  launched = false;
}

/**
 * The church's loading screen, over the app while it opens.
 *
 * Over it rather than instead of it: the app signs in and loads underneath, so
 * the minimum time overlaps the real wait instead of being added to it. It
 * goes when both are done, or at once on a tap, a key, or `cancelled` -- there
 * is a sign-in form or an error underneath that needs to be seen.
 */
export function LaunchScreen({ ready, cancelled }: { ready: boolean; cancelled: boolean }) {
  const [design] = useState(() => (launched ? null : rememberedLoadingScreen()));
  const [shownLongEnough, setShownLongEnough] = useState(false);
  const [skipped, setSkipped] = useState(false);
  const [gone, setGone] = useState(design === null);

  useEffect(() => {
    launched = true;
  }, []);

  useEffect(() => {
    if (gone) return;
    const timer = window.setTimeout(() => setShownLongEnough(true), LAUNCH_SCREEN_MS);
    const onKeyDown = () => setSkipped(true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [gone]);

  const leaving = skipped || cancelled || (ready && shownLongEnough);
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setGone(true), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  if (gone || !design) return null;
  return (
    <FullScreenLoadingScreen
      design={design}
      leaving={leaving}
      skipLabel="Skip the loading screen"
      onSkip={() => setSkipped(true)}
    />
  );
}
