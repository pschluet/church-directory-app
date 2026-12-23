import type { ReactNode } from "react";

/**
 * What a row of share buttons drives: an event's (useEventShare in
 * GroupDetail) or a sign-up's (useSignupShare in GroupSignup).
 */
export interface ShareControls {
  flyerError: string | null;
  copyLink: () => void;
  openQr: () => void;
  printFlyer: () => void;
  qrModal: ReactNode;
}

function buttonClassFor(size: "sm" | "lg"): string {
  return size === "lg"
    ? "inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-4 py-2.5 font-bold text-ink shadow-sm transition hover:border-accent hover:text-primary"
    : "inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm font-bold text-accent transition hover:bg-accent-light/30";
}

function iconClassFor(size: "sm" | "lg"): string {
  return size === "lg" ? "h-5 w-5 fill-current" : "h-4 w-4 fill-current";
}

/**
 * "Copy link", saying "Copied" for a moment after, wherever a link is worth
 * sharing with words on the button (a group's settings).
 */
export function CopyLinkButton({
  copied,
  onClick,
  size = "sm",
}: {
  copied: boolean;
  onClick: () => void;
  size?: "sm" | "lg";
}) {
  return (
    <button type="button" className={buttonClassFor(size)} onClick={onClick}>
      <svg aria-hidden="true" viewBox="0 0 20 20" className={iconClassFor(size)}>
        <path d={LINK_ICON} />
      </svg>
      <span aria-live="polite">{copied ? "Copied" : "Copy link"}</span>
    </button>
  );
}

const LINK_ICON =
  "M11.3 3.7a3.8 3.8 0 0 1 5.4 5.4l-2.2 2.2a3.8 3.8 0 0 1-5.4 0 .8.8 0 0 1 1.1-1.1 2.2 2.2 0 0 0 3.2 0l2.2-2.2a2.2 2.2 0 0 0-3.2-3.2l-.9.9a.8.8 0 0 1-1.1-1.1l.9-.9Zm-2.2 5a2.2 2.2 0 0 0-3.2 0l-2.2 2.2a2.2 2.2 0 0 0 3.2 3.2l.9-.9a.8.8 0 1 1 1.1 1.1l-.9.9a3.8 3.8 0 0 1-5.4-5.4l2.2-2.2a3.8 3.8 0 0 1 5.4 0 .8.8 0 1 1-1.1 1.1Z";
const QR_ICON =
  "M3 3h6v6H3V3Zm1.6 1.6v2.8h2.8V4.6H4.6ZM11 3h6v6h-6V3Zm1.6 1.6v2.8h2.8V4.6h-2.8ZM3 11h6v6H3v-6Zm1.6 1.6v2.8h2.8v-2.8H4.6ZM11 11h2v2h-2v-2Zm2 2h2v2h-2v-2Zm2-2h2v2h-2v-2Zm0 4h2v2h-2v-2Zm-4 0h2v2h-2v-2Z";
const FLYER_ICON =
  "M5 2h7.6L16 5.4V17a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Zm1 1.6v12.8h8.4V6.2h-2.6a.8.8 0 0 1-.8-.8V3.6H6Zm1.6 6.2h4.8a.8.8 0 0 1 0 1.6H7.6a.8.8 0 0 1 0-1.6Zm0 3h4.8a.8.8 0 0 1 0 1.6H7.6a.8.8 0 0 1 0-1.6Z";

/**
 * Copy link, QR code and PDF flyer as three light-gold circles with white icons,
 * spread evenly across the width, no words -- the names are on each button for
 * screen readers and as a hover tooltip. Copying says so with the app's toast,
 * since there is no label left to change.
 *
 * `quiet` is the same three as plain grey icons, side by side, for a card whose
 * content should come first (a sign-up in the conversation).
 */
export function ShareButtons({
  share,
  size = "sm",
  quiet = false,
}: {
  share: ShareControls;
  size?: "sm" | "lg";
  quiet?: boolean;
}) {
  const buttonClass = `inline-flex ${
    size === "lg" ? "size-12" : "size-11"
  } items-center justify-center rounded-full transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
    quiet
      ? "text-ink-muted hover:bg-surface-muted hover:text-primary"
      : "bg-accent-bright text-white shadow-sm hover:brightness-90 active:brightness-85"
  }`;
  const iconClass = `${size === "lg" ? "size-6" : "size-5"} fill-current`;
  const buttons: { label: string; icon: string; onClick: () => void }[] = [
    { label: "Copy link", icon: LINK_ICON, onClick: share.copyLink },
    { label: "QR code", icon: QR_ICON, onClick: share.openQr },
    { label: "PDF flyer", icon: FLYER_ICON, onClick: share.printFlyer },
  ];
  return (
    <div className={quiet ? "" : "w-full"}>
      <div className={`flex flex-nowrap items-center ${quiet ? "" : "mt-1 justify-evenly"}`}>
        {buttons.map((b) => (
          <button
            key={b.label}
            type="button"
            aria-label={b.label}
            title={b.label}
            className={buttonClass}
            onClick={b.onClick}
          >
            <svg aria-hidden="true" viewBox="0 0 20 20" className={iconClass}>
              <path d={b.icon} />
            </svg>
          </button>
        ))}
      </div>
      {share.flyerError && (
        <p role="alert" className="mt-1 text-sm font-bold text-primary">
          {share.flyerError}
        </p>
      )}
      {share.qrModal}
    </div>
  );
}
