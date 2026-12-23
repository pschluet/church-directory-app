import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";
import { closeDatabase, resetTables, testDb } from "./helpers/testDb";
import { client } from "./helpers/request";
import { createOrganization, createUser, type CreatedUser } from "./helpers/fixtures";
import { FRIEND_EMAIL_GRACE_MS, sendPendingFriendEmails } from "../src/services/friend-email";
import { renderFriendEmail, type sendFriendEmail } from "../src/email";
import { normalizeFriendEmail, parseFriendEmails, type FriendEmailEntry } from "../src/types";
import { createApp } from "../src/api";

/**
 * The Friends email list: keeping it, choosing what goes to it, and sending.
 * See V42__friends_email_list.sql.
 */

const hasDb = inject("hasDatabase");
const SITE = "https://directory.test";

describe("parsing pasted addresses", () => {
  const bare = (email: string) => ({ email, firstName: null, lastName: null });

  it("splits on commas, semicolons, new lines and spaces between bare addresses", () => {
    expect(parseFriendEmails("a@x.org, b@x.org;c@x.org\nd@x.org e@x.org")).toEqual(
      ["a@x.org", "b@x.org", "c@x.org", "d@x.org", "e@x.org"].map(bare)
    );
  });

  it("reads a named address, alone or among others", () => {
    expect(parseFriendEmails("Ann Smith <ann@x.org>, bob@x.org\nCy <cy@x.org>")).toEqual([
      { email: "Ann Smith <ann@x.org>", firstName: "Ann", lastName: "Smith" },
      bare("bob@x.org"),
      { email: "Cy <cy@x.org>", firstName: "Cy", lastName: null },
    ]);
  });

  it("reads one person per line, as typed or pasted from spreadsheet columns", () => {
    expect(
      parseFriendEmails(
        "Ann, Smith, ann@x.org\nBob\tJones\tbob@x.org\ncy@x.org; Cy; Brown\nMary Ann Lee, mal@x.org"
      )
    ).toEqual([
      { email: "ann@x.org", firstName: "Ann", lastName: "Smith" },
      { email: "bob@x.org", firstName: "Bob", lastName: "Jones" },
      { email: "cy@x.org", firstName: "Cy", lastName: "Brown" },
      { email: "mal@x.org", firstName: "Mary", lastName: "Ann Lee" },
    ]);
  });

  it("hands back what is not an address, for the route to report", () => {
    expect(parseFriendEmails("nope\nann@x, also-nope")).toEqual([
      bare("nope"),
      bare("ann@x"),
      bare("also-nope"),
    ]);
  });

  it("normalises to a lower-case bare address, or null", () => {
    expect(normalizeFriendEmail("  Ann Smith <Ann@X.org> ")).toBe("ann@x.org");
    expect(normalizeFriendEmail("mailto:bob@x.org")).toBe("bob@x.org");
    expect(normalizeFriendEmail("not an address")).toBeNull();
  });
});

describe("the friend email", () => {
  it("has no button into the app, says why it came, and can be unsubscribed from", () => {
    const email = renderFriendEmail({
      organizationName: "All Saints",
      label: "Message",
      heading: "Parish News",
      context: "From Ada Admin",
      subject: "Parish News: a message from Ada Admin",
      content: {
        body: "Fish fry **Friday**",
        bodyFormat: "rich",
        event: null,
        poll: null,
        attachments: { images: 0, files: [] },
        truncated: false,
      },
      unsubscribeUrl: `${SITE}/unsubscribe?friend=t`,
      oneClickUnsubscribeUrl: `${SITE}/api/public/friend-unsubscribe?token=t`,
    });
    expect(email.html).toContain("<strong>Friday</strong>");
    expect(email.html).toContain("added you to its Friends email list");
    expect(email.html).not.toContain("Open the");
    expect(email.text).toContain(`Stop these emails: ${SITE}/unsubscribe?friend=t`);
    expect(email.headers).toContainEqual({
      name: "List-Unsubscribe",
      value: `<${SITE}/api/public/friend-unsubscribe?token=t>`,
    });
  });
});

