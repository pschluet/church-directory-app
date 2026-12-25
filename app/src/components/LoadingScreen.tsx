import { useEffect, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { createPortal } from "react-dom";
import type {
  LoadingScreenArtwork,
  LoadingScreenBackground,
  LoadingScreenDesign,
  LoadingScreenExit,
} from "@shared";
import { BethlehemArt, PaschaCrossArt, TheophanyArt } from "./loadingScreenArt";
import { useDismissable } from "./ui";

/** Every one dark enough for the white greeting. */
const BACKGROUNDS: Record<LoadingScreenBackground, string> = {
  NIGHT: "radial-gradient(circle at 50% 35%, #29467f, #0d1936 75%)",
  JORDAN: "radial-gradient(circle at 50% 40%, #2a78b0, #0f3f6b 80%)",
  RED: "radial-gradient(circle at 50% 40%, #b42d23, #5e120c 80%)",
  GOLD: "radial-gradient(circle at 50% 40%, #8f6420, #4a300a 80%)",
  GREEN: "radial-gradient(circle at 50% 40%, #2c6b48, #0f3020 80%)",
  PURPLE: "radial-gradient(circle at 50% 40%, #63388a, #2a1340 80%)",
  CHARCOAL: "radial-gradient(circle at 50% 40%, #4a4a4a, #1c1c1c 80%)",
};

/** The pictures drawn in the app; the other choices are an upload, or none. */
const DRAWN: Partial<Record<LoadingScreenArtwork, ReactNode>> = {
  CHRISTMAS: <BethlehemArt />,
  THEOPHANY: <TheophanyArt />,
  PASCHA: <PaschaCrossArt />,
};

const RIPPLES = [0, 1, 2, 3];

/** Scattered by arithmetic rather than at random, so a re-render moves nothing. */
const FLAKES = Array.from({ length: 36 }, (_, i) => {
  const duration = 6 + ((i * 11) % 6);
  // How far down each one starts. With `left`, the R2 low-discrepancy sequence:
  // evenly spread, where simpler multiples lined up in rows or diagonals.
  const progress = (i * 0.56984) % 1;
  return {
    left: `${(((i * 0.754878) % 1) * 100).toFixed(1)}%`,
    top: `${(progress * 100).toFixed(1)}%`,
    size: `${0.7 + ((i * 7) % 5) * 0.25}cqmin`,
    duration: `${duration}s`,
    delay: `${(-progress * duration).toFixed(2)}s`,
  };
});

/**
 * One loading screen, filling whatever box it is put in.
 *
 * The same component draws the gallery's thumbnails, the editor's preview and
 * the real thing, and sizes itself from its own box (`cqmin`, see theme.css),
 * so what an administrator approves is what members get.
 */
export function LoadingScreen({
  design,
  /** Holds it on its finished frame, for a page of thumbnails. */
  still = false,
}: {
  design: LoadingScreenDesign;
  still?: boolean;
}) {
  const { artwork, imageUrl, greeting, animation, background } = design;
  // By URL, so choosing another image gives the new one its own chance.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const image = artwork === "IMAGE" && imageUrl && imageUrl !== failedUrl ? imageUrl : null;
  const drawn = DRAWN[artwork];

  return (
    <div
      className="loading-screen"
      data-animation={animation}
      data-still={still || undefined}
      style={{ background: BACKGROUNDS[background] }}
    >
      {animation === "GLOW" && <span aria-hidden="true" className="loading-screen-glow" />}
      {animation === "RIPPLE" && (
        <div aria-hidden="true" className="loading-screen-ripples">
          {RIPPLES.map((i) => (
            // Resting at even steps when still; evenly spaced in time when not.
            <span key={i} style={{ scale: 0.35 + i * 0.3, animationDelay: `${-i * 1.5}s` }} />
          ))}
        </div>
      )}
      {animation === "SNOW" && (
        <div aria-hidden="true" className="loading-screen-snow">
          {FLAKES.map((flake) => (
            <span
              key={`${flake.left}-${flake.top}`}
              style={
                {
                  left: flake.left,
                  top: flake.top,
                  width: flake.size,
                  height: flake.size,
                  animationDuration: flake.duration,
                  animationDelay: flake.delay,
                } as CSSProperties
              }
            />
          ))}
        </div>
      )}
      <div className="loading-screen-content">
        {drawn && <div className="loading-screen-picture loading-screen-drawn">{drawn}</div>}
        {image && (
          <img
            src={image}
            alt=""
            className="loading-screen-picture loading-screen-image"
            onError={() => setFailedUrl(image)}
          />
        )}
        {greeting && <p className="loading-screen-greeting">{greeting}</p>}
        {!drawn && !image && !greeting && <span className="loading-screen-spinner" />}
      </div>
    </div>
  );
}

/** Over everything, dialogs included. A tap anywhere calls `onSkip`. */
export function FullScreenLoadingScreen({
  design,
  leaving = false,
  exit = "NONE",
  exitMs = 0,
  skipLabel,
  onSkip,
}: {
  design: LoadingScreenDesign;
  /** On its way out, and already letting taps through to what is underneath. */
  leaving?: boolean;
  /** How it goes (see theme.css), and how long that takes. */
  exit?: LoadingScreenExit;
  exitMs?: number;
  skipLabel: string;
  onSkip: () => void;
}) {
  return createPortal(
    <div
      className="loading-overlay fixed inset-0 z-[70]"
      data-leaving={leaving ? exit : undefined}
      style={{ animationDuration: `${exitMs}ms` }}
    >
      <div role="status" className="h-full">
        <LoadingScreen design={design} />
      </div>
      <button
        type="button"
        aria-label={skipLabel}
        className="absolute inset-0 h-full w-full cursor-default"
        onClick={onSkip}
      />
    </div>,
    document.body
  );
}

/** The editor's "Full-screen preview": stays until dismissed. */
export function LoadingScreenPreview({
  design,
  onClose,
}: {
  design: LoadingScreenDesign;
  onClose: () => void;
}) {
  useDismissable(onClose);
  const [hint, setHint] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setHint(true), 1500);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <>
      <FullScreenLoadingScreen design={design} skipLabel="Close preview" onSkip={onClose} />
      {hint &&
        createPortal(
          <p className="pointer-events-none fixed inset-x-0 bottom-[max(1.5rem,env(safe-area-inset-bottom))] z-[71] text-center text-sm text-white/80">
            Tap anywhere to close
          </p>,
          document.body
        )}
    </>
  );
}
