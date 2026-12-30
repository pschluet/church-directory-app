import { describe, expect, it } from "vitest";
import { inAppPath } from "../src/lib/appLinks";

const here = window.location.origin;

describe("inAppPath", () => {
  it.each(["/", "/groups/g1/threads/p1?message=p2#x", "/e/token", "/helpers"])(
    "keeps %s in the app",
    (path) => expect(inAppPath(here + path)).toBe(path)
  );

  it.each([
    "https://example.org/groups/g1",
    `${here}.example.org/groups/g1`,
    "mailto:someone@example.org",
    "https://",
    `${here}/api/me`,
    `${here}/photos/o/person/p/thumb`,
    `${here}/help-media/ios`,
    `${here}/help`,
    `${here}/unsubscribe?token=t`,
    `${here}/favicon.svg`,
    `${here}//example/groups`,
  ])("leaves %s to the browser", (href) => expect(inAppPath(href)).toBeNull());
});
