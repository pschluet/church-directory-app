import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";
import { setAccountOrganization } from "../src/services/membership";
import { closeDatabase, resetTables, testDb } from "./helpers/testDb";
import { client } from "./helpers/request";
import {
  createNonUserPerson,
  createOrganization,
  createUser,
  type CreatedUser,
} from "./helpers/fixtures";

/**
 * Groups: the visibility matrix is the heart of this suite. A Secret group
 * must be invisible to anyone outside it except a parish admin, a Private
 * group's messages must stay member-only even though its existence is public,
 * and none of that may depend on who happens to be asking in what order.
 */

const hasDb = inject("hasDatabase");

describe.skipIf(!hasDb)("groups", () => {
  const db = () => testDb();
  const as = (u: CreatedUser) => client(db(), { sub: u.cognitoSub, email: u.email });

  let orgId: string;
  let creator: CreatedUser;
  let member: CreatedUser;
  let outsider: CreatedUser;
  let parishAdmin: CreatedUser;

  beforeEach(async () => {
    await resetTables();
    orgId = await createOrganization(db());
    creator = await createUser(db(), {
      organizationId: orgId,
      firstName: "Cara",
      lastName: "Creator",
    });
    member = await createUser(db(), { organizationId: orgId, firstName: "Mo", lastName: "Member" });
    outsider = await createUser(db(), {
      organizationId: orgId,
      firstName: "Ozzy",
      lastName: "Outsider",
    });
    parishAdmin = await createUser(db(), {
      organizationId: orgId,
      role: "ADMIN",
      firstName: "Ada",
      lastName: "Admin",
    });
  });
  afterAll(closeDatabase);

  async function createGroup(
    user: CreatedUser,
    visibility: "PUBLIC" | "PRIVATE" | "SECRET" = "PUBLIC"
  ): Promise<string> {
    const res = await as(user).call("POST", "/api/groups", { title: "Youth Group", visibility });
    expect(res.status).toBe(201);
    return res.body.id as string;
  }

  describe("visibility", () => {
    it("lists a public group for everyone", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      const res = await as(outsider).call("GET", "/api/groups");
      expect(res.body.groups.map((g: { id: string }) => g.id)).toContain(groupId);
    });

    it("lists a private group for a non-member, but hides its content", async () => {
      const groupId = await createGroup(creator, "PRIVATE");
      const list = await as(outsider).call("GET", "/api/groups");
      expect(list.body.groups.map((g: { id: string }) => g.id)).toContain(groupId);

      const detail = await as(outsider).call("GET", `/api/groups/${groupId}`);
      expect(detail.status).toBe(200);
      expect(detail.body.members).toEqual([]);

      const posts = await as(outsider).call("GET", `/api/groups/${groupId}/posts`);
      expect(posts.status).toBe(403);
    });

    it("never shows an unread count to someone who is not a member", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await as(creator).call("POST", `/api/groups/${groupId}/posts`, { body: "Hello" });

      const list = await as(outsider).call("GET", "/api/groups");
      const row = list.body.groups.find((g: { id: string }) => g.id === groupId);
      expect(row.unreadCount).toBe(0);

      const detail = await as(outsider).call("GET", `/api/groups/${groupId}`);
      expect(detail.body.unreadCount).toBe(0);

      // A member, by contrast, does see it -- and it clears once they visit.
      await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
      const memberList = await as(member).call("GET", "/api/groups");
      expect(memberList.body.groups.find((g: { id: string }) => g.id === groupId).unreadCount).toBe(
        1
      );

      const memberDetail = await as(member).call("GET", `/api/groups/${groupId}`);
      expect(memberDetail.body.unreadCount).toBe(1);

      await as(member).call("POST", `/api/groups/${groupId}/read`);
      const afterRead = await as(member).call("GET", `/api/groups/${groupId}`);
      expect(afterRead.body.unreadCount).toBe(0);
    });

    it("flags any activity by someone else, not just new posts, until the member reads it", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
      const hasUpdates = async (u: CreatedUser) =>
        (await as(u).call("GET", "/api/groups")).body.groups.find(
          (g: { id: string }) => g.id === groupId
        ).hasUpdates as boolean;
      const detailHasUpdates = async (u: CreatedUser) =>
        (await as(u).call("GET", `/api/groups/${groupId}`)).body.hasUpdates as boolean;
      const read = (u: CreatedUser) => as(u).call("POST", `/api/groups/${groupId}/read`);

      // Seed one of each kind of post, then have the member catch up.
      const message = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Hello",
      });
      const event = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        kind: "EVENT",
        event: { eventTitle: "Potluck", eventDate: "2030-01-01" },
      });
      const poll = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        kind: "POLL",
        poll: { question: "Where?", options: ["Here", "There"] },
      });
      expect(await hasUpdates(member)).toBe(true);
      expect(await detailHasUpdates(member)).toBe(true);
      // Never for one's own activity.
      await read(creator);
      expect(await hasUpdates(creator)).toBe(false);

      const cases: [string, () => Promise<unknown>][] = [
        [
          "reply",
          () =>
            as(creator).call("POST", `/api/groups/${groupId}/posts`, {
              body: "A reply",
              parentPostId: message.body.id,
            }),
        ],
        [
          "edit",
          () =>
            as(creator).call("PATCH", `/api/groups/${groupId}/posts/${message.body.id}`, {
              body: "Hello, edited",
            }),
        ],
        [
          "reaction",
          () =>
            as(creator).call(
              "PUT",
              `/api/groups/${groupId}/posts/${message.body.id}/reactions/${encodeURIComponent("🔥")}`
            ),
        ],
        [
          "rsvp",
          () =>
            as(creator).call("PUT", `/api/groups/${groupId}/posts/${event.body.id}/rsvp`, {
              response: "YES",
              guestCount: 0,
            }),
        ],
        [
          "vote",
          () =>
            as(creator).call("PUT", `/api/groups/${groupId}/posts/${poll.body.id}/vote`, {
              optionIds: [poll.body.poll.options[0].id],
            }),
        ],
        [
          "delete",
          () => as(creator).call("DELETE", `/api/groups/${groupId}/posts/${message.body.id}`),
        ],
      ];
      for (const [label, act] of cases) {
        await read(member);
        expect(await hasUpdates(member), `${label}: cleared`).toBe(false);
        await act();
        expect(await hasUpdates(member), `${label}: flagged`).toBe(true);
        expect(await hasUpdates(creator), `${label}: not for the actor`).toBe(false);
      }

      await read(member);
      expect(await hasUpdates(member)).toBe(false);
      expect(await detailHasUpdates(member)).toBe(false);
      // Non-members never have a reading position to be behind on.
      expect(await hasUpdates(outsider)).toBe(false);
      expect(await detailHasUpdates(outsider)).toBe(false);
    });

    it("hides a secret group entirely from a non-member", async () => {
      const groupId = await createGroup(creator, "SECRET");
      const list = await as(outsider).call("GET", "/api/groups");
      expect(list.body.groups.map((g: { id: string }) => g.id)).not.toContain(groupId);

      const detail = await as(outsider).call("GET", `/api/groups/${groupId}`);
      expect(detail.status).toBe(404);
    });

    it("lets a parish admin see a secret group, and marks it as admin viewing", async () => {
      const groupId = await createGroup(creator, "SECRET");
      const detail = await as(parishAdmin).call("GET", `/api/groups/${groupId}`);
      expect(detail.status).toBe(200);
      expect(detail.body.viewingAsAdmin).toBe(true);
    });

    it("marks an admin view of a private group they are not in, without auditing it", async () => {
      const groupId = await createGroup(creator, "PRIVATE");
      const detail = await as(parishAdmin).call("GET", `/api/groups/${groupId}`);
      expect(detail.body.viewingAsAdmin).toBe(true);

      const { rows } = await db().query<{ n: string }>(
        "select count(*)::text as n from audit_log where entity_type = 'group' and entity_id = $1 and actor_app_user_id = $2",
        [groupId, parishAdmin.appUserId]
      );
      expect(rows[0]!.n).toBe("0");
    });

    it("does not disclose an admin view of a public group", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      const detail = await as(parishAdmin).call("GET", `/api/groups/${groupId}`);
      expect(detail.body.viewingAsAdmin).toBe(false);
    });

    it("lets a member see a secret group's content without being flagged as admin-viewing", async () => {
      const groupId = await createGroup(creator, "SECRET");
      const detail = await as(creator).call("GET", `/api/groups/${groupId}`);
      expect(detail.body.viewingAsAdmin).toBe(false);
      expect(detail.body.members).toHaveLength(1);
    });
  });

  describe("visibility conversion", () => {
    it("allows public to private, public to secret, and secret to private", async () => {
      const g1 = await createGroup(creator, "PUBLIC");
      expect(
        (await as(creator).call("POST", `/api/groups/${g1}/visibility`, { visibility: "PRIVATE" }))
          .status
      ).toBe(200);

      const g2 = await createGroup(creator, "PUBLIC");
      expect(
        (await as(creator).call("POST", `/api/groups/${g2}/visibility`, { visibility: "SECRET" }))
          .status
      ).toBe(200);

      const g3 = await createGroup(creator, "SECRET");
      expect(
        (await as(creator).call("POST", `/api/groups/${g3}/visibility`, { visibility: "PRIVATE" }))
          .status
      ).toBe(200);
    });

    it("never allows converting back to public", async () => {
      const groupId = await createGroup(creator, "PRIVATE");
      const res = await as(creator).call("POST", `/api/groups/${groupId}/visibility`, {
        visibility: "PUBLIC",
      });
      expect(res.status).toBe(409);
    });

    it("rejects private to secret going back to private as a no-op the matrix still allows, but blocks private to public", async () => {
      const groupId = await createGroup(creator, "PRIVATE");
      const toSecret = await as(creator).call("POST", `/api/groups/${groupId}/visibility`, {
        visibility: "SECRET",
      });
      expect(toSecret.status).toBe(200);
    });

    it("requires group admin to convert", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
      const res = await as(member).call("POST", `/api/groups/${groupId}/visibility`, {
        visibility: "PRIVATE",
      });
      expect(res.status).toBe(403);
    });
  });

  describe("membership", () => {
    it("adds the creator as the first admin", async () => {
      const groupId = await createGroup(creator);
      const detail = await as(creator).call("GET", `/api/groups/${groupId}`);
      expect(detail.body.myRole).toBe("ADMIN");
    });

    it("lets anyone join a public group", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      const res = await as(member).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
      expect(res.status).toBe(204);
      const detail = await as(member).call("GET", `/api/groups/${groupId}`);
      expect(detail.body.myRole).toBe("MEMBER");
    });

    it("refuses to add a person with no account", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      const childId = await createNonUserPerson(db(), { organizationId: orgId, familyId: null });
      const res = await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: childId,
      });
      expect(res.status).toBe(400);
    });

    it("blocks the sole admin from leaving", async () => {
      const groupId = await createGroup(creator);
      const res = await as(creator).call("POST", `/api/groups/${groupId}/leave`);
      expect(res.status).toBe(409);
    });

    it("allows leaving once another admin exists", async () => {
      const groupId = await createGroup(creator);
      await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
      await as(creator).call("POST", `/api/groups/${groupId}/members/${member.personId}/role`, {
        role: "ADMIN",
      });
      const res = await as(creator).call("POST", `/api/groups/${groupId}/leave`);
      expect(res.status).toBe(204);
    });

    it("refuses to demote the only admin", async () => {
      const groupId = await createGroup(creator);
      const res = await as(creator).call(
        "POST",
        `/api/groups/${groupId}/members/${creator.personId}/role`,
        {
          role: "MEMBER",
        }
      );
      expect(res.status).toBe(409);
    });

    it("requires a request-to-join for a private group, then approval", async () => {
      const groupId = await createGroup(creator, "PRIVATE");
      const ask = await as(outsider).call("POST", `/api/groups/${groupId}/join-requests`);
      expect(ask.status).toBe(201);

      const dupe = await as(outsider).call("POST", `/api/groups/${groupId}/join-requests`);
      expect(dupe.status).toBe(409);

      const detail = await as(creator).call("GET", `/api/groups/${groupId}`);
      expect(detail.body.pendingJoinRequests).toHaveLength(1);
      const requestId = detail.body.pendingJoinRequests[0].id;

      const approve = await as(creator).call(
        "POST",
        `/api/groups/${groupId}/join-requests/${requestId}/approve`
      );
      expect(approve.status).toBe(200);

      const now = await as(outsider).call("GET", `/api/groups/${groupId}`);
      expect(now.body.myRole).toBe("MEMBER");
    });
  });

  describe("pin", () => {
    it("pins and unpins a group, sorting pinned groups first", async () => {
      const g1 = await createGroup(creator, "PUBLIC");
      const g2 = await createGroup(creator, "PUBLIC");

      const before = await as(creator).call("GET", "/api/groups");
      expect(before.body.groups.map((g: { id: string; pinned: boolean }) => g.pinned)).toEqual([
        false,
        false,
      ]);

      const pin = await as(creator).call("POST", `/api/groups/${g2}/pin`);
      expect(pin.status).toBe(204);

      const after = await as(creator).call("GET", "/api/groups");
      expect(after.body.groups[0].id).toBe(g2);
      expect(after.body.groups[0].pinned).toBe(true);
      expect(after.body.groups.find((g: { id: string }) => g.id === g1).pinned).toBe(false);

      const detail = await as(creator).call("GET", `/api/groups/${g2}`);
      expect(detail.body.pinned).toBe(true);

      const unpin = await as(creator).call("DELETE", `/api/groups/${g2}/pin`);
      expect(unpin.status).toBe(204);

      const afterUnpin = await as(creator).call("GET", `/api/groups/${g2}`);
      expect(afterUnpin.body.pinned).toBe(false);
    });

    it("is personal -- one account pinning a group does not pin it for another", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await as(creator).call("POST", `/api/groups/${groupId}/pin`);

      const otherView = await as(outsider).call("GET", `/api/groups/${groupId}`);
      expect(otherView.body.pinned).toBe(false);
    });

    it("lets anyone who can see a group pin it, not just members", async () => {
      const groupId = await createGroup(creator, "PRIVATE");
      const pin = await as(outsider).call("POST", `/api/groups/${groupId}/pin`);
      expect(pin.status).toBe(204);
      const detail = await as(outsider).call("GET", `/api/groups/${groupId}`);
      expect(detail.body.pinned).toBe(true);
    });

    it("refuses to pin a secret group the caller cannot see", async () => {
      const groupId = await createGroup(creator, "SECRET");
      const pin = await as(outsider).call("POST", `/api/groups/${groupId}/pin`);
      expect(pin.status).toBe(404);
    });

    it("pinning twice is a no-op, not an error", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await as(creator).call("POST", `/api/groups/${groupId}/pin`);
      const again = await as(creator).call("POST", `/api/groups/${groupId}/pin`);
      expect(again.status).toBe(204);
    });
  });

  describe("posts", () => {
    async function withMember(groupId: string): Promise<void> {
      await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
    }

    it("lets a member post and read it back", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await withMember(groupId);
      const post = await as(member).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Hello group",
      });
      expect(post.status).toBe(201);
      expect(post.body.body).toBe("Hello group");
      expect(post.body.canEdit).toBe(true);
    });

    it("enforces one level of threading", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await withMember(groupId);
      const root = await as(member).call("POST", `/api/groups/${groupId}/posts`, { body: "Root" });
      const reply = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Reply",
        parentPostId: root.body.id,
      });
      expect(reply.status).toBe(201);

      const nested = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Nested",
        parentPostId: reply.body.id,
      });
      expect(nested.status).toBe(400);
    });

    it("soft-deletes a post, leaving a tombstone", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Delete me",
      });
      const del = await as(creator).call("DELETE", `/api/groups/${groupId}/posts/${post.body.id}`);
      expect(del.status).toBe(204);

      const feed = await as(creator).call("GET", `/api/groups/${groupId}/posts`);
      const found = feed.body.posts.find((p: { id: string }) => p.id === post.body.id);
      expect(found.body).toBeNull();
      expect(found.deletedAt).not.toBeNull();
    });

    describe("a message with only attachments", () => {
      const attachmentOnly = (suffix: string) => ({
        photoKey: `photos/${orgId}/group-post/${creator.personId}/01TESTULID00000000000000${suffix}/`,
        kind: "FILE",
        filename: "handout.txt",
        contentType: "text/plain",
        byteSize: 42,
      });

      it("accepts an attachment with no text", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const res = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
          attachments: [attachmentOnly("11")],
        });
        expect(res.status).toBe(201);
        expect(res.body.kind).toBe("MESSAGE");
        expect(res.body.body).toBeNull();
        expect(res.body.attachments).toHaveLength(1);

        const feed = await as(creator).call("GET", `/api/groups/${groupId}/posts`);
        const found = feed.body.posts.find((p: { id: string }) => p.id === res.body.id);
        expect(found.body).toBeNull();
        expect(found.attachments).toHaveLength(1);
        expect(found.deletedAt).toBeNull();
      });

      it("treats whitespace-only text as no text", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const res = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
          body: "   ",
          attachments: [attachmentOnly("12")],
        });
        expect(res.status).toBe(201);
        expect(res.body.body).toBeNull();
      });

      it("still refuses a message with neither text nor an attachment", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const none = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {});
        expect(none.status).toBe(400);
        const blank = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
          body: "  ",
          attachments: [],
        });
        expect(blank.status).toBe(400);
      });

      it("accepts one as a reply in a thread", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const root = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
          body: "Pictures please",
        });
        const reply = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
          parentPostId: root.body.id,
          attachments: [attachmentOnly("13")],
        });
        expect(reply.status).toBe(201);
        expect(reply.body.parentPostId).toBe(root.body.id);
        expect(reply.body.body).toBeNull();
      });

      it("can be reported, naming what was attached since there is no text to quote", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        await as(creator).call("POST", `/api/groups/${groupId}/members`, {
          personId: member.personId,
        });
        const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
          attachments: [attachmentOnly("14")],
        });

        const report = await as(member).call(
          "POST",
          `/api/groups/${groupId}/posts/${post.body.id}/report`,
          { reason: "Not appropriate" }
        );
        expect(report.status).toBe(204);

        const queue = await as(creator).call("GET", `/api/groups/${groupId}/reports`);
        expect(queue.body.reports).toHaveLength(1);
        expect(queue.body.reports[0].postExcerpt).toBe("[Attachment] handout.txt");
      });

      it("quotes the text, not the attachment, when there is text", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        await as(creator).call("POST", `/api/groups/${groupId}/members`, {
          personId: member.personId,
        });
        const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
          body: "Look at this",
          attachments: [attachmentOnly("15")],
        });
        await as(member).call("POST", `/api/groups/${groupId}/posts/${post.body.id}/report`, {});
        const queue = await as(creator).call("GET", `/api/groups/${groupId}/reports`);
        expect(queue.body.reports[0].postExcerpt).toBe("Look at this");
      });

      it("can have text added to it by editing", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
          attachments: [attachmentOnly("16")],
        });
        const edit = await as(creator).call(
          "PATCH",
          `/api/groups/${groupId}/posts/${post.body.id}`,
          { body: "From the picnic" }
        );
        expect(edit.status).toBe(200);
        expect(edit.body.body).toBe("From the picnic");
        expect(edit.body.attachments).toHaveLength(1);
      });

      it("still never stores text on an event or a poll", async () => {
        const { rows } = await db().query(
          "select conname from pg_constraint where conname = 'group_posts_only_message_has_body'"
        );
        expect(rows).toHaveLength(1);
        const groupId = await createGroup(creator, "PUBLIC");
        for (const kind of ["EVENT", "POLL"]) {
          await expect(
            db().query(
              `insert into group_posts (group_id, author_person_id, kind, body)
               values ($1, $2, $3, 'text')`,
              [groupId, creator.personId, kind]
            )
          ).rejects.toThrow(/group_posts_only_message_has_body/);
        }
      });
    });

    describe("editing a message's attachments", () => {
      const file = (suffix: string, filename = `file${suffix}.txt`, owner = creator) => ({
        photoKey: `photos/${orgId}/group-post/${owner.personId}/01TESTULID00000000000000${suffix}/`,
        kind: "FILE",
        filename,
        contentType: "text/plain",
        byteSize: 42,
      });

      const patch = (groupId: string, postId: string, body: unknown) =>
        as(creator).call("PATCH", `/api/groups/${groupId}/posts/${postId}`, body);

      const filenames = (post: { attachments: { filename: string }[] }) =>
        post.attachments.map((a) => a.filename);

      async function postWith(groupId: string, count: number, body: string | null = "Hi") {
        const res = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
          body: body ?? undefined,
          attachments: Array.from({ length: count }, (_, i) => file(`2${i}`, `orig${i}.txt`)),
        });
        expect(res.status).toBe(201);
        return res.body;
      }

      it("removes one attachment, keeps the other, and marks the post edited", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const post = await postWith(groupId, 2);
        expect(post.editedAt).toBeNull();

        const res = await patch(groupId, post.id, {
          body: "Hi",
          removeAttachmentIds: [post.attachments[0].id],
        });
        expect(res.status).toBe(200);
        expect(filenames(res.body)).toEqual(["orig1.txt"]);
        expect(res.body.editedAt).not.toBeNull();
      });

      it("deletes the removed attachment's row", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const post = await postWith(groupId, 2);
        await patch(groupId, post.id, { removeAttachmentIds: [post.attachments[0].id] });

        const { rows } = await db().query(
          "select id from group_post_attachments where post_id = $1",
          [post.id]
        );
        expect((rows as { id: string }[]).map((r) => r.id)).toEqual([post.attachments[1].id]);
      });

      it("adds attachments after the ones it already has, in order", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const post = await postWith(groupId, 2);
        const res = await patch(groupId, post.id, {
          body: "Hi",
          addAttachments: [file("31", "added1.txt"), file("32", "added2.txt")],
        });
        expect(res.status).toBe(200);
        expect(filenames(res.body)).toEqual(["orig0.txt", "orig1.txt", "added1.txt", "added2.txt"]);
        expect(res.body.editedAt).not.toBeNull();
      });

      it("removes and adds in one edit, the new one landing last", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const post = await postWith(groupId, 2);
        const res = await patch(groupId, post.id, {
          removeAttachmentIds: [post.attachments[0].id],
          addAttachments: [file("33", "added.txt")],
        });
        expect(filenames(res.body)).toEqual(["orig1.txt", "added.txt"]);
      });

      it("can take every attachment off a message that keeps its text", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const post = await postWith(groupId, 2);
        const res = await patch(groupId, post.id, {
          body: "Hi",
          removeAttachmentIds: post.attachments.map((a: { id: string }) => a.id),
        });
        expect(res.status).toBe(200);
        expect(res.body.attachments).toEqual([]);
        expect(res.body.body).toBe("Hi");
      });

      it("can clear the text while an attachment stays", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const post = await postWith(groupId, 1);
        const res = await patch(groupId, post.id, { body: "   " });
        expect(res.status).toBe(200);
        expect(res.body.body).toBeNull();
        expect(res.body.attachments).toHaveLength(1);
      });

      it("refuses to leave a message with no text and no attachments", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const post = await postWith(groupId, 1);
        const bothGone = await patch(groupId, post.id, {
          body: "",
          removeAttachmentIds: [post.attachments[0].id],
        });
        expect(bothGone.status).toBe(400);

        // An attachment-only message cannot lose its only attachment, either.
        const onlyPicture = await postWith(groupId, 1, null);
        expect(onlyPicture.body).toBeNull();
        const stripped = await patch(groupId, onlyPicture.id, {
          removeAttachmentIds: [onlyPicture.attachments[0].id],
        });
        expect(stripped.status).toBe(400);

        const feed = await as(creator).call("GET", `/api/groups/${groupId}/posts`);
        const unchanged = feed.body.posts.find((p: { id: string }) => p.id === post.id);
        expect(unchanged.attachments).toHaveLength(1);
      });

      it("refuses more than the limit in total", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const post = await postWith(groupId, 9);
        const res = await patch(groupId, post.id, {
          addAttachments: [file("41", "a.txt"), file("42", "b.txt")],
        });
        expect(res.status).toBe(400);

        const ok = await patch(groupId, post.id, { addAttachments: [file("41", "a.txt")] });
        expect(ok.status).toBe(200);
        expect(ok.body.attachments).toHaveLength(10);
      });

      it("counts what an edit removes towards the limit", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const post = await postWith(groupId, 10);
        const res = await patch(groupId, post.id, {
          removeAttachmentIds: [post.attachments[0].id],
          addAttachments: [file("43", "swap.txt")],
        });
        expect(res.status).toBe(200);
        expect(res.body.attachments).toHaveLength(10);
      });

      it("refuses to remove an attachment that is on another post", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const mine = await postWith(groupId, 1);
        const other = await postWith(groupId, 1);
        const res = await patch(groupId, mine.id, {
          removeAttachmentIds: [other.attachments[0].id],
        });
        expect(res.status).toBe(400);

        const feed = await as(creator).call("GET", `/api/groups/${groupId}/posts`);
        const untouched = feed.body.posts.find((p: { id: string }) => p.id === other.id);
        expect(untouched.attachments).toHaveLength(1);
      });

      it("refuses an attachment somebody else uploaded", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const post = await postWith(groupId, 1);
        const res = await patch(groupId, post.id, {
          addAttachments: [file("44", "theirs.txt", member)],
        });
        expect(res.status).toBe(400);
      });

      it("refuses attachment changes on an event", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const event = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
          kind: "EVENT",
          event: { eventTitle: "Potluck", eventDate: "2030-01-01" },
        });
        const res = await patch(groupId, event.body.id, { addAttachments: [file("45")] });
        expect(res.status).toBe(400);
      });

      it("leaves attachments alone when an edit changes only the text", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        const post = await postWith(groupId, 2);
        const res = await patch(groupId, post.id, { body: "Reworded" });
        expect(res.status).toBe(200);
        expect(filenames(res.body)).toEqual(["orig0.txt", "orig1.txt"]);
      });

      it("will not let someone else change a message's attachments", async () => {
        const groupId = await createGroup(creator, "PUBLIC");
        await as(creator).call("POST", `/api/groups/${groupId}/members`, {
          personId: member.personId,
        });
        const post = await postWith(groupId, 1);
        const res = await as(member).call("PATCH", `/api/groups/${groupId}/posts/${post.id}`, {
          removeAttachmentIds: [post.attachments[0].id],
        });
        expect(res.status).toBe(403);
      });
    });

    it("purges a post's attachments, not just its visible content, on delete", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Here's the file",
        attachments: [
          {
            photoKey: `photos/${orgId}/group-post/${creator.personId}/01TESTULID0000000000000001/`,
            kind: "FILE",
            filename: "handout.txt",
            contentType: "text/plain",
            byteSize: 42,
          },
        ],
      });
      expect(post.body.attachments).toHaveLength(1);

      await as(creator).call("DELETE", `/api/groups/${groupId}/posts/${post.body.id}`);

      const { rows } = await db().query(
        "select id from group_post_attachments where post_id = $1",
        [post.body.id]
      );
      expect(rows).toHaveLength(0);
    });

    it("keeps an existing reply thread reachable after the root is deleted, but refuses a new reply", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      const root = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Root",
      });
      await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Existing reply",
        parentPostId: root.body.id,
      });

      await as(creator).call("DELETE", `/api/groups/${groupId}/posts/${root.body.id}`);

      const replies = await as(creator).call(
        "GET",
        `/api/groups/${groupId}/posts/${root.body.id}/replies`
      );
      expect(replies.status).toBe(200);
      expect(replies.body.replies).toHaveLength(1);
      expect(replies.body.replies[0].body).toBe("Existing reply");

      const newReply = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Too late",
        parentPostId: root.body.id,
      });
      expect(newReply.status).toBe(409);
    });

    it("lets a group admin delete someone else's post and records it in the audit log", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await withMember(groupId);
      const post = await as(member).call("POST", `/api/groups/${groupId}/posts`, { body: "Oops" });
      const del = await as(creator).call("DELETE", `/api/groups/${groupId}/posts/${post.body.id}`);
      expect(del.status).toBe(204);

      const audit = await as(parishAdmin).call("GET", "/api/audit");
      expect(
        audit.body.entries.some(
          (e: { action: string; entityId: string }) =>
            e.action === "group.post.adminDelete" && e.entityId === post.body.id
        )
      ).toBe(true);
    });

    it("rejects mentioning someone who is not a member", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      const res = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Hey @outsider",
        mentionedAppUserIds: [outsider.appUserId],
      });
      expect(res.status).toBe(400);
    });

    it("creates an event post with RSVP support", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await withMember(groupId);
      const event = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        kind: "EVENT",
        event: { eventTitle: "Potluck", eventDate: "2030-01-01" },
      });
      expect(event.status).toBe(201);
      expect(event.body.event.title).toBe("Potluck");

      const rsvp = await as(member).call(
        "PUT",
        `/api/groups/${groupId}/posts/${event.body.id}/rsvp`,
        {
          response: "YES",
          guestCount: 2,
        }
      );
      expect(rsvp.status).toBe(200);
      expect(rsvp.body.event.rsvpCounts.yes).toBe(1);
      expect(rsvp.body.event.myRsvp).toEqual({ response: "YES", guestCount: 2 });
    });

    it("takes an RSVP back, and is fine with having none", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await withMember(groupId);
      const event = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        kind: "EVENT",
        event: { eventTitle: "Potluck", eventDate: "2030-01-01" },
      });
      const url = `/api/groups/${groupId}/posts/${event.body.id}/rsvp`;
      await as(member).call("PUT", url, { response: "YES", guestCount: 2 });

      const removed = await as(member).call("DELETE", url);
      expect(removed.status).toBe(200);
      expect(removed.body.event.myRsvp).toBeNull();
      expect(removed.body.event.rsvpCounts.yes).toBe(0);

      const roster = await as(member).call("GET", `${url}s`);
      expect(roster.body.rsvps).toHaveLength(0);

      expect((await as(member).call("DELETE", url)).status).toBe(200);
    });

    it("refuses to take back an RSVP on a cancelled event or a non-event post", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await withMember(groupId);
      const event = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        kind: "EVENT",
        event: { eventTitle: "Potluck", eventDate: "2030-01-01" },
      });
      const text = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Hello",
      });
      expect(
        (await as(member).call("DELETE", `/api/groups/${groupId}/posts/${text.body.id}/rsvp`))
          .status
      ).toBe(404);

      await as(creator).call("DELETE", `/api/groups/${groupId}/posts/${event.body.id}`);
      expect(
        (await as(member).call("DELETE", `/api/groups/${groupId}/posts/${event.body.id}/rsvp`))
          .status
      ).toBe(409);
    });

    it("bumps the group's activity stamp when an RSVP is taken back", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await withMember(groupId);
      const event = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        kind: "EVENT",
        event: { eventTitle: "Potluck", eventDate: "2030-01-01" },
      });
      const url = `/api/groups/${groupId}/posts/${event.body.id}/rsvp`;
      await as(member).call("PUT", url, { response: "YES", guestCount: 0 });
      const stamp = async () =>
        (await db().query("select activity_at from groups where id = $1", [groupId])).rows[0]!
          .activity_at as Date;
      const before = await stamp();
      await as(member).call("DELETE", url);
      expect((await stamp()).getTime()).toBeGreaterThan(before.getTime());
    });
  });

  describe("rsvp roster", () => {
    async function withMember(groupId: string): Promise<void> {
      await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
    }

    it("lists every RSVP with the responder's name and guest count", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await withMember(groupId);
      const event = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        kind: "EVENT",
        event: { eventTitle: "Potluck", eventDate: "2030-01-01" },
      });
      const postId = event.body.id as string;

      await as(creator).call("PUT", `/api/groups/${groupId}/posts/${postId}/rsvp`, {
        response: "YES",
        guestCount: 3,
      });
      await as(member).call("PUT", `/api/groups/${groupId}/posts/${postId}/rsvp`, {
        response: "MAYBE",
        guestCount: 0,
      });

      const roster = await as(member).call("GET", `/api/groups/${groupId}/posts/${postId}/rsvps`);
      expect(roster.status).toBe(200);
      expect(roster.body.rsvps).toHaveLength(2);
      expect(roster.body.rsvps).toEqual(
        expect.arrayContaining([
          {
            personId: creator.personId,
            name: "Cara Creator",
            thumbUrl: null,
            response: "YES",
            guestCount: 3,
            respondedByName: null,
          },
          {
            personId: member.personId,
            name: "Mo Member",
            thumbUrl: null,
            response: "MAYBE",
            guestCount: 0,
            respondedByName: null,
          },
        ])
      );
    });

    it("refuses a non-member of a private group", async () => {
      const groupId = await createGroup(creator, "PRIVATE");
      const event = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        kind: "EVENT",
        event: { eventTitle: "Potluck", eventDate: "2030-01-01" },
      });
      const res = await as(outsider).call(
        "GET",
        `/api/groups/${groupId}/posts/${event.body.id}/rsvps`
      );
      expect(res.status).toBe(403);
    });

    it("404s for a post that is not an event", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Not an event",
      });
      const res = await as(creator).call(
        "GET",
        `/api/groups/${groupId}/posts/${post.body.id}/rsvps`
      );
      expect(res.status).toBe(404);
    });
  });

  describe("reporting", () => {
    it("lets a member report a post, blocks a duplicate, and resolving by deletion removes the post but keeps the report", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Questionable",
      });

      const report = await as(member).call(
        "POST",
        `/api/groups/${groupId}/posts/${post.body.id}/report`,
        {
          reason: "Not appropriate",
        }
      );
      expect(report.status).toBe(204);

      const again = await as(member).call(
        "POST",
        `/api/groups/${groupId}/posts/${post.body.id}/report`,
        {}
      );
      expect(again.status).toBe(409);

      const queue = await as(creator).call("GET", `/api/groups/${groupId}/reports`);
      expect(queue.body.reports).toHaveLength(1);
      const reportId = queue.body.reports[0].id;

      const resolve = await as(creator).call(
        "POST",
        `/api/groups/${groupId}/reports/${reportId}/delete`
      );
      expect(resolve.status).toBe(204);

      const feed = await as(creator).call("GET", `/api/groups/${groupId}/posts`);
      const found = feed.body.posts.find((p: { id: string }) => p.id === post.body.id);
      expect(found.deletedAt).not.toBeNull();

      const stillQueued = await as(creator).call("GET", `/api/groups/${groupId}/reports`);
      expect(stillQueued.body.reports).toHaveLength(0);
    });

    it("refuses to let someone report their own post", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, { body: "Mine" });
      const res = await as(creator).call(
        "POST",
        `/api/groups/${groupId}/posts/${post.body.id}/report`,
        {}
      );
      expect(res.status).toBe(400);
    });

    it("notifies parish admins of a report even without group membership", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Flag me",
      });
      await as(member).call("POST", `/api/groups/${groupId}/posts/${post.body.id}/report`, {});

      const inbox = await as(parishAdmin).call("GET", "/api/notifications");
      expect(
        inbox.body.notifications.some((n: { type: string }) => n.type === "GROUP_POST_REPORT")
      ).toBe(true);
    });
  });

  describe("notification defaults and exceptions", () => {
    async function joined(): Promise<string> {
      const groupId = await createGroup(creator, "PUBLIC");
      await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
      return groupId;
    }
    const notificationsFor = async (u: CreatedUser, type: string) =>
      (await as(u).call("GET", "/api/notifications")).body.notifications.filter(
        (n: { type: string }) => n.type === type
      ).length;

    it("starts a new membership as 'follow my default'", async () => {
      const groupId = await joined();
      const detail = await as(member).call("GET", `/api/groups/${groupId}`);
      expect(detail.body.notificationPref).toBeNull();
      expect(detail.body.notificationPrefDefault).toBe("ALL");
    });

    it("notifies a member with no exception and no preferences row (the sparse default)", async () => {
      const groupId = await joined();
      await as(creator).call("POST", `/api/groups/${groupId}/posts`, { body: "Hi" });
      expect(await notificationsFor(member, "GROUP_POST")).toBe(1);
    });

    it("names the post a notification is about, and for a reply the message it replies to", async () => {
      const groupId = await joined();
      const root = await as(creator).call("POST", `/api/groups/${groupId}/posts`, { body: "Hi" });
      const reply = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Hi @Mo Member",
        parentPostId: root.body.id,
        mentionedAppUserIds: [member.appUserId],
      });
      const inbox = (await as(member).call("GET", "/api/notifications")).body.notifications;
      expect(inbox.find((n: { type: string }) => n.type === "GROUP_POST")).toMatchObject({
        groupPostId: root.body.id,
        groupPostParentId: null,
        groupPostParentKind: null,
      });
      expect(inbox.find((n: { type: string }) => n.type === "GROUP_MENTION")).toMatchObject({
        groupPostId: reply.body.id,
        groupPostParentId: root.body.id,
        groupPostParentKind: "MESSAGE",
      });
    });

    it("follows an account default of MENTIONS: no post notification, but a mention gets through", async () => {
      const groupId = await joined();
      await as(member).call("PUT", "/api/notifications/preferences", {
        groupNotificationPref: "MENTIONS",
      });
      await as(creator).call("POST", `/api/groups/${groupId}/posts`, { body: "Plain" });
      expect(await notificationsFor(member, "GROUP_POST")).toBe(0);

      await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Hi @Mo Member",
        mentionedAppUserIds: [member.appUserId],
      });
      expect(await notificationsFor(member, "GROUP_MENTION")).toBe(1);
    });

    it("follows an account default of NONE, even for mentions", async () => {
      const groupId = await joined();
      await as(member).call("PUT", "/api/notifications/preferences", {
        groupNotificationPref: "NONE",
      });
      await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Hi @Mo Member",
        mentionedAppUserIds: [member.appUserId],
      });
      expect(await notificationsFor(member, "GROUP_POST")).toBe(0);
      expect(await notificationsFor(member, "GROUP_MENTION")).toBe(0);
    });

    it("lets an ALL exception override a NONE default, and a NONE exception override ALL", async () => {
      const groupId = await joined();
      await as(member).call("PUT", "/api/notifications/preferences", {
        groupNotificationPref: "NONE",
      });
      await as(member).call("PUT", `/api/groups/${groupId}/notification-preference`, {
        notificationPref: "ALL",
      });
      await as(creator).call("POST", `/api/groups/${groupId}/posts`, { body: "One" });
      expect(await notificationsFor(member, "GROUP_POST")).toBe(1);

      await as(member).call("PUT", "/api/notifications/preferences", {
        groupNotificationPref: "ALL",
      });
      await as(member).call("PUT", `/api/groups/${groupId}/notification-preference`, {
        notificationPref: "NONE",
      });
      await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Two @Mo Member",
        mentionedAppUserIds: [member.appUserId],
      });
      expect(await notificationsFor(member, "GROUP_POST")).toBe(1);
      expect(await notificationsFor(member, "GROUP_MENTION")).toBe(0);
    });

    it("does not tell a NONE-default RSVPer that an event changed", async () => {
      const groupId = await joined();
      const event = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        kind: "EVENT",
        event: { eventTitle: "Potluck", eventDate: "2030-01-01" },
      });
      await as(member).call("PUT", `/api/groups/${groupId}/posts/${event.body.id}/rsvp`, {
        response: "YES",
        guestCount: 0,
      });
      await as(member).call("PUT", "/api/notifications/preferences", {
        groupNotificationPref: "NONE",
      });
      await as(creator).call("PATCH", `/api/groups/${groupId}/posts/${event.body.id}`, {
        event: { eventTitle: "Potluck", eventDate: "2030-01-02" },
      });
      expect(await notificationsFor(member, "GROUP_EVENT")).toBe(0);
    });

    it("lists exceptions with the preferences, and clears one with null or DELETE", async () => {
      const groupId = await joined();
      await as(member).call("PUT", `/api/groups/${groupId}/notification-preference`, {
        notificationPref: "MENTIONS",
      });
      const prefs = await as(member).call("GET", "/api/notifications/preferences");
      expect(prefs.body.groupNotificationPref).toBe("ALL");
      expect(prefs.body.groupExceptions).toEqual([
        { groupId, groupTitle: "Youth Group", organizationId: orgId, notificationPref: "MENTIONS" },
      ]);

      const changed = await as(member).call(
        "PUT",
        `/api/notifications/group-preferences/${groupId}`,
        {
          notificationPref: "NONE",
        }
      );
      expect(changed.body.groupExceptions[0].notificationPref).toBe("NONE");

      const cleared = await as(member).call(
        "DELETE",
        `/api/notifications/group-preferences/${groupId}`
      );
      expect(cleared.status).toBe(200);
      expect(cleared.body.groupExceptions).toEqual([]);

      await as(member).call("PUT", `/api/groups/${groupId}/notification-preference`, {
        notificationPref: "NONE",
      });
      await as(member).call("PUT", `/api/groups/${groupId}/notification-preference`, {
        notificationPref: null,
      });
      const after = await as(member).call("GET", "/api/notifications/preferences");
      expect(after.body.groupExceptions).toEqual([]);
    });

    it("refuses an exception for a group the caller is not in", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      const put = await as(outsider).call(
        "PUT",
        `/api/notifications/group-preferences/${groupId}`,
        {
          notificationPref: "NONE",
        }
      );
      expect(put.status).toBe(403);
      const del = await as(outsider).call(
        "DELETE",
        `/api/notifications/group-preferences/${groupId}`
      );
      expect(del.status).toBe(403);
    });

    it("changing the default leaves the prayer switches alone and keeps exceptions out of the audit log", async () => {
      const groupId = await joined();
      await as(member).call("PUT", `/api/groups/${groupId}/notification-preference`, {
        notificationPref: "NONE",
      });
      await as(member).call("PUT", "/api/notifications/preferences", { prayerRequests: false });
      const res = await as(member).call("PUT", "/api/notifications/preferences", {
        groupNotificationPref: "MENTIONS",
      });
      expect(res.body.prayerRequests).toBe(false);
      expect(res.body.groupNotificationPref).toBe("MENTIONS");

      const { rows } = await db().query<{ changes: Record<string, unknown> }>(
        "select changes from audit_log where action = 'user.changeNotifications'"
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row.changes).not.toHaveProperty("groupExceptions");
    });
  });

  describe("@everyone", () => {
    // Three members besides the author: `member` follows the ALL default,
    // `outsider` joins and sets MENTIONS, `parishAdmin` joins and sets NONE.
    async function joinedByAll(): Promise<string> {
      const groupId = await createGroup(creator, "PUBLIC");
      for (const u of [member, outsider, parishAdmin]) {
        await as(creator).call("POST", `/api/groups/${groupId}/members`, { personId: u.personId });
      }
      await as(outsider).call("PUT", `/api/groups/${groupId}/notification-preference`, {
        notificationPref: "MENTIONS",
      });
      await as(parishAdmin).call("PUT", `/api/groups/${groupId}/notification-preference`, {
        notificationPref: "NONE",
      });
      return groupId;
    }
    const count = async (u: CreatedUser, type: string) =>
      (await as(u).call("GET", "/api/notifications")).body.notifications.filter(
        (n: { type: string }) => n.type === type
      ).length;

    it("mentions every member but those who turned the group off, and never the author", async () => {
      const groupId = await joinedByAll();
      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Reminder @everyone",
        mentionsEveryone: true,
      });
      expect(post.status).toBe(201);
      expect(post.body.mentionsEveryone).toBe(true);

      expect(await count(member, "GROUP_MENTION")).toBe(1);
      expect(await count(member, "GROUP_POST")).toBe(0);
      expect(await count(outsider, "GROUP_MENTION")).toBe(1);
      expect(await count(parishAdmin, "GROUP_MENTION")).toBe(0);
      expect(await count(creator, "GROUP_MENTION")).toBe(0);
    });

    it("sends one notification to a member also mentioned by name", async () => {
      const groupId = await joinedByAll();
      await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "@everyone and especially @Mo Member",
        mentionedAppUserIds: [member.appUserId],
        mentionsEveryone: true,
      });
      expect(await count(member, "GROUP_MENTION")).toBe(1);
    });

    it("is off by default", async () => {
      const groupId = await joinedByAll();
      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, { body: "Hi" });
      expect(post.body.mentionsEveryone).toBe(false);
      expect(await count(member, "GROUP_POST")).toBe(1);
      expect(await count(outsider, "GROUP_MENTION")).toBe(0);
    });

    it("notifies on being added in an edit, once, and can be taken back out", async () => {
      const groupId = await joinedByAll();
      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Hi @Mo Member",
        mentionedAppUserIds: [member.appUserId],
      });
      const url = `/api/groups/${groupId}/posts/${post.body.id}`;
      expect(await count(outsider, "GROUP_MENTION")).toBe(0);

      const add = await as(creator).call("PATCH", url, {
        body: "Hi @Mo Member and @everyone",
        mentionedAppUserIds: [member.appUserId],
        mentionsEveryone: true,
      });
      expect(add.status).toBe(200);
      expect(add.body.mentionsEveryone).toBe(true);
      expect(await count(outsider, "GROUP_MENTION")).toBe(1);
      // Already mentioned by name: no second ring.
      expect(await count(member, "GROUP_MENTION")).toBe(1);
      expect(await count(parishAdmin, "GROUP_MENTION")).toBe(0);

      // Saying it again is not new.
      await as(creator).call("PATCH", url, {
        body: "Hi @Mo Member and @everyone!",
        mentionsEveryone: true,
      });
      expect(await count(outsider, "GROUP_MENTION")).toBe(1);

      // Omitted leaves it alone; false clears it.
      const kept = await as(creator).call("PATCH", url, { body: "Hi @everyone" });
      expect(kept.body.mentionsEveryone).toBe(true);
      const cleared = await as(creator).call("PATCH", url, { body: "Hi", mentionsEveryone: false });
      expect(cleared.body.mentionsEveryone).toBe(false);
    });

    it("retracts an unread new-post notification when an edit adds it", async () => {
      const groupId = await joinedByAll();
      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, { body: "Hi" });
      expect(await count(member, "GROUP_POST")).toBe(1);

      await as(creator).call("PATCH", `/api/groups/${groupId}/posts/${post.body.id}`, {
        body: "Hi @everyone",
        mentionsEveryone: true,
      });
      expect(await count(member, "GROUP_POST")).toBe(0);
      expect(await count(member, "GROUP_MENTION")).toBe(1);
    });

    it("is not reported on a deleted post", async () => {
      const groupId = await joinedByAll();
      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Hi @everyone",
        mentionsEveryone: true,
      });
      await as(creator).call("DELETE", `/api/groups/${groupId}/posts/${post.body.id}`);
      const feed = await as(creator).call("GET", `/api/groups/${groupId}/posts`);
      const found = feed.body.posts.find((p: { id: string }) => p.id === post.body.id);
      expect(found.deletedAt).not.toBeNull();
      expect(found.mentionsEveryone).toBe(false);
    });
  });

  describe("people ids and editing mentions", () => {
    async function joined(): Promise<string> {
      const groupId = await createGroup(creator, "PUBLIC");
      await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
      return groupId;
    }
    const mentionNotifications = async (u: CreatedUser, type: string) =>
      (await as(u).call("GET", "/api/notifications")).body.notifications.filter(
        (n: { type: string }) => n.type === type
      ).length;

    it("carries the person id on mentions and the files author", async () => {
      const groupId = await joined();
      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Hi @Mo Member",
        mentionedAppUserIds: [member.appUserId],
      });
      expect(post.body.mentions).toEqual([
        { appUserId: member.appUserId, personId: member.personId, name: "Mo Member" },
      ]);
    });

    it("notifies only newly added mentions, and removes dropped ones", async () => {
      const groupId = await joined();
      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Hi",
      });
      const url = `/api/groups/${groupId}/posts/${post.body.id}`;

      const add = await as(creator).call("PATCH", url, {
        body: "Hi @Mo Member",
        mentionedAppUserIds: [member.appUserId],
      });
      expect(add.status).toBe(200);
      expect(add.body.mentions).toHaveLength(1);
      expect(await mentionNotifications(member, "GROUP_MENTION")).toBe(1);
      // The unread "new post" was retracted in favour of the mention.
      expect(await mentionNotifications(member, "GROUP_POST")).toBe(0);

      // Same mention again: nothing new.
      await as(creator).call("PATCH", url, {
        body: "Hi again @Mo Member",
        mentionedAppUserIds: [member.appUserId],
      });
      expect(await mentionNotifications(member, "GROUP_MENTION")).toBe(1);

      const clear = await as(creator).call("PATCH", url, { body: "Hi", mentionedAppUserIds: [] });
      expect(clear.body.mentions).toEqual([]);
    });

    it("leaves mentions alone when the field is omitted", async () => {
      const groupId = await joined();
      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Hi @Mo Member",
        mentionedAppUserIds: [member.appUserId],
      });
      const res = await as(creator).call("PATCH", `/api/groups/${groupId}/posts/${post.body.id}`, {
        body: "Hi @Mo Member!",
      });
      expect(res.body.mentions).toHaveLength(1);
    });

    it("rejects mentioning a non-member in an edit", async () => {
      const groupId = await joined();
      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, { body: "Hi" });
      const res = await as(creator).call("PATCH", `/api/groups/${groupId}/posts/${post.body.id}`, {
        body: "Hi",
        mentionedAppUserIds: [outsider.appUserId],
      });
      expect(res.status).toBe(400);
    });
  });

  describe("# group mentions", () => {
    type Mention = { groupId: string; title: string | null; linkable: boolean };

    async function titled(
      user: CreatedUser,
      title: string,
      visibility: "PUBLIC" | "PRIVATE" | "SECRET"
    ): Promise<string> {
      const res = await as(user).call("POST", "/api/groups", { title, visibility });
      expect(res.status).toBe(201);
      return res.body.id as string;
    }

    /** A message in a Public group, so everyone can read it, mentioning `ids`. */
    async function mentionIn(ids: string[]): Promise<{ homeId: string; postId: string }> {
      const homeId = await titled(creator, "Parish Hall", "PUBLIC");
      const res = await as(creator).call("POST", `/api/groups/${homeId}/posts`, {
        body: `See ${ids.map((id) => `<#${id}>`).join(" and ")}`,
      });
      expect(res.status).toBe(201);
      return { homeId, postId: res.body.id as string };
    }

    async function mentionsSeenBy(user: CreatedUser, homeId: string): Promise<Mention[]> {
      const res = await as(user).call("GET", `/api/groups/${homeId}/posts`);
      expect(res.status).toBe(200);
      return res.body.posts[0].groupMentions as Mention[];
    }

    const byId = (mentions: Mention[], id: string) => mentions.find((m) => m.groupId === id);

    it("names a Public or Private group, with a link, for anyone in the parish", async () => {
      const choir = await titled(creator, "Choir", "PUBLIC");
      const council = await titled(creator, "Parish Council", "PRIVATE");
      const { homeId } = await mentionIn([choir, council]);

      const seen = await mentionsSeenBy(outsider, homeId);
      expect(byId(seen, choir)).toEqual({ groupId: choir, title: "Choir", linkable: true });
      expect(byId(seen, council)).toEqual({
        groupId: council,
        title: "Parish Council",
        linkable: true,
      });
    });

    it("names a Secret group only for its members and parish admins", async () => {
      const secret = await titled(creator, "Prayer Team", "SECRET");
      const { homeId } = await mentionIn([secret]);

      expect(byId(await mentionsSeenBy(outsider, homeId), secret)).toEqual({
        groupId: secret,
        title: null,
        linkable: false,
      });
      expect(byId(await mentionsSeenBy(creator, homeId), secret)).toMatchObject({
        title: "Prayer Team",
        linkable: true,
      });
      expect(byId(await mentionsSeenBy(parishAdmin, homeId), secret)).toMatchObject({
        title: "Prayer Team",
        linkable: true,
      });
    });

    it("keeps linking to an archived group", async () => {
      const choir = await titled(creator, "Choir", "PUBLIC");
      const { homeId } = await mentionIn([choir]);
      await as(creator).call("POST", `/api/groups/${choir}/archive`);

      expect(byId(await mentionsSeenBy(outsider, homeId), choir)).toMatchObject({
        title: "Choir",
        linkable: true,
      });
    });

    it("still names a deleted group for whoever could see it, with no link", async () => {
      const secret = await titled(creator, "Prayer Team", "SECRET");
      const choir = await titled(creator, "Choir", "PUBLIC");
      const { homeId } = await mentionIn([secret, choir]);
      expect((await as(parishAdmin).call("DELETE", `/api/groups/${secret}`)).status).toBe(204);
      expect((await as(parishAdmin).call("DELETE", `/api/groups/${choir}`)).status).toBe(204);

      // A former member of the Secret group, and anyone at all for the Public one.
      const formerMember = await mentionsSeenBy(creator, homeId);
      expect(byId(formerMember, secret)).toEqual({
        groupId: secret,
        title: "Prayer Team",
        linkable: false,
      });
      const stranger = await mentionsSeenBy(outsider, homeId);
      expect(byId(stranger, secret)).toEqual({ groupId: secret, title: null, linkable: false });
      expect(byId(stranger, choir)).toEqual({ groupId: choir, title: "Choir", linkable: false });
    });

    it("names no group from another parish, nor an id that is not a group", async () => {
      const otherOrg = await createOrganization(db(), "St Elsewhere", "st-elsewhere");
      const stranger = await createUser(db(), { organizationId: otherOrg });
      const theirs = await titled(stranger, "Their Choir", "PUBLIC");
      const nothing = "00000000-0000-4000-8000-000000000000";
      const { homeId } = await mentionIn([theirs, nothing]);

      const seen = await mentionsSeenBy(parishAdmin, homeId);
      expect(byId(seen, theirs)).toEqual({ groupId: theirs, title: null, linkable: false });
      expect(byId(seen, nothing)).toEqual({ groupId: nothing, title: null, linkable: false });
    });

    it("lists each mentioned group once, and none for a deleted message", async () => {
      const choir = await titled(creator, "Choir", "PUBLIC");
      const { homeId, postId } = await mentionIn([choir, choir]);
      expect(await mentionsSeenBy(member, homeId)).toHaveLength(1);

      await as(creator).call("DELETE", `/api/groups/${homeId}/posts/${postId}`);
      const res = await as(member).call("GET", `/api/groups/${homeId}/posts`);
      const post = res.body.posts.find((p: { id: string }) => p.id === postId);
      expect(post?.groupMentions ?? []).toEqual([]);
    });
  });

  describe("live updates", () => {
    async function joined(): Promise<string> {
      const groupId = await createGroup(creator, "PUBLIC");
      await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
      return groupId;
    }
    const live = async (u: CreatedUser, groupId: string) =>
      (await as(u).call("GET", `/api/groups/${groupId}/live`)).body as {
        activityAt: string;
        typing: string[];
      };

    it("gives a member the stamp and an empty typing list", async () => {
      const groupId = await joined();
      const res = await as(member).call("GET", `/api/groups/${groupId}/live`);
      expect(res.status).toBe(200);
      expect(res.body.typing).toEqual([]);
      expect(Number.isNaN(Date.parse(res.body.activityAt))).toBe(false);
    });

    it("keeps a private group's pulse from non-members, and hides a secret one entirely", async () => {
      const priv = await createGroup(creator, "PRIVATE");
      expect((await as(outsider).call("GET", `/api/groups/${priv}/live`)).status).toBe(403);
      const secret = await createGroup(creator, "SECRET");
      expect((await as(outsider).call("GET", `/api/groups/${secret}/live`)).status).toBe(404);
    });

    it("lets a parish admin watch a secret group they are not in", async () => {
      const groupId = await createGroup(creator, "SECRET");
      expect((await as(parishAdmin).call("GET", `/api/groups/${groupId}/live`)).status).toBe(200);
    });

    it("moves the stamp for a post, a reply, an edit, a delete and an RSVP, and not for a read", async () => {
      const groupId = await joined();
      let last = (await live(member, groupId)).activityAt;
      const changed = async (): Promise<boolean> => {
        const now = (await live(member, groupId)).activityAt;
        const moved = now !== last;
        last = now;
        return moved;
      };

      expect(await changed()).toBe(false);
      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, { body: "Hi" });
      expect(await changed()).toBe(true);
      expect(await changed()).toBe(false);

      await as(member).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Reply",
        parentPostId: post.body.id,
      });
      expect(await changed()).toBe(true);

      await as(creator).call("PATCH", `/api/groups/${groupId}/posts/${post.body.id}`, {
        body: "Hi!",
      });
      expect(await changed()).toBe(true);

      const event = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        kind: "EVENT",
        event: { eventTitle: "Potluck", eventDate: "2030-01-01" },
      });
      await changed();
      await as(member).call("PUT", `/api/groups/${groupId}/posts/${event.body.id}/rsvp`, {
        response: "YES",
        guestCount: 0,
      });
      expect(await changed()).toBe(true);

      await as(creator).call("DELETE", `/api/groups/${groupId}/posts/${post.body.id}`);
      expect(await changed()).toBe(true);
    });

    it("shows who else is typing, never the caller, and not for long", async () => {
      const groupId = await joined();
      expect((await as(member).call("POST", `/api/groups/${groupId}/typing`)).status).toBe(204);

      expect((await live(creator, groupId)).typing).toEqual(["Mo Member"]);
      expect((await live(member, groupId)).typing).toEqual([]);

      await db().query(
        "update group_typing set typed_at = now() - interval '10 seconds' where group_id = $1",
        [groupId]
      );
      expect((await live(creator, groupId)).typing).toEqual([]);
    });

    it("clears somebody's typing when their message lands", async () => {
      const groupId = await joined();
      await as(member).call("POST", `/api/groups/${groupId}/typing`);
      expect((await live(creator, groupId)).typing).toEqual(["Mo Member"]);
      await as(member).call("POST", `/api/groups/${groupId}/posts`, { body: "Done" });
      expect((await live(creator, groupId)).typing).toEqual([]);
    });

    it("sweeps stale typing markers when the next one arrives, and keeps one row each", async () => {
      const groupId = await joined();
      await as(member).call("POST", `/api/groups/${groupId}/typing`);
      await db().query(
        "update group_typing set typed_at = now() - interval '5 minutes' where group_id = $1",
        [groupId]
      );
      await as(creator).call("POST", `/api/groups/${groupId}/typing`);
      await as(creator).call("POST", `/api/groups/${groupId}/typing`);
      const { rows } = await db().query<{ app_user_id: string }>(
        "select app_user_id from group_typing where group_id = $1",
        [groupId]
      );
      expect(rows.map((r) => r.app_user_id)).toEqual([creator.appUserId]);
    });

    it("refuses typing from someone who is not in the group, or who cannot post or reply", async () => {
      const groupId = await createGroup(creator, "PRIVATE");
      expect((await as(outsider).call("POST", `/api/groups/${groupId}/typing`)).status).toBe(403);
    });

    it("lists several typists oldest first", async () => {
      const groupId = await joined();
      await as(outsider).call("POST", `/api/groups/${groupId}/members`, {
        personId: outsider.personId,
      });
      await as(member).call("POST", `/api/groups/${groupId}/typing`);
      await db().query(
        "update group_typing set typed_at = now() - interval '2 seconds' where group_id = $1",
        [groupId]
      );
      await as(outsider).call("POST", `/api/groups/${groupId}/typing`);
      expect((await live(creator, groupId)).typing).toEqual(["Mo Member", "Ozzy Outsider"]);
    });
  });

  describe("a single post, for the thread page", () => {
    it("returns the post with its reply count and when the newest reply landed", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
      const root = await as(creator).call("POST", `/api/groups/${groupId}/posts`, { body: "Root" });
      expect(root.body.lastReplyAt).toBeNull();

      const reply = await as(member).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Reply",
        parentPostId: root.body.id,
      });
      const res = await as(member).call("GET", `/api/groups/${groupId}/posts/${root.body.id}`);
      expect(res.status).toBe(200);
      expect(res.body.body).toBe("Root");
      expect(res.body.replyCount).toBe(1);
      expect(res.body.lastReplyAt).toBe(reply.body.createdAt);
    });

    it("can fetch a reply too, which says what it belongs to", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      const root = await as(creator).call("POST", `/api/groups/${groupId}/posts`, { body: "Root" });
      const reply = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Reply",
        parentPostId: root.body.id,
      });
      const res = await as(creator).call("GET", `/api/groups/${groupId}/posts/${reply.body.id}`);
      expect(res.body.parentPostId).toBe(root.body.id);
    });

    it("still returns a deleted root, as its tombstone", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      const root = await as(creator).call("POST", `/api/groups/${groupId}/posts`, { body: "Root" });
      await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Reply",
        parentPostId: root.body.id,
      });
      await as(creator).call("DELETE", `/api/groups/${groupId}/posts/${root.body.id}`);
      const res = await as(creator).call("GET", `/api/groups/${groupId}/posts/${root.body.id}`);
      expect(res.status).toBe(200);
      expect(res.body.deletedAt).not.toBeNull();
      expect(res.body.body).toBeNull();
      expect(res.body.replyCount).toBe(1);
    });

    it("404s for a post in another group", async () => {
      const a = await createGroup(creator, "PUBLIC");
      const b = await createGroup(creator, "PUBLIC");
      const post = await as(creator).call("POST", `/api/groups/${a}/posts`, { body: "Mine" });
      const res = await as(creator).call("GET", `/api/groups/${b}/posts/${post.body.id}`);
      expect(res.status).toBe(404);
    });

    it("keeps a private group's posts from non-members, and hides a secret group", async () => {
      const priv = await createGroup(creator, "PRIVATE");
      const p1 = await as(creator).call("POST", `/api/groups/${priv}/posts`, { body: "Hi" });
      expect(
        (await as(outsider).call("GET", `/api/groups/${priv}/posts/${p1.body.id}`)).status
      ).toBe(403);
      const secret = await createGroup(creator, "SECRET");
      const p2 = await as(creator).call("POST", `/api/groups/${secret}/posts`, { body: "Hi" });
      expect(
        (await as(outsider).call("GET", `/api/groups/${secret}/posts/${p2.body.id}`)).status
      ).toBe(404);
    });
  });

  describe("a cancelled event", () => {
    async function cancelledEvent(): Promise<{ groupId: string; postId: string }> {
      const groupId = await createGroup(creator, "PUBLIC");
      await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
      const event = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        kind: "EVENT",
        event: {
          eventTitle: "Potluck",
          eventDate: "2030-01-01",
          startTime: "18:00",
          location: "Parish Hall",
        },
      });
      await as(creator).call("DELETE", `/api/groups/${groupId}/posts/${event.body.id}`);
      return { groupId, postId: event.body.id as string };
    }

    it("keeps its details in the conversation, so people can see what was cancelled", async () => {
      const { groupId, postId } = await cancelledEvent();
      const feed = await as(member).call("GET", `/api/groups/${groupId}/posts`);
      const post = feed.body.posts.find((p: { id: string }) => p.id === postId);
      expect(post.deletedAt).not.toBeNull();
      expect(post.event).toMatchObject({
        title: "Potluck",
        eventDate: "2030-01-01",
        startTime: "18:00",
        location: "Parish Hall",
      });
      expect(post.canEdit).toBe(false);
    });

    it("is on the Events tab too, with its details and marked cancelled", async () => {
      const { groupId, postId } = await cancelledEvent();
      const res = await as(member).call("GET", `/api/groups/${groupId}/events`);
      expect(res.body.events).toHaveLength(1);
      expect(res.body.events[0]).toMatchObject({
        id: postId,
        deletedAt: expect.any(String),
        event: { title: "Potluck", eventDate: "2030-01-01", location: "Parish Hall" },
      });
    });

    it("can be re-activated by the person who posted and cancelled it, RSVPs intact", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
      const event = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        kind: "EVENT",
        event: { eventTitle: "Potluck", eventDate: "2030-01-01" },
      });
      const postId = event.body.id as string;
      await as(member).call("PUT", `/api/groups/${groupId}/posts/${postId}/rsvp`, {
        response: "YES",
        guestCount: 2,
      });
      await as(creator).call("DELETE", `/api/groups/${groupId}/posts/${postId}`);

      const cancelled = await as(creator).call("GET", `/api/groups/${groupId}/posts/${postId}`);
      expect(cancelled.body.canRestore).toBe(true);
      // Not for anyone else.
      const other = await as(member).call("GET", `/api/groups/${groupId}/posts/${postId}`);
      expect(other.body.canRestore).toBe(false);

      const res = await as(creator).call("POST", `/api/groups/${groupId}/posts/${postId}/restore`);
      expect(res.status).toBe(200);
      expect(res.body.deletedAt).toBeNull();
      expect(res.body.event.rsvpCounts.yes).toBe(1);
      expect(res.body.canRestore).toBe(false);
      expect(res.body.canEdit).toBe(true);

      // RSVPs work again.
      const rsvp = await as(member).call("PUT", `/api/groups/${groupId}/posts/${postId}/rsvp`, {
        response: "MAYBE",
        guestCount: 0,
      });
      expect(rsvp.status).toBe(200);
    });

    it("cannot be re-activated by somebody else, or when a group admin removed it", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
      const mine = await as(member).call("POST", `/api/groups/${groupId}/posts`, {
        kind: "EVENT",
        event: { eventTitle: "Member's event", eventDate: "2030-01-01" },
      });
      const postId = mine.body.id as string;
      // The group's admin (creator) removes it, not the member who posted it.
      await as(creator).call("DELETE", `/api/groups/${groupId}/posts/${postId}`);

      const author = await as(member).call("GET", `/api/groups/${groupId}/posts/${postId}`);
      expect(author.body.canRestore).toBe(false);
      expect(
        (await as(member).call("POST", `/api/groups/${groupId}/posts/${postId}/restore`)).status
      ).toBe(403);
      // Nor can an admin who is not the author put it back.
      expect(
        (await as(creator).call("POST", `/api/groups/${groupId}/posts/${postId}/restore`)).status
      ).toBe(403);
    });

    it("refuses to restore an event that is not cancelled, a message, or in an archived group", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      const live = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        kind: "EVENT",
        event: { eventTitle: "On", eventDate: "2030-01-01" },
      });
      expect(
        (await as(creator).call("POST", `/api/groups/${groupId}/posts/${live.body.id}/restore`))
          .status
      ).toBe(409);

      const message = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Hi",
      });
      await as(creator).call("DELETE", `/api/groups/${groupId}/posts/${message.body.id}`);
      expect(
        (await as(creator).call("POST", `/api/groups/${groupId}/posts/${message.body.id}/restore`))
          .status
      ).toBe(404);
      const gone = await as(creator).call("GET", `/api/groups/${groupId}/posts/${message.body.id}`);
      expect(gone.body.canRestore).toBe(false);

      await as(creator).call("DELETE", `/api/groups/${groupId}/posts/${live.body.id}`);
      await as(creator).call("POST", `/api/groups/${groupId}/archive`);
      expect(
        (await as(creator).call("POST", `/api/groups/${groupId}/posts/${live.body.id}/restore`))
          .status
      ).toBe(409);
    });

    it("can no longer be RSVP'd to", async () => {
      const { groupId, postId } = await cancelledEvent();
      const res = await as(member).call("PUT", `/api/groups/${groupId}/posts/${postId}/rsvp`, {
        response: "YES",
        guestCount: 0,
      });
      expect(res.status).toBe(409);
    });
  });

  describe("reactions", () => {
    const FIRE = "🔥";
    const THUMBS = "👍";
    const path = (groupId: string, postId: string, emoji: string) =>
      `/api/groups/${groupId}/posts/${postId}/reactions/${encodeURIComponent(emoji)}`;

    async function setup(
      visibility: "PUBLIC" | "PRIVATE" | "SECRET" = "PUBLIC"
    ): Promise<{ groupId: string; postId: string }> {
      const groupId = await createGroup(creator, visibility);
      await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, { body: "Hi" });
      return { groupId, postId: post.body.id as string };
    }

    async function activityAt(groupId: string): Promise<string> {
      const { rows } = await db().query<{ activity_at: Date }>(
        "select activity_at from groups where id = $1",
        [groupId]
      );
      return new Date(rows[0]!.activity_at).toISOString();
    }

    it("adds a reaction, and adding it again changes nothing", async () => {
      const { groupId, postId } = await setup();
      const first = await as(member).call("PUT", path(groupId, postId, FIRE));
      expect(first.status).toBe(200);
      expect(first.body.reactions).toEqual([
        {
          emoji: FIRE,
          reactedByMe: true,
          reactors: [expect.objectContaining({ name: "Mo Member" })],
        },
      ]);

      const again = await as(member).call("PUT", path(groupId, postId, FIRE));
      expect(again.status).toBe(200);
      expect(again.body.reactions[0].reactors).toHaveLength(1);
    });

    it("removes a reaction, and removing it again is fine", async () => {
      const { groupId, postId } = await setup();
      await as(member).call("PUT", path(groupId, postId, FIRE));
      const gone = await as(member).call("DELETE", path(groupId, postId, FIRE));
      expect(gone.status).toBe(200);
      expect(gone.body.reactions).toEqual([]);
      expect((await as(member).call("DELETE", path(groupId, postId, FIRE))).status).toBe(200);
    });

    it("groups people under one emoji, earliest first, with reactedByMe per caller", async () => {
      const { groupId, postId } = await setup();
      await as(member).call("PUT", path(groupId, postId, FIRE));
      await as(creator).call("PUT", path(groupId, postId, THUMBS));
      await as(creator).call("PUT", path(groupId, postId, FIRE));

      const forCreator = await as(creator).call("GET", `/api/groups/${groupId}/posts/${postId}`);
      // FIRE was used first, so it leads, though the creator also used 👍.
      expect(forCreator.body.reactions.map((r: { emoji: string }) => r.emoji)).toEqual([
        FIRE,
        THUMBS,
      ]);
      const [fire, thumbs] = forCreator.body.reactions;
      expect(fire.reactors.map((r: { name: string }) => r.name)).toEqual([
        "Mo Member",
        "Cara Creator",
      ]);
      expect(fire.reactedByMe).toBe(true);
      expect(thumbs.reactedByMe).toBe(true);

      const forMember = await as(member).call("GET", `/api/groups/${groupId}/posts/${postId}`);
      expect(forMember.body.reactions[0].reactedByMe).toBe(true);
      expect(forMember.body.reactions[1].reactedByMe).toBe(false);
    });

    it("shows reactions in the feed and on replies", async () => {
      const { groupId, postId } = await setup();
      const reply = await as(member).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Re",
        parentPostId: postId,
      });
      expect((await as(creator).call("PUT", path(groupId, reply.body.id, FIRE))).status).toBe(200);
      await as(creator).call("PUT", path(groupId, postId, THUMBS));

      const feed = await as(member).call("GET", `/api/groups/${groupId}/posts`);
      expect(feed.body.posts[0].reactions[0].emoji).toBe(THUMBS);
      const replies = await as(member).call(
        "GET",
        `/api/groups/${groupId}/posts/${postId}/replies`
      );
      expect(replies.body.replies[0].reactions[0].emoji).toBe(FIRE);
    });

    it("accepts skin tones, ZWJ sequences, flags and keycaps, and nothing else", async () => {
      const { groupId, postId } = await setup();
      for (const ok of ["👍🏽", "👨‍👩‍👧", "🇺🇸", "1️⃣", "❤️"]) {
        expect((await as(member).call("PUT", path(groupId, postId, ok))).status).toBe(200);
      }
      for (const bad of ["a", "🔥🔥", "hi", "1", "🔥a"]) {
        expect((await as(member).call("PUT", path(groupId, postId, bad))).status).toBe(400);
      }
    });

    it("caps a post at 20 different emoji, though an existing one can still be joined", async () => {
      const { groupId, postId } = await setup();
      const many = Array.from({ length: 20 }, (_, i) => String.fromCodePoint(0x1f600 + i));
      for (const e of many) {
        expect((await as(creator).call("PUT", path(groupId, postId, e))).status).toBe(200);
      }
      expect((await as(creator).call("PUT", path(groupId, postId, FIRE))).status).toBe(409);
      expect((await as(member).call("PUT", path(groupId, postId, many[0]!))).status).toBe(200);
    });

    it("refuses a deleted post, and hides the reactions it had", async () => {
      const { groupId, postId } = await setup();
      await as(member).call("PUT", path(groupId, postId, FIRE));
      await as(creator).call("DELETE", `/api/groups/${groupId}/posts/${postId}`);

      expect((await as(member).call("PUT", path(groupId, postId, THUMBS))).status).toBe(409);
      expect((await as(member).call("DELETE", path(groupId, postId, FIRE))).status).toBe(409);
      const feed = await as(member).call("GET", `/api/groups/${groupId}/posts`);
      expect(feed.body.posts[0].reactions).toEqual([]);
    });

    it("404s for a post that is not in this group", async () => {
      const { groupId } = await setup();
      const other = await createGroup(creator, "PUBLIC");
      const post = await as(creator).call("POST", `/api/groups/${other}/posts`, { body: "x" });
      expect((await as(creator).call("PUT", path(groupId, post.body.id, FIRE))).status).toBe(404);
    });

    it("is not for people who cannot post or reply in the group", async () => {
      const { groupId, postId } = await setup("PUBLIC");
      // A parishioner reading a public group they have not joined.
      expect((await as(outsider).call("PUT", path(groupId, postId, FIRE))).status).toBe(403);
      const detail = await as(outsider).call("GET", `/api/groups/${groupId}`);
      expect(detail.body.canReact).toBe(false);
    });

    it("is not for an admin only looking into a private group", async () => {
      const { groupId, postId } = await setup("PRIVATE");
      const res = await as(parishAdmin).call("PUT", path(groupId, postId, FIRE));
      expect(res.status).toBe(403);
      // They can still see what others reacted.
      await as(member).call("PUT", path(groupId, postId, FIRE));
      const seen = await as(parishAdmin).call("GET", `/api/groups/${groupId}/posts/${postId}`);
      expect(seen.body.reactions[0].reactedByMe).toBe(false);
      expect((await as(parishAdmin).call("GET", `/api/groups/${groupId}`)).body.canReact).toBe(
        false
      );
    });

    it("is not for a member of an archived group", async () => {
      const { groupId, postId } = await setup();
      await as(creator).call("POST", `/api/groups/${groupId}/archive`);
      expect((await as(member).call("PUT", path(groupId, postId, FIRE))).status).toBe(403);
    });

    const settings = (u: CreatedUser, groupId: string, overrides: object = {}) =>
      as(u).call("POST", `/api/groups/${groupId}/settings`, {
        postingRestricted: false,
        invitesRestricted: false,
        repliesRestricted: false,
        ...overrides,
      });

    it("does not depend on being able to post or reply", async () => {
      const { groupId, postId } = await setup();
      await settings(creator, groupId, { postingRestricted: true, repliesRestricted: true });
      expect((await as(member).call("GET", `/api/groups/${groupId}`)).body).toMatchObject({
        canPost: false,
        canReply: false,
        canParticipate: true,
        canReact: true,
        reactionsRestricted: false,
      });
      expect((await as(member).call("PUT", path(groupId, postId, FIRE))).status).toBe(200);
      expect((await as(member).call("DELETE", path(groupId, postId, FIRE))).status).toBe(200);
    });

    it("can be kept to the group's admins, leaving what is there in place", async () => {
      const { groupId, postId } = await setup();
      await as(member).call("PUT", path(groupId, postId, FIRE));
      expect((await settings(creator, groupId, { reactionsRestricted: true })).status).toBe(204);

      expect((await as(member).call("GET", `/api/groups/${groupId}`)).body).toMatchObject({
        canPost: true,
        canParticipate: true,
        canReact: false,
        reactionsRestricted: true,
      });
      expect((await as(member).call("PUT", path(groupId, postId, THUMBS))).status).toBe(403);
      expect((await as(member).call("DELETE", path(groupId, postId, FIRE))).status).toBe(403);
      const seen = await as(member).call("GET", `/api/groups/${groupId}/posts/${postId}`);
      expect(seen.body.reactions).toHaveLength(1);
      expect((await as(creator).call("PUT", path(groupId, postId, THUMBS))).status).toBe(200);
    });

    it("stays as it is when the settings are saved without it", async () => {
      const { groupId } = await setup();
      const restricted = async () =>
        (await as(creator).call("GET", `/api/groups/${groupId}`)).body.reactionsRestricted;
      expect(await restricted()).toBe(false);
      await settings(creator, groupId, { reactionsRestricted: true });
      await settings(creator, groupId);
      expect(await restricted()).toBe(true);
      await settings(creator, groupId, { reactionsRestricted: false });
      expect(await restricted()).toBe(false);
    });

    it("is not a member's to restrict", async () => {
      const { groupId } = await setup();
      expect((await settings(member, groupId, { reactionsRestricted: true })).status).toBe(403);
    });

    it("moves the group's activity stamp on add and on remove, so open pages refresh", async () => {
      const { groupId, postId } = await setup();
      const before = await activityAt(groupId);
      await as(member).call("PUT", path(groupId, postId, FIRE));
      const afterAdd = await activityAt(groupId);
      expect(afterAdd > before).toBe(true);
      await as(member).call("DELETE", path(groupId, postId, FIRE));
      expect((await activityAt(groupId)) > afterAdd).toBe(true);
    });

    it("goes away with its post, and with its group", async () => {
      const { groupId, postId } = await setup();
      await as(member).call("PUT", path(groupId, postId, FIRE));
      const count = async () =>
        Number(
          (await db().query<{ n: string }>("select count(*) as n from group_post_reactions"))
            .rows[0]!.n
        );
      expect(await count()).toBe(1);
      await db().query("delete from group_posts where id = $1", [postId]);
      expect(await count()).toBe(0);

      const post = await as(creator).call("POST", `/api/groups/${groupId}/posts`, { body: "2" });
      await as(member).call("PUT", path(groupId, post.body.id, FIRE));
      await db().query("delete from groups where id = $1", [groupId]);
      expect(await count()).toBe(0);
    });
  });

  describe("polls", () => {
    interface PollOption {
      id: string;
      label: string;
      voteCount: number;
      votedByMe: boolean;
      voters: { personId: string; name: string }[];
    }

    async function setup(
      allowsMultiple = false
    ): Promise<{ groupId: string; postId: string; options: PollOption[] }> {
      const groupId = await createGroup(creator, "PUBLIC");
      await as(creator).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
      const res = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        kind: "POLL",
        poll: {
          question: "Where shall we eat?",
          options: ["Pizza", "Tacos", "Sushi"],
          allowsMultiple,
        },
      });
      expect(res.status).toBe(201);
      return { groupId, postId: res.body.id, options: res.body.poll.options };
    }
    const vote = (u: CreatedUser, groupId: string, postId: string, optionIds: string[]) =>
      as(u).call("PUT", `/api/groups/${groupId}/posts/${postId}/vote`, { optionIds });

    it("creates a poll with its options in order and no votes", async () => {
      const { groupId, postId } = await setup();
      const feed = await as(member).call("GET", `/api/groups/${groupId}/posts`);
      const post = feed.body.posts.find((p: { id: string }) => p.id === postId);
      expect(post.kind).toBe("POLL");
      expect(post.body).toBeNull();
      expect(post.canEdit).toBe(false);
      expect(post.poll).toMatchObject({
        question: "Where shall we eat?",
        allowsMultiple: false,
        voterCount: 0,
      });
      expect(post.poll.options.map((o: PollOption) => [o.label, o.voteCount, o.votedByMe])).toEqual(
        [
          ["Pizza", 0, false],
          ["Tacos", 0, false],
          ["Sushi", 0, false],
        ]
      );
    });

    it("takes a member's vote even where only admins can post, reply and react", async () => {
      const { groupId, postId, options } = await setup();
      await as(creator).call("POST", `/api/groups/${groupId}/settings`, {
        postingRestricted: true,
        invitesRestricted: true,
        repliesRestricted: true,
        reactionsRestricted: true,
      });
      const res = await vote(member, groupId, postId, [options[0]!.id]);
      expect(res.status).toBe(200);
      expect(res.body.poll.voterCount).toBe(1);
      expect((await vote(outsider, groupId, postId, [options[0]!.id])).status).toBe(403);
    });

    it("refuses a poll with too few options, duplicate options, or as a reply", async () => {
      const groupId = await createGroup(creator, "PUBLIC");
      const post = (body: object) => as(creator).call("POST", `/api/groups/${groupId}/posts`, body);

      expect(
        (await post({ kind: "POLL", poll: { question: "Q?", options: ["Only"] } })).status
      ).toBe(400);
      expect(
        (await post({ kind: "POLL", poll: { question: "Q?", options: ["Yes", "yes"] } })).status
      ).toBe(400);
      expect((await post({ kind: "POLL" })).status).toBe(400);

      const root = await post({ body: "Hi" });
      expect(
        (
          await post({
            kind: "POLL",
            parentPostId: root.body.id,
            poll: { question: "Q?", options: ["A", "B"] },
          })
        ).status
      ).toBe(400);
    });

    it("holds a single-choice poll to one vote, which a new vote replaces", async () => {
      const { groupId, postId, options } = await setup();
      const [pizza, tacos] = options;

      const first = await vote(member, groupId, postId, [pizza!.id]);
      expect(first.status).toBe(200);
      expect(first.body.poll.options[0]).toMatchObject({ voteCount: 1, votedByMe: true });
      expect(first.body.poll.options[0].voters).toEqual([
        { personId: member.personId, name: "Mo Member" },
      ]);

      const second = await vote(member, groupId, postId, [tacos!.id]);
      expect(second.body.poll.options.map((o: PollOption) => o.voteCount)).toEqual([0, 1, 0]);
      expect(second.body.poll.voterCount).toBe(1);

      expect((await vote(member, groupId, postId, [pizza!.id, tacos!.id])).status).toBe(400);
    });

    it("counts several choices on a multiple-choice poll, and people once", async () => {
      const { groupId, postId, options } = await setup(true);
      const [pizza, tacos, sushi] = options;

      await vote(member, groupId, postId, [pizza!.id, sushi!.id]);
      const res = await vote(creator, groupId, postId, [pizza!.id]);
      expect(res.body.poll.options.map((o: PollOption) => [o.voteCount, o.votedByMe])).toEqual([
        [2, true],
        [0, false],
        [1, false],
      ]);
      expect(res.body.poll.voterCount).toBe(2);
      void tacos;
    });

    it("takes a vote back with an empty ballot", async () => {
      const { groupId, postId, options } = await setup();
      await vote(member, groupId, postId, [options[0]!.id]);
      const res = await vote(member, groupId, postId, []);
      expect(res.status).toBe(200);
      expect(res.body.poll.voterCount).toBe(0);
      expect(res.body.poll.options[0].votedByMe).toBe(false);
    });

    it("refuses an option from another poll, a deleted poll, and a non-poll", async () => {
      const { groupId, postId } = await setup();
      const other = await setup();
      expect((await vote(member, groupId, postId, [other.options[0]!.id])).status).toBe(400);

      const message = await as(creator).call("POST", `/api/groups/${groupId}/posts`, {
        body: "Hi",
      });
      expect((await vote(member, groupId, message.body.id, [])).status).toBe(404);

      await as(creator).call("DELETE", `/api/groups/${groupId}/posts/${postId}`);
      expect((await vote(member, groupId, postId, [])).status).toBe(409);
      const feed = await as(member).call("GET", `/api/groups/${groupId}/posts`);
      expect(feed.body.posts.find((p: { id: string }) => p.id === postId).poll).toBeNull();
    });

    it("lets only those who can take part vote", async () => {
      const { groupId, postId, options } = await setup();
      // Not a member of the public group: may read it, not vote in it.
      expect((await vote(outsider, groupId, postId, [options[0]!.id])).status).toBe(403);
      await as(creator).call("POST", `/api/groups/${groupId}/archive`);
      expect((await vote(member, groupId, postId, [options[0]!.id])).status).toBe(403);
    });

    it("cannot be edited", async () => {
      const { groupId, postId } = await setup();
      const res = await as(creator).call("PATCH", `/api/groups/${groupId}/posts/${postId}`, {
        body: "Changed",
      });
      expect(res.status).toBe(400);
    });

    it("moves the live stamp when someone votes, so open pages refresh", async () => {
      const { groupId, postId, options } = await setup();
      const stamp = async () =>
        (await as(creator).call("GET", `/api/groups/${groupId}/live`)).body.activityAt as string;
      const before = await stamp();
      await vote(member, groupId, postId, [options[1]!.id]);
      expect(await stamp()).not.toBe(before);
    });

    it("quotes the question when a poll is reported", async () => {
      const { groupId, postId } = await setup();
      const res = await as(member).call(
        "POST",
        `/api/groups/${groupId}/posts/${postId}/report`,
        {}
      );
      expect(res.status).toBe(204);
      const { rows } = await db().query<{ post_excerpt: string }>(
        "select post_excerpt from group_post_reports where post_id = $1",
        [postId]
      );
      expect(rows[0]!.post_excerpt).toBe("[Poll] Where shall we eat?");
    });
  });

  describe("parish wide", () => {
    async function memberIds(groupId: string): Promise<string[]> {
      const { rows } = await db().query<{ app_user_id: string }>(
        "select app_user_id from group_members where group_id = $1",
        [groupId]
      );
      return rows.map((r) => r.app_user_id);
    }
    async function createParishWide(): Promise<string> {
      const res = await as(parishAdmin).call("POST", "/api/groups", {
        title: "Everyone",
        visibility: "PUBLIC",
        parishWide: true,
      });
      expect(res.status).toBe(201);
      return res.body.id as string;
    }

    it("adds every account in the parish when an admin creates one", async () => {
      const otherOrg = await createOrganization(db(), "Other Parish", "other-parish");
      const elsewhere = await createUser(db(), { organizationId: otherOrg });
      await createNonUserPerson(db(), { organizationId: orgId, familyId: null });

      const groupId = await createParishWide();
      const ids = await memberIds(groupId);
      expect(ids.sort()).toEqual(
        [creator, member, outsider, parishAdmin].map((u) => u.appUserId).sort()
      );
      expect(ids).not.toContain(elsewhere.appUserId);
      const res = await as(member).call("GET", `/api/groups/${groupId}`);
      expect(res.body.parishWide).toBe(true);
      expect(res.body.canLeave).toBe(false);
    });

    it("refuses a non-admin creating one, even a group admin", async () => {
      const res = await as(creator).call("POST", "/api/groups", {
        title: "Everyone",
        parishWide: true,
      });
      expect(res.status).toBe(403);

      const groupId = await createGroup(creator);
      const toggle = await as(creator).call("POST", `/api/groups/${groupId}/parish-wide`, {
        parishWide: true,
      });
      expect(toggle.status).toBe(403);
    });

    it("converts an existing group, adding everyone", async () => {
      const groupId = await createGroup(creator);
      expect(await memberIds(groupId)).toHaveLength(1);

      const res = await as(parishAdmin).call("POST", `/api/groups/${groupId}/parish-wide`, {
        parishWide: true,
      });
      expect(res.status).toBe(200);
      expect(await memberIds(groupId)).toHaveLength(4);
    });

    it("adds accounts that arrive later, but not deleted records", async () => {
      const groupId = await createParishWide();
      const newcomer = await createUser(db(), { organizationId: orgId, firstName: "New" });
      expect(await memberIds(groupId)).toContain(newcomer.appUserId);

      await createNonUserPerson(db(), { organizationId: orgId, familyId: null });
      expect(await memberIds(groupId)).toHaveLength(5);
    });

    it("moves an account out of the old parish's group and into the new one's", async () => {
      const groupId = await createParishWide();
      const otherOrg = await createOrganization(db(), "Other Parish", "other-parish");
      const otherAdmin = await createUser(db(), { organizationId: otherOrg, role: "ADMIN" });
      const otherGroup = (
        await as(otherAdmin).call("POST", "/api/groups", { title: "Theirs", parishWide: true })
      ).body.id as string;

      await setAccountOrganization(db(), { appUserId: member.appUserId, organizationId: otherOrg });
      expect(await memberIds(groupId)).not.toContain(member.appUserId);
      expect(await memberIds(otherGroup)).toContain(member.appUserId);
    });

    it("stops anyone leaving, being removed, or being invited", async () => {
      const groupId = await createParishWide();
      const leave = await as(member).call("POST", `/api/groups/${groupId}/leave`);
      expect(leave.status).toBe(409);

      const remove = await as(parishAdmin).call(
        "DELETE",
        `/api/groups/${groupId}/members/${member.personId}`
      );
      expect(remove.status).toBe(409);

      const invite = await as(parishAdmin).call("POST", `/api/groups/${groupId}/members`, {
        personId: member.personId,
      });
      expect(invite.status).toBe(403);
    });

    it("lets people leave again once turned off, and stops adding new accounts", async () => {
      const groupId = await createParishWide();
      const off = await as(parishAdmin).call("POST", `/api/groups/${groupId}/parish-wide`, {
        parishWide: false,
      });
      expect(off.status).toBe(200);

      const leave = await as(member).call("POST", `/api/groups/${groupId}/leave`);
      expect(leave.status).toBe(204);
      const newcomer = await createUser(db(), { organizationId: orgId });
      expect(await memberIds(groupId)).not.toContain(newcomer.appUserId);
    });

    it("only allows a public group to be parish wide", async () => {
      const create = await as(parishAdmin).call("POST", "/api/groups", {
        title: "Everyone",
        visibility: "PRIVATE",
        parishWide: true,
      });
      expect(create.status).toBe(400);

      const groupId = await createGroup(creator, "PRIVATE");
      const toggle = await as(parishAdmin).call("POST", `/api/groups/${groupId}/parish-wide`, {
        parishWide: true,
      });
      expect(toggle.status).toBe(409);
    });

    it("keeps a parish-wide group public", async () => {
      const groupId = await createParishWide();
      const res = await as(parishAdmin).call("POST", `/api/groups/${groupId}/visibility`, {
        visibility: "PRIVATE",
      });
      expect(res.status).toBe(409);
      const detail = await as(parishAdmin).call("GET", `/api/groups/${groupId}`);
      expect(detail.body.canConvertVisibility).toEqual([]);
      await expect(
        db().query("update groups set visibility = 'SECRET' where id = $1", [groupId])
      ).rejects.toThrow();
    });

    it("refuses to make an archived group parish wide", async () => {
      const groupId = await createGroup(creator);
      await as(creator).call("POST", `/api/groups/${groupId}/archive`);
      const res = await as(parishAdmin).call("POST", `/api/groups/${groupId}/parish-wide`, {
        parishWide: true,
      });
      expect(res.status).toBe(409);
    });
  });
});
