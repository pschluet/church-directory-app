import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uploadGroupImageAttachment, uploadPrayerRequestImage } from "../src/lib/api";
import type { Renditions } from "../src/lib/images";

vi.mock("aws-amplify/auth", () => ({ fetchAuthSession: async () => ({ tokens: undefined }) }));

/**
 * The presign-then-PUT uploads, with `fetch` standing in for both the API and
 * S3. What matters here is the JPEG copy for Friends list emails: asked for by
 * length when there is one, and PUT as JPEG whatever the other renditions are.
 */

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockImplementation(async (url: string) => {
    if (url.startsWith("/api/uploads/")) {
      return new Response(
        JSON.stringify({
          photoKey: "photos/o/group-post/p/01/",
          kind: "IMAGE",
          uploadUrls: {
            thumb: "/put/thumb",
            full: "/put/full",
            email: "/put/email",
          },
        }),
        { status: 200 }
      );
    }
    return new Response(null, { status: 200 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renditions(withEmail: boolean): Renditions {
  return {
    contentType: "image/webp",
    blobs: {
      thumb: new Blob(["t"]),
      full: new Blob(["ff"]),
      ...(withEmail ? { email: new Blob(["eee"]) } : {}),
    },
    size: { width: 800, height: 600 },
  };
}

function presignBody(): { renditions: Record<string, { contentLength: number }> } {
  const [, init] = fetchMock.mock.calls.find(([url]) => String(url).startsWith("/api/uploads/"))!;
  return JSON.parse((init as RequestInit).body as string);
}

function puts(): Record<string, string> {
  return Object.fromEntries(
    fetchMock.mock.calls
      .filter(([url]) => String(url).startsWith("/put/"))
      .map(([url, init]) => [
        String(url).slice("/put/".length),
        ((init as RequestInit).headers as Record<string, string>)["content-type"] ?? "",
      ])
  );
}

describe("uploading a picture with a JPEG copy", () => {
  it("asks for the copy and PUTs it as JPEG, beside the WebP renditions", async () => {
    await uploadGroupImageAttachment("fish.jpg", renditions(true));
    expect(presignBody().renditions).toEqual({
      thumb: { contentLength: 1 },
      full: { contentLength: 2 },
      email: { contentLength: 3 },
    });
    expect(puts()).toEqual({ thumb: "image/webp", full: "image/webp", email: "image/jpeg" });
  });

  it("does the same for a prayer request photo", async () => {
    await uploadPrayerRequestImage(renditions(true));
    expect(presignBody().renditions.email).toEqual({ contentLength: 3 });
    expect(puts().email).toBe("image/jpeg");
  });

  it("asks for no copy when none was made", async () => {
    await uploadGroupImageAttachment("fish.jpg", renditions(false));
    expect(presignBody().renditions.email).toBeUndefined();
    expect(Object.keys(puts()).sort()).toEqual(["full", "thumb"]);
  });
});
