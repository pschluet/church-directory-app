import { describe, expect, it } from "vitest";
import { activeTab, conversationParent } from "../src/lib/tabs";

describe("activeTab", () => {
  it.each([
    ["/", "groups"],
    ["/groups", "groups"],
    ["/groups/g1/events/p1", "groups"],
    ["/directory", "directory"],
    ["/people/p1", "directory"],
    ["/map", "directory"],
    ["/prayer-requests", "prayer"],
    ["/me", "menu"],
    ["/admin/church", "menu"],
    // Only looks like "/groups".
    ["/groupshots", "menu"],
  ])("%s is under %s", (path, tab) => expect(activeTab(path)).toBe(tab));
});

describe("conversationParent", () => {
  it.each([
    ["/groups/g1", "/groups"],
    ["/groups/g1/", "/groups"],
    ["/groups/g1/messages", "/groups"],
    ["/groups/g1/threads/p1", "/groups/g1"],
    ["/groups", null],
    ["/groups/g1/files", null],
    ["/groups/g1/events/p1", null],
    ["/people/p1", null],
  ])("from %s back is %s", (path, parent) => expect(conversationParent(path)).toBe(parent));
});
