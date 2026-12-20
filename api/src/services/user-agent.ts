/**
 * A short, human name for the device behind a stored user agent -- "Chrome on
 * Windows", "iPhone" -- for an administrator looking at which of somebody's
 * devices have push switched on. A hint, not an identification: user agents
 * are frozen and spoofable, so this only has to be right for the browsers
 * that can actually hold a push subscription.
 *
 * Hand-rolled rather than a parsing library: the question is narrow, and the
 * answers it needs fit in a few patterns.
 */
export function describeUserAgent(userAgent: string | null): string {
  if (!userAgent) return "Unknown device";
  const ua = userAgent;

  /*
   * On iPhone and iPad, push only reaches the directory once it is on the home
   * screen, and every browser there is Safari underneath -- so the browser
   * says nothing useful and the device is the whole answer.
   */
  if (/\biPhone\b|\biPod\b/.test(ua)) return "iPhone";
  if (/\biPad\b/.test(ua)) return "iPad";

  const os = /\bAndroid\b/.test(ua)
    ? "Android"
    : /\bCrOS\b/.test(ua)
      ? "ChromeOS"
      : /\bWindows\b/.test(ua)
        ? "Windows"
        : /\bMacintosh\b/.test(ua)
          ? "Mac"
          : /\bLinux\b/.test(ua)
            ? "Linux"
            : null;

  // Order matters: Edge, Opera and Samsung Internet all also say "Chrome",
  // and Chrome also says "Safari".
  const browser = /\bEdg(?:e|A)?\//.test(ua)
    ? "Edge"
    : /\bOPR\//.test(ua)
      ? "Opera"
      : /\bSamsungBrowser\//.test(ua)
        ? "Samsung Internet"
        : /\bFirefox\//.test(ua)
          ? "Firefox"
          : /\bChrome\//.test(ua)
            ? "Chrome"
            : /\bSafari\//.test(ua)
              ? "Safari"
              : null;

  /*
   * An iPad asks for the desktop site by default, so its home-screen app
   * reports itself as Safari on a Mac and cannot be told apart from one.
   */
  if (browser === "Safari" && os === "Mac") return "Safari on Mac or iPad";
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? "Unknown device";
}
