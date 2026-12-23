import { describe, expect, it } from "vitest";
import { discussionMessagePath, messagePath } from "../src/lib/messageLinks";

describe("messagePath", () => {
  it("links a message of its own to the feed", () => {
    expect(messagePath("g1", { id: "p1", parentPostId: null })).toBe("/groups/g1?message=p1");
  });

  it("links a reply to its thread", () => {
    expect(messagePath("g1", { id: "r1", parentPostId: "p1" }, "MESSAGE")).toBe(
      "/groups/g1/threads/p1?message=r1"
    );
    // Not knowing what it hangs off is a thread too; the thread page sends an
    // event's reply on to the event.
    expect(messagePath("g1", { id: "r1", parentPostId: "p1" })).toBe(
      "/groups/g1/threads/p1?message=r1"
    );
  });

  it("links a reply to an event to the event's page", () => {
    expect(messagePath("g1", { id: "r1", parentPostId: "e1" }, "EVENT")).toBe(
      "/groups/g1/events/e1?message=r1"
    );
  });

  it("links a reply to a sign-up to the sign-up's page", () => {
    expect(messagePath("g1", { id: "r1", parentPostId: "s1" }, "SIGNUP")).toBe(
      "/groups/g1/signups/s1?message=r1"
    );
  });
});

describe("discussionMessagePath", () => {
  const top = { id: "p1", parentPostId: null };

  it("opens a top-level post on its own page", () => {
    expect(discussionMessagePath("g1", { ...top, kind: "MESSAGE" })).toBe("/groups/g1/threads/p1");
    expect(discussionMessagePath("g1", { ...top, kind: "EVENT" })).toBe("/groups/g1/events/p1");
    expect(discussionMessagePath("g1", { ...top, kind: "SIGNUP" })).toBe("/groups/g1/signups/p1");
  });

  it("names a reply on the page it hangs off", () => {
    const reply = { id: "r1", parentPostId: "e1", kind: "MESSAGE" } as const;
    expect(discussionMessagePath("g1", reply, "EVENT")).toBe("/groups/g1/events/e1?message=r1");
  });
});
