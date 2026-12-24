// @vitest-environment node
//
// Overrides the jsdom default in vitest.config.ts: this file reads the build
// output off disk and touches no DOM, and under jsdom `import.meta.url` is an
// http URL that node:fs will not take.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * Assertions about the built service worker, not about any module in src/.
 *
 * The risk this covers is entirely in the build output: a plausible-looking
 * cache route added to app/src/sw.ts would put the parish's phone numbers,
 * addresses and everyone's face into the Cache API on disk, which is the
 * exposure lib/queryClient.ts refuses a localStorage persister to avoid.
 * Nothing in the app would look different, and no existing test would fail.
 *
 * The worker is hand-written now (`strategies: "injectManifest"`), which it had
 * to become to host a `push` listener -- so these assertions cover more than
 * they used to: the precache and navigation behaviour Workbox used to generate
 * is now code somebody could edit, and the push handlers are code somebody
 * could break.
 *
 * A jsdom test could not see it: jsdom has neither `caches` nor
 * `navigator.serviceWorker`, so it would only ever assert against its own
 * mocks. So this reads dist/sw.js, and needs `npm run build:app` to have run --
 * CI builds before it tests for this reason. Locally it skips instead, the way
 * the API suites skip when Postgres is not up, so `npm test` still works.
 */
const SW = new URL("../dist/sw.js", import.meta.url);
const MANIFEST = new URL("../dist/manifest.webmanifest", import.meta.url);
const built = existsSync(SW);

if (!built) {
  console.warn(
    "app/dist/sw.js is missing — run `npm run build:app`; service worker tests will skip."
  );
}

