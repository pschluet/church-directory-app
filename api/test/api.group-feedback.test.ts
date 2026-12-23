import { afterAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { closePool, db as realDb } from "../src/db";
import { closeDatabase, resetTables, testDb } from "./helpers/testDb";
import { client } from "./helpers/request";
import { createOrganization, createUser, type CreatedUser } from "./helpers/fixtures";

/**
 * Feedback channels: what a super admin's 👀 sends to Claude, what it must
 * not, and who can tell. Only the call to Claude is faked.
 */

const start = vi.fn();
vi.mock("../src/services/claude-routine", async () => ({
  ...(await vi.importActual<typeof import("../src/services/claude-routine")>(
    "../src/services/claude-routine"
  )),
  startClaudeRoutine: (text: string) => start(text),
  isClaudeRoutineConfigured: () => true,
}));

const hasDb = inject("hasDatabase");

describe.skipIf(!hasDb)("feedback channels", () => {
  const db = () => testDb();
  const as = (u: CreatedUser) => client(db(), { sub: u.cognitoSub, email: u.email });

  let superAdmin: CreatedUser;
  let parishAdmin: CreatedUser;
  let groupAdmin: CreatedUser;
  let member: CreatedUser;
  let groupId: string;

  beforeEach(async () => {
    start.mockReset();
    let n = 0;
    start.mockImplementation(async () => {
      n += 1;
      return { ok: true, sessionId: `s${n}`, sessionUrl: `https://claude.ai/code/s${n}` };
    });
    await resetTables();
    const organizationId = await createOrganization(db());
    const user = (firstName: string, lastName: string, role: "USER" | "ADMIN" | "SUPER_ADMIN") =>
      createUser(db(), { organizationId, firstName, lastName, role });
    superAdmin = await user("Sue", "Peradmin", "SUPER_ADMIN");
    parishAdmin = await user("Ada", "Admin", "ADMIN");
    groupAdmin = await user("Cara", "Creator", "USER");
    member = await user("Mo", "Member", "USER");
    const res = await as(groupAdmin).call("POST", "/api/groups", {
      title: "App feedback",
      visibility: "PUBLIC",
    });
    groupId = res.body.id;
    for (const u of [superAdmin, parishAdmin, member]) {
      const added = await as(groupAdmin).call("POST", `/api/groups/${groupId}/members`, {
        personId: u.personId,
      });
      expect(added.status).toBeLessThan(300);
    }
  });
  afterAll(async () => {
    await closePool();
    await closeDatabase();
  });

  const enable = async (enabled = true) => {
    const res = await as(superAdmin).call("POST", `/api/groups/${groupId}/feedback-channel`, {
      enabled,
    });
    expect(res.status).toBe(200);
  };
  const post = async (u: CreatedUser, body: string, extra: object = {}): Promise<string> => {
    const res = await as(u).call("POST", `/api/groups/${groupId}/posts`, { body, ...extra });
    expect(res.status).toBe(201);
    return res.body.id;
  };
  const react = (u: CreatedUser, postId: string, emoji = "👀", method = "PUT") =>
    as(u).call(
      method,
      `/api/groups/${groupId}/posts/${postId}/reactions/${encodeURIComponent(emoji)}`
    );
  const sessions = async (postId: string) =>
    (await as(superAdmin).call("GET", `/api/groups/${groupId}/posts/${postId}/feedback-sessions`))
      .body.sessions;

  it("is a super admin's to set and to see", async () => {
    for (const u of [parishAdmin, groupAdmin, member]) {
      const res = await as(u).call("POST", `/api/groups/${groupId}/feedback-channel`, {
        enabled: true,
      });
      expect(res.status).toBe(403);
    }
    await enable();
    const seen = async (u: CreatedUser) =>
      (await as(u).call("GET", `/api/groups/${groupId}`)).body.feedbackChannel;
    expect(await seen(superAdmin)).toEqual({ since: expect.any(String), configured: true });
    for (const u of [parishAdmin, groupAdmin, member]) expect(await seen(u)).toBeNull();
    await enable(false);
    expect((await seen(superAdmin)).since).toBeNull();
  });

  it("sends the whole thread, naming nobody, and links the session for super admins only", async () => {
    await enable();
    const root = await post(member, "The **map** is blank");
    await post(groupAdmin, "Same here, @Mo Member", {
      parentPostId: root,
      mentionedAppUserIds: [member.appUserId],
    });
    const gone = await post(member, "Never mind this", { parentPostId: root });
    await as(member).call("DELETE", `/api/groups/${groupId}/posts/${gone}`);
    const last = await post(member, "On my phone", { parentPostId: root });

    expect((await react(superAdmin, last)).status).toBe(200);
    expect(start).toHaveBeenCalledTimes(1);
    const text = start.mock.calls[0]![0] as string;
    // The link is to the message reacted to, and ours rather than part of the feedback.
    const [ours] = text.split("--- BEGIN FEEDBACK ---");
    expect(ours).toMatch(
      new RegExp(`"Feedback: \\S*/groups/${groupId}/threads/${root}\\?message=${last}"`)
    );
    expect(text).toMatch(
      /Person 1 \([^)]+\):\nThe map is blank\n\nPerson 2 \([^)]+\):\nSame here, @Person 1\n\nPerson 1 \([^)]+\):\nOn my phone/
    );
    expect(text).not.toContain("Never mind this");
    for (const name of ["Mo", "Cara", "Creator"]) expect(text).not.toContain(name);

    expect(await sessions(root)).toEqual([
      expect.objectContaining({ status: "STARTED", sessionUrl: "https://claude.ai/code/s1" }),
    ]);
    for (const u of [parishAdmin, groupAdmin, member]) {
      const client = as(u);
      const direct = await client.call(
        "GET",
        `/api/groups/${groupId}/posts/${root}/feedback-sessions`
      );
      expect(direct.status).toBe(403);
      for (const path of ["", "/posts", `/posts/${root}`, `/posts/${root}/replies`]) {
        const res = await client.call("GET", `/api/groups/${groupId}${path}`);
        expect(JSON.stringify(res.body)).not.toContain("claude.ai");
      }
    }
  });

  it("adds no reply, unread post or notification", async () => {
    await enable();
    const root = await post(member, "The map is blank");
    const state = async () => ({
      replies: (await as(member).call("GET", `/api/groups/${groupId}/posts/${root}`)).body
        .replyCount,
      unread: (await as(member).call("GET", `/api/groups/${groupId}`)).body.unreadCount,
      notifications: (await db().query("select count(*)::int as n from notifications")).rows,
    });
    const before = await state();
    await react(superAdmin, root);
    expect(start).toHaveBeenCalledTimes(1);
    expect(await state()).toEqual(before);
  });

  it("ignores anyone else, any other emoji, and any other group", async () => {
    const outside = await post(member, "Before it was a channel");
    await react(superAdmin, outside);
    await enable();
    const root = await post(member, "The map is blank");
    for (const u of [parishAdmin, groupAdmin, member]) {
      expect((await react(u, root)).status).toBe(200);
    }
    await react(superAdmin, root, "👍");
    expect(start).not.toHaveBeenCalled();
  });

  it("ignores a thread older than the channel, even when the reply is new", async () => {
    const old = await post(member, "Written before");
    await enable();
    const reply = await post(member, "Written after", { parentPostId: old });
    await react(superAdmin, reply);
    await react(superAdmin, old);
    expect(start).not.toHaveBeenCalled();

    // Off and on again starts the clock over; on while on does not.
    const mid = await post(member, "During the first spell");
    await enable();
    await react(superAdmin, mid);
    expect(start).toHaveBeenCalledTimes(1);
    const late = await post(member, "Also during it");
    await enable(false);
    await enable();
    await react(superAdmin, late);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("does not send an event", async () => {
    await enable();
    const res = await as(member).call("POST", `/api/groups/${groupId}/posts`, {
      kind: "EVENT",
      event: { eventTitle: "Potluck", eventDate: "2030-01-01" },
    });
    await react(superAdmin, res.body.id);
    expect(start).not.toHaveBeenCalled();
  });

  it("sends a thread once until there is something newer", async () => {
    await enable();
    const root = await post(member, "The map is blank");
    const first = await post(member, "On my phone", { parentPostId: root });
    await react(superAdmin, first);
    // Repeated, taken back and re-added, and on an older message in the thread.
    await react(superAdmin, first);
    await react(superAdmin, first, "👀", "DELETE");
    await react(superAdmin, first);
    await react(superAdmin, root);
    expect(start).toHaveBeenCalledTimes(1);

    const second = await post(member, "And my laptop", { parentPostId: root });
    await react(superAdmin, second);
    expect(start).toHaveBeenCalledTimes(2);
    expect(start.mock.calls[1]![0]).toContain("The map is blank");
    expect(await sessions(root)).toHaveLength(2);
  });

  it("starts one session when two super admins react at once", async () => {
    await enable();
    const other = await createUser(db(), {
      organizationId: (await db().query<{ id: string }>("select id from organizations")).rows[0]!
        .id,
      role: "SUPER_ADMIN",
    });
    await as(groupAdmin).call("POST", `/api/groups/${groupId}/members`, {
      personId: other.personId,
    });
    const root = await post(member, "The map is blank");
    // The app's own handle: testDb's transactions are not real ones, and it is
    // the lock taken inside one that this is about.
    const both = await Promise.all(
      [superAdmin, other].map((u) =>
        client(realDb, { sub: u.cognitoSub, email: u.email }).call(
          "PUT",
          `/api/groups/${groupId}/posts/${root}/reactions/${encodeURIComponent("👀")}`
        )
      )
    );
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("keeps the reaction when Claude fails, says why, and can be retried", async () => {
    await enable();
    const root = await post(member, "The map is blank");
    start.mockResolvedValueOnce({ ok: false, reason: "rejected" });
    const res = await react(superAdmin, root);
    expect(res.status).toBe(200);
    expect(res.body.reactions[0].emoji).toBe("👀");
    expect(await sessions(root)).toEqual([
      expect.objectContaining({ status: "FAILED", error: "rejected", sessionUrl: null }),
    ]);

    await react(superAdmin, root, "👀", "DELETE");
    await react(superAdmin, root);
    expect((await sessions(root)).map((s: { status: string }) => s.status)).toEqual([
      "FAILED",
      "STARTED",
    ]);
  });

  it("takes a send that died for a failure, after a minute", async () => {
    await enable();
    const root = await post(member, "The map is blank");
    await db().query(
      `insert into group_feedback_sessions
         (group_id, root_post_id, trigger_post_id, covered_through, created_at)
       values ($1, $2, $2, now() + interval '1 minute', now())`,
      [groupId, root]
    );
    await react(superAdmin, root);
    expect(start).not.toHaveBeenCalled();
    expect((await sessions(root))[0].status).toBe("PENDING");

    await db().query(
      "update group_feedback_sessions set created_at = now() - interval '2 minutes'"
    );
    expect((await sessions(root))[0]).toMatchObject({ status: "FAILED", error: "unknown" });
    await react(superAdmin, root, "👀", "DELETE");
    await react(superAdmin, root);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("links the audit entry to the message, for as long as it is there", async () => {
    await enable();
    const root = await post(member, "The map is blank");
    await react(superAdmin, root);
    const reply = await post(member, "Still blank", { parentPostId: root });
    await react(superAdmin, reply);

    const targets = async () =>
      (await as(parishAdmin).call("GET", "/api/audit?action=group.sendFeedback")).body.entries.map(
        (e: { entityId: string; target: object }) => [e.entityId, e.target]
      );
    const label = { label: "App feedback", missing: false };
    expect(await targets()).toEqual([
      [reply, { ...label, path: `/groups/${groupId}/threads/${root}?message=${reply}` }],
      [root, { ...label, path: `/groups/${groupId}/threads/${root}` }],
    ]);

    await as(member).call("DELETE", `/api/groups/${groupId}/posts/${reply}`);
    expect((await targets())[0]).toEqual([reply, { ...label, path: null }]);
  });

  it("leaves the session link and the thread out of the audit log", async () => {
    await enable();
    await react(superAdmin, await post(member, "The map is blank"));
    const { rows } = await db().query<{ action: string; changes: unknown }>(
      "select action, changes from audit_log where action in ('group.setFeedbackChannel', 'group.sendFeedback') order by created_at"
    );
    expect(rows).toEqual([
      { action: "group.setFeedbackChannel", changes: { enabled: true } },
      { action: "group.sendFeedback", changes: { outcome: "STARTED" } },
    ]);
  });

  it("keeps the opening message and the newest replies of a thread that is too long", async () => {
    const { buildFeedbackText } = await import("../src/services/group-feedback");
    const row = (i: number) => ({
      author_person_id: "p",
      created_at: new Date(i * 1000),
      deleted_at: null,
      body: `message-${i}. ${"x".repeat(5000)}`,
      mentions: [],
      attachments: i === 0 ? [{ kind: "IMAGE" }] : [],
    });
    const text = buildFeedbackText(Array.from({ length: 30 }, (_, i) => row(i)) as never, "/t");
    expect(text.length).toBeLessThanOrEqual(65_536);
    expect(text).toContain("message-0.");
    expect(text).toContain("[photo attached, not included]");
    expect(text).toContain("left out");
    expect(text).not.toContain("message-1.");
    expect(text).toContain("message-29.");
    expect(text.endsWith("--- END FEEDBACK ---")).toBe(true);
  });
});