describe("photos and files in the friend email", () => {
  const render = () =>
    renderFriendEmail({
      organizationName: "All Saints",
      label: "Message",
      heading: "Parish News",
      context: null,
      subject: "Parish News",
      content: {
        body: "See attached",
        bodyFormat: "rich",
        event: null,
        poll: null,
        attachments: {
          images: 0,
          files: [],
          public: {
            images: [
              { url: `${SITE}/api/public/friend-attachments/img`, width: 1600, height: 1200 },
            ],
            files: [
              {
                name: "Bulletin <May>.pdf",
                url: `${SITE}/api/public/friend-attachments/f`,
                byteSize: 250_000,
              },
            ],
          },
        },
        truncated: false,
      },
      unsubscribeUrl: `${SITE}/unsubscribe?friend=t`,
      oneClickUnsubscribeUrl: `${SITE}/api/public/friend-unsubscribe?token=t`,
    });

  it("shows each photo in the email, scaled to fit", () => {
    const { html } = render();
    expect(html).toContain(
      `<img src="${SITE}/api/public/friend-attachments/img" width="536" height="402"`
    );
    expect(html).not.toContain("open the app");
  });

  it("links each file by name and size", () => {
    const { html, text } = render();
    expect(html).toContain(`href="${SITE}/api/public/friend-attachments/f"`);
    expect(html).toContain("Bulletin &lt;May&gt;.pdf");
    expect(html).toContain("(244 KB)");
    expect(text).toContain(`[Photo: ${SITE}/api/public/friend-attachments/img]`);
    expect(text).toContain(
      `[File: Bulletin <May>.pdf (244 KB) ${SITE}/api/public/friend-attachments/f]`
    );
  });
});