describe.skipIf(!built)("the built service worker", () => {
  const sw = readFileSync(SW, "utf8");
  /*
   * The manifest entries, however the bundler happened to write them: quoted
   * (`"url":"index.html"`) under injectManifest, unquoted (`url:"index.html"`)
   * under the generateSW build this replaced. Matching both because a regex
   * that silently stops matching turns every assertion below into a check on
   * an empty array -- which is exactly what happened when the strategy
   * changed, and why the first case here asserts the list is not empty.
   */
  const precached = [...sw.matchAll(/"?url"?:"([^"]+)"/g)].flatMap(([, url]) => (url ? [url] : []));

  it("never precaches the API or anyone's photo", () => {
    expect(precached).not.toHaveLength(0);
    const personal = precached.filter(
      (url) =>
        url.startsWith("api/") ||
        url.startsWith("/api/") ||
        url.startsWith("photos/") ||
        url.startsWith("/photos/")
    );
    expect(personal).toEqual([]);
  });

  it("has no route that would cache the API or photos at runtime", () => {
    /*
     * The two prefixes may appear only in the navigation denylist. Strip that
     * and nothing should be left matching them: any other mention means
     * something is routing them, a `runtimeCaching` entry most likely, and a
     * cached /api/me would keep serving a CloudFront photo cookie long after
     * the real one expired.
     *
     * The precached asset URLs go too: their names carry a random content hash,
     * which sooner or later spells "api". The case above checks those URLs.
     */
    const denylist = String.raw`denylist:[/^\/api\//,/^\/photos\//,/^\/help-media\//]`;
    expect(sw).toContain(denylist);
    const rest = sw.replace(denylist, "").replace(/"?url"?:"assets\/[^"/]+"/g, "");
    expect(rest).not.toMatch(/api/);
    expect(rest).not.toMatch(/photos/);
  });

  it("precaches the shell, so a config change cannot silently cache nothing", () => {
    expect(precached).toContain("index.html");
    expect(precached.some((url) => /^assets\/index-.+\.js$/.test(url))).toBe(true);
    expect(precached.some((url) => /^assets\/index-.+\.css$/.test(url))).toBe(true);
  });

  it("precaches woff2 but not the woff duplicates nobody requests", () => {
    // @fontsource ships both formats for every face; precaching the pair costs
    // 96KB of downloads that no browser able to run this app would make.
    expect(precached.some((url) => url.endsWith(".woff2"))).toBe(true);
    expect(precached.filter((url) => url.endsWith(".woff"))).toEqual([]);
  });

  /*
   * The push half. These are string checks on a minified bundle, which is
   * coarse -- but the alternative is no coverage at all, since a service worker
   * cannot be instantiated under jsdom (no `ServiceWorkerGlobalScope`, no
   * `registration`), and the failure mode being guarded against is blunt: a
   * listener that did not survive the build at all.
   */
  it("listens for pushes and for taps on them", () => {
    // Quote-agnostic: the bundler emits backticks, and which quote character a
    // minifier happens to pick is not what these cases are about.
    expect(sw).toMatch(/addEventListener\((["'`])push\1/);
    expect(sw).toMatch(/addEventListener\((["'`])notificationclick\1/);
    expect(sw).toContain("showNotification");
  });

  it("nudges open tabs, which is the app's only live update", () => {
    /*
     * Nothing polls, so this message is the only thing that refreshes the bell
     * or the page without the member asking. It has to survive the build, and
     * it has to reach pages this worker does not yet control -- the first
     * install being the case that breaks without `includeUncontrolled`.
     */
    expect(sw).toContain("prayer-requests-changed");
    expect(sw).toContain("matchAll");
    expect(sw).toContain("includeUncontrolled");
    expect(sw).toContain("postMessage");
  });

  it("puts the unread count on the home-screen icon", () => {
    /*
     * iOS shows a number on an installed web app's icon only through the
     * Badging API; a notification arriving never does it on its own. The count
     * comes in the payload, and a 0 has to clear the badge rather than leave a
     * stale one.
     */
    expect(sw).toContain("badgeCount");
    expect(sw).toContain("setAppBadge");
    expect(sw).toContain("clearAppBadge");
  });

  it("never falls back to naming the app in the title", () => {
    /*
     * iOS renders the bold line as "{title} from {app name}", so a fallback of
     * "Parish Directory" showed the name twice. Asserted against the built
     * worker because the fallback is only reached by a malformed payload --
     * nothing else exercises it, and the symptom only appears on a phone.
     */
    expect(sw).not.toContain("Parish Directory");
  });

  it("takes its notification tag from the payload", () => {
    // So a request waiting for review can replace the previous review
    // notification without displacing a posted one.
    expect(sw).toMatch(/tag:\s*\w+\.tag/);
  });

  it("collapses prayer request notifications onto one tag rather than stacking them", () => {
    // The requirement is a single notification saying how many are new. Without
    // a fixed tag, three approvals leave three notifications each saying one.
    expect(sw).toContain("prayer-requests");
    expect(sw).toMatch(/renotify/);
  });

  it("keeps the app shell available offline", () => {
    // createHandlerBoundToURL throws at install time if index.html is not in
    // the precache, so this pairs with the manifest assertions above.
    expect(sw).toContain("index.html");
  });

  it("takes over immediately, since standalone display has no reload button", () => {
    // registerType: "autoUpdate". A worker that waited for every tab to close
    // is one some installed copies would never get past.
    expect(sw).toMatch(/skipWaiting/);
    expect(sw).toMatch(/clientsClaim|claim\(\)/);
  });

  it("is installable: standalone, scoped to the whole app, with a maskable icon", () => {
    const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
    expect(manifest.display).toBe("standalone");
    expect(manifest.scope).toBe("/");
    expect(manifest.start_url).toBe("/");
    // Never "portrait": Android enforces a manifest orientation lock on an
    // installed app, so a tablet would refuse to rotate. iOS ignores the
    // field, so this cannot be caught by testing on an iPhone.
    expect(manifest.orientation).toBe("any");
    // Android masks every icon; without a maskable one it crops whatever it
    // is given, which for an edge-to-edge cross means clipping the bars.
    expect(manifest.icons.some((icon: { purpose?: string }) => icon.purpose === "maskable")).toBe(
      true
    );
  });
});
