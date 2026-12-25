import { useEffect, useRef, useState } from "react";
import type { LaunchLoadingScreen } from "@shared";
import { rememberedLoadingScreen } from "../lib/loadingScreen";
import { FullScreenLoadingScreen } from "./LoadingScreen";

/** Giving way to the app, once the church's chosen time is up. */
export const EXIT_MS = 800;
/** For someone who has asked to get on with it, or a church that has. */
export const QUICK_EXIT_MS = 300;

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
 * leaves when both are done, or at once on a tap, a key, or `cancelled` --
 * there is a sign-in form or an error underneath that needs to be seen.
 */
export function LaunchScreen({ ready, cancelled }: { ready: boolean; cancelled: boolean }) {
  const [design, setDesign] = useState(() => (launched ? null : rememberedLoadingScreen()));

  useEffect(() => {
    launched = true;
  }, []);

  if (!design) return null;
  return (
    <LoadingScreenRun
      design={design}
      ready={ready}
      cancelled={cancelled}
      onGone={() => setDesign(null)}
    />
  );
}

/**
 * One showing from start to finish: up for its time, then out the way the
 * church chose. Church Settings plays the same thing as a preview.
 */
export function LoadingScreenRun({
  design,
  ready = true,
  cancelled = false,
  onGone,
}: {
  design: LaunchLoadingScreen;
  /** Whether there is anything to uncover yet. */
  ready?: boolean;
  cancelled?: boolean;
  onGone: () => void;
}) {
  const { seconds, exit } = design;
  const [shownLongEnough, setShownLongEnough] = useState(seconds === 0);
  const [skipped, setSkipped] = useState(false);

  useEffect(() => {
    if (seconds === 0) return;
    const timer = window.setTimeout(() => setShownLongEnough(true), seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [seconds]);

  const leaving = skipped || cancelled || (ready && shownLongEnough);
  const quick = skipped || cancelled || seconds === 0;
  const exitMs = exit === "NONE" ? 0 : quick ? QUICK_EXIT_MS : EXIT_MS;

  // Not once it is leaving: a key would cut short an exit already under way.
  useEffect(() => {
    if (leaving) return;
    const onKeyDown = () => setSkipped(true);
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [leaving]);

  const onGoneRef = useRef(onGone);
  onGoneRef.current = onGone;
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => onGoneRef.current(), exitMs);
    return () => window.clearTimeout(timer);
  }, [leaving, exitMs]);

  return (
    <FullScreenLoadingScreen
      design={design}
      leaving={leaving}
      exit={exit}
      exitMs={exitMs}
      skipLabel="Skip the loading screen"
      onSkip={() => setSkipped(true)}
    />
  );
}