describe.skipIf(!hasDb)("Friends email list", () => {
  const db = () => testDb();
  const as = (u: CreatedUser) => client(db(), { sub: u.cognitoSub, email: u.email });
  const anonymous = () => client(db(), null);

  let org: string;
  let otherOrg: string;
  let admin: CreatedUser;
  let superAdmin: CreatedUser;
  let member: CreatedUser;
  let reviewer: CreatedUser;
  let otherAdmin: CreatedUser;

  beforeEach(async () => {
    await resetTables();
    org = await createOrganization(db(), "All Saints", "all-saints");
    otherOrg = await createOrganization(db(), "St Mary", "st-mary");
    admin = await createUser(db(), {
      organizationId: org,
      role: "ADMIN",
      email: "admin@a.test",
      firstName: "Ada",
      lastName: "Admin",
    });
    superAdmin = await createUser(db(), {
      organizationId: otherOrg,
      role: "SUPER_ADMIN",
      email: "super@a.test",
    });
    member = await createUser(db(), {
      organizationId: org,
      email: "member@a.test",
      firstName: "Mary",
      lastName: "Smith",
    });
    reviewer = await createUser(db(), {
      organizationId: org,
      role: "PRAYER_REQUEST_ADMIN",
      email: "reviewer@a.test",
    });
    otherAdmin = await createUser(db(), {
      organizationId: otherOrg,
      role: "ADMIN",
      email: "other-admin@a.test",
    });
  });

  afterAll(closeDatabase);

  /** An anonymous GET, with the redirect left for the caller to read. */
  const fetchPublic = (path: string) => createApp(db()).request(path, { method: "GET" }, {});

  const LIST = "/api/organizations/current/friend-emails";
  const add = (u: CreatedUser, friends: (string | FriendEmailEntry)[], path = LIST) =>
    as(u).call("POST", path, {
      friends: friends.map((f) => (typeof f === "string" ? { email: f } : f)),
    });

  /** Sends whatever is due as of `ahead` ms from now, recording each email. */
  async function runSender(ahead = FRIEND_EMAIL_GRACE_MS + 1000) {
    const sent: { to: string; params: Parameters<typeof sendFriendEmail>[1] }[] = [];
    const result = await sendPendingFriendEmails(db(), {
      now: new Date(Date.now() + ahead),
      siteUrl: SITE,
      deadline: Date.now() + 30_000,
      send: async (to, params) => {
        sent.push({ to, params });
      },
      sleep: async () => {},
    });
    return { result, sent };
  }

  async function createGroup(): Promise<string> {
    const res = await as(admin).call("POST", "/api/groups", {
      title: "Parish News",
      visibility: "PUBLIC",
    });
    expect(res.status).toBe(201);
    await as(member).call("POST", `/api/groups/${res.body.id}/members`, {
      personIds: [member.personId],
    });
    return res.body.id as string;
  }

  describe("keeping the list", () => {
    it("adds one at a time or in bulk, and reports every entry", async () => {
      const first = await add(admin, ["ann@x.org"]);
      expect(first.status).toBe(200);
      expect(first.body).toEqual({
        added: ["ann@x.org"],
        alreadyOnList: [],
        unsubscribed: [],
        invalid: [],
      });

      const bulk = await add(admin, [
        "ANN@x.org",
        { email: "Bob Jones <bob@x.org>", firstName: "Bob", lastName: "Jones" },
        "nope",
        "bob@x.org",
      ]);
      expect(bulk.body).toEqual({
        added: ["bob@x.org"],
        alreadyOnList: ["ann@x.org"],
        unsubscribed: [],
        invalid: ["nope"],
      });

      const list = await as(admin).call("GET", LIST);
      // Named people by last name, then the bare addresses.
      expect(list.body.friendEmails.map((f: { email: string }) => f.email)).toEqual([
        "bob@x.org",
        "ann@x.org",
      ]);
    });

    it("keeps a first and last name, both optional", async () => {
      await add(admin, [
        { email: "zed@x.org", firstName: " Ann ", lastName: "Smith" },
        { email: "bob@x.org", firstName: "", lastName: "Jones" },
        "cy@x.org",
      ]);
      const list = await as(admin).call("GET", LIST);
      expect(
        list.body.friendEmails.map((f: { email: string; firstName: string; lastName: string }) => [
          f.firstName,
          f.lastName,
          f.email,
        ])
      ).toEqual([
        [null, "Jones", "bob@x.org"],
        ["Ann", "Smith", "zed@x.org"],
        [null, null, "cy@x.org"],
      ]);
    });

    it("fills in a missing name when an address is added again, but keeps one it has", async () => {
      await add(admin, ["ann@x.org", { email: "bob@x.org", firstName: "Robert" }]);
      const again = await add(admin, [
        { email: "ann@x.org", firstName: "Ann", lastName: "Smith" },
        { email: "bob@x.org", firstName: "Bob", lastName: "Jones" },
      ]);
      expect(again.body.alreadyOnList).toEqual(["ann@x.org", "bob@x.org"]);
      const list = await as(admin).call("GET", LIST);
      expect(
        list.body.friendEmails.map((f: { firstName: string; lastName: string }) => [
          f.firstName,
          f.lastName,
        ])
      ).toEqual([
        ["Robert", "Jones"],
        ["Ann", "Smith"],
      ]);
    });

    it("changes the name on an address, audited", async () => {
      await add(admin, ["ann@x.org"]);
      const id = (await as(admin).call("GET", LIST)).body.friendEmails[0].id;
      const res = await as(admin).call("PATCH", `${LIST}/${id}`, {
        firstName: "Ann",
        lastName: " ",
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ email: "ann@x.org", firstName: "Ann", lastName: null });
      const { rows } = await db().query<{ changes: unknown }>(
        "select changes from audit_log where action = 'organization.updateFriendEmail'"
      );
      expect(rows.map((r) => r.changes)).toEqual([
        { email: "ann@x.org", firstName: "Ann", lastName: null },
      ]);

      expect((await as(otherAdmin).call("PATCH", `${LIST}/${id}`, { firstName: "X" })).status).toBe(
        404
      );
      expect((await as(member).call("PATCH", `${LIST}/${id}`, { firstName: "X" })).status).toBe(
        403
      );
    });

    it("is audited", async () => {
      await add(admin, ["ann@x.org"]);
      const { rows } = await db().query<{ action: string }>(
        "select action from audit_log where action like 'organization.%FriendEmail%'"
      );
      expect(rows.map((r) => r.action)).toEqual(["organization.addFriendEmails"]);
    });

    it("removes an address", async () => {
      await add(admin, ["ann@x.org"]);
      const list = await as(admin).call("GET", LIST);
      const id = list.body.friendEmails[0].id;
      expect((await as(admin).call("DELETE", `${LIST}/${id}`)).status).toBe(204);
      expect((await as(admin).call("GET", LIST)).body.friendEmails).toEqual([]);
    });

    it("is each parish's own", async () => {
      await add(admin, ["ann@x.org"]);
      const theirs = await as(otherAdmin).call("GET", LIST);
      expect(theirs.body.friendEmails).toEqual([]);
      const id = (await as(admin).call("GET", LIST)).body.friendEmails[0].id;
      expect((await as(otherAdmin).call("DELETE", `${LIST}/${id}`)).status).toBe(404);
    });

    it("is kept by a super admin for the church they choose", async () => {
      const res = await add(superAdmin, ["ann@x.org"], `${LIST}?orgId=${org}`);
      expect(res.body.added).toEqual(["ann@x.org"]);
      expect((await as(admin).call("GET", LIST)).body.friendEmails).toHaveLength(1);
    });

    it("is closed to members", async () => {
      expect((await as(member).call("GET", LIST)).status).toBe(403);
      expect((await add(member, ["ann@x.org"])).status).toBe(403);
    });

    it("is closed to a Friends list sender, who may only send to it", async () => {
      const sender = await createUser(db(), {
        organizationId: org,
        roles: ["FRIEND_LIST_SENDER"],
      });
      expect((await as(sender).call("GET", LIST)).status).toBe(403);
      expect((await add(sender, ["ann@x.org"])).status).toBe(403);
    });

    it("counts subscribed addresses on /me", async () => {
      await add(admin, ["ann@x.org", "bob@x.org"]);
      expect((await as(member).call("GET", "/api/me")).body.friendsListCount).toBe(2);
    });
  });

  describe("unsubscribing", () => {
    async function tokenOf(email: string): Promise<string> {
      const { rows } = await db().query<{ token: string }>(
        "select unsubscribe_token as token from friend_emails where email = $1",
        [email]
      );
      return rows[0]!.token;
    }

    it("stops the emails, and is not undone by adding the address again", async () => {
      await add(admin, ["ann@x.org"]);
      const res = await anonymous().call(
        "POST",
        `/api/public/friend-unsubscribe?token=${await tokenOf("ann@x.org")}`
      );
      expect(res.status).toBe(204);

      const again = await add(admin, ["ann@x.org"]);
      expect(again.body.unsubscribed).toEqual(["ann@x.org"]);
      const list = await as(admin).call("GET", LIST);
      expect(list.body.friendEmails[0].unsubscribedAt).not.toBeNull();
      expect((await as(member).call("GET", "/api/me")).body.friendsListCount).toBe(0);

      // Nor by removing it first: the record of their opt-out stays.
      const removed = await as(admin).call("DELETE", `${LIST}/${list.body.friendEmails[0].id}`);
      expect(removed.status).toBe(409);
    });

    it("lists the unsubscribed after everyone still subscribed", async () => {
      await add(admin, [
        { email: "ann@x.org", firstName: "Ann", lastName: "Adams" },
        { email: "bob@x.org", firstName: "Bob", lastName: "Brown" },
        "cy@x.org",
        { email: "dee@x.org", firstName: "Dee", lastName: "Drew" },
      ]);
      // Out of name order, so the order they left in is seen not to matter.
      for (const email of ["bob@x.org", "ann@x.org"]) {
        await anonymous().call(
          "POST",
          `/api/public/friend-unsubscribe?token=${await tokenOf(email)}`
        );
      }
      const list = await as(admin).call("GET", LIST);
      expect(list.body.friendEmails.map((f: { email: string }) => f.email)).toEqual([
        "dee@x.org",
        "cy@x.org",
        "ann@x.org",
        "bob@x.org",
      ]);
    });

    it("answers 204 to a token it does not know", async () => {
      const res = await anonymous().call(
        "POST",
        "/api/public/friend-unsubscribe?token=00000000-0000-4000-8000-000000000000"
      );
      expect(res.status).toBe(204);
    });
  });

  describe("group messages", () => {
    let groupId: string;
    beforeEach(async () => {
      groupId = await createGroup();
      await add(admin, ["ann@x.org", "bob@x.org"]);
    });

    const post = (u: CreatedUser, body: Record<string, unknown>) =>
      as(u).call("POST", `/api/groups/${groupId}/posts`, body);

    it("sends an admin's message to the list after the grace period", async () => {
      const res = await post(admin, { body: "Fish fry Friday", sendToFriends: true });
      expect(res.status).toBe(201);
      expect(res.body.friendsEmail).toEqual({ status: "PENDING", recipients: 0 });

      // Not yet: still inside the grace period.
      expect((await runSender(0)).sent).toEqual([]);

      const { sent, result } = await runSender();
      expect(result).toMatchObject({ sent: 2, failed: 0 });
      expect(sent.map((s) => s.to)).toEqual(["ann@x.org", "bob@x.org"]);
      expect(sent[0]!.params).toMatchObject({
        organizationName: "All Saints",
        heading: "Parish News",
        context: "From Ada Admin",
        subject: "Parish News: a message from Ada Admin",
      });
      expect(sent[0]!.params.content.body).toBe("Fish fry Friday");
      expect(sent[0]!.params.unsubscribeUrl).toMatch(/\/unsubscribe\?friend=/);

      const feed = await as(member).call("GET", `/api/groups/${groupId}/posts`);
      const shown = feed.body.posts.find((p: { id: string }) => p.id === res.body.id);
      expect(shown.friendsEmail).toEqual({ status: "SENT", recipients: 2 });

      // And never twice.
      expect((await runSender()).sent).toEqual([]);
    });

    it("leaves an ordinary message alone", async () => {
      const res = await post(admin, { body: "Members only" });
      expect(res.body.friendsEmail).toBeNull();
      expect((await runSender()).sent).toEqual([]);
    });

    it("sends the message as edited, and not at all once deleted", async () => {
      const edited = await post(admin, { body: "Fish fry Fridya", sendToFriends: true });
      await as(admin).call("PATCH", `/api/groups/${groupId}/posts/${edited.body.id}`, {
        body: "Fish fry Friday",
      });
      const deleted = await post(admin, { body: "Oops", sendToFriends: true });
      await as(admin).call("DELETE", `/api/groups/${groupId}/posts/${deleted.body.id}`);

      const { sent, result } = await runSender();
      expect(sent.map((s) => s.params.content.body)).toEqual([
        "Fish fry Friday",
        "Fish fry Friday",
      ]);
      expect(result.abandoned).toBe(1);
    });

    it("skips an address that unsubscribed before its turn", async () => {
      await post(admin, { body: "Fish fry Friday", sendToFriends: true });
      await db().query(
        "update friend_emails set unsubscribed_at = now() where email = 'bob@x.org'"
      );
      expect((await runSender()).sent.map((s) => s.to)).toEqual(["ann@x.org"]);
    });

    it("picks up where a failed run left off", async () => {
      await post(admin, { body: "Fish fry Friday", sendToFriends: true });
      const first = await sendPendingFriendEmails(db(), {
        now: new Date(Date.now() + FRIEND_EMAIL_GRACE_MS + 1000),
        siteUrl: SITE,
        deadline: Date.now() + 30_000,
        send: async (to) => {
          if (to === "bob@x.org") throw new Error("SES said no");
        },
        sleep: async () => {},
      });
      expect(first).toMatchObject({ sent: 1, failed: 1 });
      expect((await runSender()).sent.map((s) => s.to)).toEqual(["bob@x.org"]);
    });

    it("is refused to a plain member and to a prayer request admin", async () => {
      for (const u of [member, reviewer]) {
        await as(admin).call("POST", `/api/groups/${groupId}/members`, { personId: u.personId });
        const res = await post(u, { body: "Hi all", sendToFriends: true });
        expect(res.status).toBe(403);
        expect(res.body.error).toMatch(/Friends list/);
      }
    });

    it("is open to a Friends list sender, alone or alongside prayer request admin", async () => {
      for (const roles of [
        ["FRIEND_LIST_SENDER"],
        ["PRAYER_REQUEST_ADMIN", "FRIEND_LIST_SENDER"],
      ] as const) {
        const sender = await createUser(db(), { organizationId: org, roles: [...roles] });
        await as(admin).call("POST", `/api/groups/${groupId}/members`, {
          personId: sender.personId,
        });
        const res = await post(sender, { body: "Hi all", sendToFriends: true });
        expect(res.status).toBe(201);
        expect(res.body.friendsEmail).toEqual({ status: "PENDING", recipients: 0 });
      }
    });

    it("is refused for anything but a plain top-level message", async () => {
      const parent = await post(admin, { body: "Hello" });
      const reply = await post(admin, {
        body: "Reply",
        parentPostId: parent.body.id,
        sendToFriends: true,
      });
      expect(reply.status).toBe(400);

      const poll = await post(admin, {
        kind: "POLL",
        poll: { question: "Fish?", options: ["Yes", "No"], allowsMultiple: false },
        sendToFriends: true,
      });
      expect(poll.status).toBe(400);

      const wordless = await post(admin, {
        attachments: [image("01")],
        sendToFriends: true,
      });
      expect(wordless.status).toBe(400);
    });

    const image = (suffix: string) => ({
      kind: "IMAGE",
      photoKey: `photos/${org}/group-post/${admin.personId}/01TESTULID00000000000000${suffix}/`,
      filename: "fish.jpg",
      contentType: "image/webp",
      byteSize: 1000,
      width: 800,
      height: 600,
    });
    const file = (suffix: string) => ({
      kind: "FILE",
      photoKey: `photos/${org}/group-post/${admin.personId}/01TESTULID00000000000000${suffix}/`,
      filename: "Bulletin.pdf",
      contentType: "application/pdf",
      byteSize: 2048,
    });

    async function tokensOf(postId: string): Promise<string[]> {
      const { rows } = await db().query<{ public_token: string }>(
        "select public_token from group_post_attachments where post_id = $1 order by position",
        [postId]
      );
      return rows.map((r) => r.public_token);
    }

    it("shows its photos and links its files, through public links", async () => {
      const res = await post(admin, {
        body: "This week",
        attachments: [image("01"), file("02")],
        sendToFriends: true,
      });
      expect(res.status).toBe(201);
      const [imageToken, fileToken] = await tokensOf(res.body.id);

      const { sent } = await runSender();
      expect(sent[0]!.params.content.attachments.public).toEqual({
        images: [
          { url: `${SITE}/api/public/friend-attachments/${imageToken}`, width: 800, height: 600 },
        ],
        files: [
          {
            name: "Bulletin.pdf",
            url: `${SITE}/api/public/friend-attachments/${fileToken}`,
            byteSize: 2048,
          },
        ],
      });

      // Open to anybody: the photo's full rendition, the file itself.
      const img = await fetchPublic(`/api/public/friend-attachments/${imageToken}`);
      expect(img.status).toBe(302);
      expect(img.headers.get("location")).toBe(`/${image("01").photoKey}full`);
      const doc = await fetchPublic(`/api/public/friend-attachments/${fileToken}`);
      expect(doc.status).toBe(302);
      expect(doc.headers.get("location")).toBe(`/${file("02").photoKey}file`);

      // Until the message is deleted.
      await as(admin).call("DELETE", `/api/groups/${groupId}/posts/${res.body.id}`);
      expect((await fetchPublic(`/api/public/friend-attachments/${imageToken}`)).status).toBe(404);
      expect((await fetchPublic(`/api/public/friend-attachments/${fileToken}`)).status).toBe(404);
    });

    it("shows a photo's JPEG copy where one was uploaded", async () => {
      const withCopy = { ...image("05"), emailCopy: true };
      // A FILE claiming a copy is not believed: there is no picture to copy.
      const fileClaim = { ...file("06"), emailCopy: true };
      const res = await post(admin, {
        body: "This week",
        attachments: [withCopy, image("07"), fileClaim],
        sendToFriends: true,
      });
      expect(res.status).toBe(201);
      const { rows } = await db().query<{ email_copy: boolean }>(
        "select email_copy from group_post_attachments where post_id = $1 order by position",
        [res.body.id]
      );
      expect(rows.map((r) => r.email_copy)).toEqual([true, false, false]);

      const [copied, plain, doc] = await tokensOf(res.body.id);
      const at = async (token: string | undefined) =>
        (await fetchPublic(`/api/public/friend-attachments/${token}`)).headers.get("location");
      expect(await at(copied)).toBe(`/${withCopy.photoKey}email`);
      // Older photos, uploaded with no copy, still show their WebP rendition.
      expect(await at(plain)).toBe(`/${image("07").photoKey}full`);
      expect(await at(doc)).toBe(`/${fileClaim.photoKey}file`);
    });

    it("presigns the JPEG copy when the upload asks for one", async () => {
      const res = await as(admin).call("POST", "/api/uploads/group-attachment", {
        kind: "IMAGE",
        contentType: "image/webp",
        filename: "fish.jpg",
        renditions: {
          thumb: { contentLength: 100 },
          full: { contentLength: 200 },
          email: { contentLength: 300 },
        },
      });
      expect(res.status).toBe(200);
      expect(res.body.uploadUrls.email).toBe(`/${res.body.photoKey}email`);

      const prayer = await as(member).call("POST", "/api/uploads/prayer-request-image", {
        contentType: "image/webp",
        renditions: {
          thumb: { contentLength: 100 },
          full: { contentLength: 200 },
          email: { contentLength: 300 },
        },
      });
      expect(prayer.body.uploadUrls.email).toBe(`/${prayer.body.photoKey}email`);
    });

    it("may have photos and files added while it waits to send", async () => {
      const res = await post(admin, { body: "This week", sendToFriends: true });
      const patched = await as(admin).call("PATCH", `/api/groups/${groupId}/posts/${res.body.id}`, {
        addAttachments: [file("03")],
      });
      expect(patched.status).toBe(200);
      const { sent } = await runSender();
      expect(sent[0]!.params.content.attachments.public?.files).toHaveLength(1);
    });

    it("keeps the attachments of other messages private", async () => {
      const res = await post(admin, { body: "Members only", attachments: [image("04")] });
      const [token] = await tokensOf(res.body.id);
      expect((await fetchPublic(`/api/public/friend-attachments/${token}`)).status).toBe(404);
      expect(
        (await fetchPublic("/api/public/friend-attachments/00000000-0000-4000-8000-000000000000"))
          .status
      ).toBe(404);
      expect((await fetchPublic("/api/public/friend-attachments/not-a-token")).status).toBe(404);
    });

    it("is refused when the list is empty", async () => {
      await db().query("update friend_emails set unsubscribed_at = now()");
      const res = await post(admin, { body: "Anyone?", sendToFriends: true });
      expect(res.status).toBe(409);
    });
  });

  describe("prayer requests", () => {
    beforeEach(async () => {
      await add(admin, ["ann@x.org"]);
    });

    it("is not sent unless the author asks", async () => {
      const { body } = await as(member).call("POST", "/api/prayer-requests", {
        title: "For my mother",
        body: "Surgery Thursday.",
      });
      expect(body.sendToFriends).toBe(false);
      await as(reviewer).call("POST", `/api/prayer-requests/${body.id}/approve`);
      expect((await runSender()).sent).toEqual([]);
    });

    it("waits for approval, then sends it", async () => {
      const { body } = await as(member).call("POST", "/api/prayer-requests", {
        title: "For my mother",
        body: "Surgery Thursday.",
        sendToFriends: true,
      });
      expect(body.sendToFriends).toBe(true);
      expect((await runSender()).sent).toEqual([]);

      await as(reviewer).call("POST", `/api/prayer-requests/${body.id}/approve`);
      const { sent } = await runSender(0);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.params).toMatchObject({
        label: "Prayer request",
        heading: "For my mother",
        context: "From Mary Smith",
        subject: "Prayer request: For my mother",
      });
      expect(sent[0]!.params.content).toMatchObject({
        body: "Surgery Thursday.",
        attachments: { public: { images: [], files: [] } },
      });
    });

    it("shows the request's photos once it is approved", async () => {
      const photoKey = `photos/${org}/prayer-request/${member.personId}/01ABC/`;
      const { body } = await as(member).call("POST", "/api/prayer-requests", {
        title: "For my mother",
        body: "Surgery Thursday.",
        images: [{ photoKey, width: 800, height: 600, emailCopy: true }],
        sendToFriends: true,
      });
      const { rows } = await db().query<{ public_token: string }>(
        "select public_token from prayer_request_images where prayer_request_id = $1",
        [body.id]
      );
      const token = rows[0]!.public_token;
      const link = `/api/public/friend-attachments/${token}`;

      // Not while it waits for a reviewer.
      expect((await fetchPublic(link)).status).toBe(404);

      await as(reviewer).call("POST", `/api/prayer-requests/${body.id}/approve`);
      const { sent } = await runSender(0);
      expect(sent[0]!.params.content.attachments.public).toEqual({
        images: [{ url: `${SITE}${link}`, width: 800, height: 600 }],
        files: [],
      });
      const res = await fetchPublic(link);
      expect(res.status).toBe(302);
      // Its JPEG copy, which every mail app can show.
      expect(res.headers.get("location")).toBe(`/${photoKey}email`);
    });

    it("is never sent when declined", async () => {
      const { body } = await as(member).call("POST", "/api/prayer-requests", {
        title: "For my mother",
        body: "Surgery Thursday.",
        sendToFriends: true,
      });
      await as(reviewer).call("POST", `/api/prayer-requests/${body.id}/reject`, {});
      expect((await runSender()).sent).toEqual([]);
    });

    it("drops the choice when the list is empty", async () => {
      await db().query("update friend_emails set unsubscribed_at = now()");
      const { body } = await as(reviewer).call("POST", "/api/prayer-requests", {
        title: "For the parish",
        body: "Advent.",
        sendToFriends: true,
      });
      expect(body.sendToFriends).toBe(false);
      expect((await runSender(0)).sent).toEqual([]);
    });

    it("clears the choice when the list empties before approval", async () => {
      const { body } = await as(member).call("POST", "/api/prayer-requests", {
        title: "For my mother",
        body: "Surgery Thursday.",
        sendToFriends: true,
      });
      expect(body.sendToFriends).toBe(true);
      await db().query("update friend_emails set unsubscribed_at = now()");
      const approved = await as(reviewer).call("POST", `/api/prayer-requests/${body.id}/approve`);
      expect(approved.body.sendToFriends).toBe(false);
      const { rows } = await db().query("select 1 from friend_email_sends");
      expect(rows).toHaveLength(0);
    });

    it("sends a reviewer's own request straight away", async () => {
      await as(reviewer).call("POST", "/api/prayer-requests", {
        title: "For the parish",
        body: "Advent.",
        sendToFriends: true,
      });
      expect((await runSender(0)).sent.map((s) => s.to)).toEqual(["ann@x.org"]);
    });
  });
});
