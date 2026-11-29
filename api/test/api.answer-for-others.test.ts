import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";
import { closeDatabase, resetTables, testDb } from "./helpers/testDb";
import { client } from "./helpers/request";
import {
  createFamily,
  createNonUserPerson,
  createOrganization,
  createUser,
  type CreatedUser,
} from "./helpers/fixtures";

/**
 * RSVPing and signing up for somebody else (V41).
 *
 *   * anyone may answer for a member of their own family, account or not;
 *   * the event's / sign-up's author, a group admin and a parish admin may
 *     answer for anyone in the parish;
 *   * nobody else may answer for anyone but themselves.
 */

const hasDb = inject("hasDatabase");

describe.skipIf(!hasDb)("answering for others", () => {
  const db = () => testDb();
  const as = (u: CreatedUser) => client(db(), { sub: u.cognitoSub, email: u.email });

  let orgId: string;
  let familyId: string;
  let organizer: CreatedUser;
  let parent: CreatedUser;
  let spouse: CreatedUser;
  let childId: string;
  let stranger: CreatedUser;
  let groupAdmin: CreatedUser;
  let parishAdmin: CreatedUser;
  let groupId: string;

  beforeEach(async () => {
    await resetTables();
    orgId = await createOrganization(db(), "All Saints", "all-saints");
    familyId = await createFamily(db(), orgId, "Rivera");
    organizer = await createUser(db(), {
      organizationId: orgId,
      firstName: "Cara",
      lastName: "Org",
    });
    parent = await createUser(db(), {
      organizationId: orgId,
      firstName: "Pia",
      lastName: "Rivera",
      familyId,
    });
    spouse = await createUser(db(), {
      organizationId: orgId,
      firstName: "Sal",
      lastName: "Rivera",
      familyId,
    });
    childId = await createNonUserPerson(db(), {
      organizationId: orgId,
      familyId,
      firstName: "Kit",
      lastName: "Rivera",
    });
    stranger = await createUser(db(), {
      organizationId: orgId,
      firstName: "Sam",
      lastName: "Else",
    });
    groupAdmin = await createUser(db(), {
      organizationId: orgId,
      firstName: "Gus",
      lastName: "Admin",
    });
    parishAdmin = await createUser(db(), {
      organizationId: orgId,
      role: "ADMIN",
      firstName: "Ada",
      lastName: "Parish",
    });

    const res = await as(organizer).call("POST", "/api/groups", {
      title: "Parish Life",
      visibility: "PUBLIC",
    });
    groupId = res.body.id;
    for (const u of [parent, spouse, stranger, groupAdmin]) {
      await as(organizer).call("POST", `/api/groups/${groupId}/members`, { personId: u.personId });
    }
    const promoted = await as(organizer).call(
      "POST",
      `/api/groups/${groupId}/members/${groupAdmin.personId}/role`,
      {
        role: "ADMIN",
      }
    );
    expect(promoted.status).toBe(204);
  });
  afterAll(closeDatabase);

  async function createEvent(): Promise<string> {
    const res = await as(organizer).call("POST", `/api/groups/${groupId}/posts`, {
      kind: "EVENT",
      event: { eventTitle: "Picnic", eventDate: "2030-06-01" },
    });
    expect(res.status).toBe(201);
    return res.body.id;
  }
  const rsvp = (postId: string) => `/api/groups/${groupId}/posts/${postId}/rsvp`;

  describe("RSVPs", () => {
    it("lets a parent RSVP for their child and spouse, and shows them as household", async () => {
      const postId = await createEvent();

      const kid = await as(parent).call("PUT", rsvp(postId), {
        response: "YES",
        guestCount: 0,
        personId: childId,
      });
      expect(kid.status).toBe(200);
      expect(kid.body.event.myRsvp).toBeNull();
      expect(kid.body.event.rsvpCounts.yes).toBe(1);
      expect(kid.body.event.canRsvpForAnyone).toBe(false);
      expect(kid.body.event.household).toEqual([
        expect.objectContaining({
          personId: childId,
          name: "Kit Rivera",
          rsvp: { response: "YES", guestCount: 0 },
        }),
        expect.objectContaining({ name: "Sal Rivera", rsvp: null }),
      ]);

      const sal = await as(parent).call("PUT", rsvp(postId), {
        response: "MAYBE",
        personId: spouse.personId,
      });
      expect(sal.status).toBe(200);

      // The spouse sees their own answer as theirs, made by somebody else.
      const roster = await as(spouse).call("GET", `/api/groups/${groupId}/posts/${postId}/rsvps`);
      expect(roster.body.rsvps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ personId: childId, respondedByName: "Pia Rivera" }),
          expect.objectContaining({ personId: spouse.personId, respondedByName: "Pia Rivera" }),
        ])
      );
      const feed = await as(spouse).call("GET", `/api/groups/${groupId}/events`);
      const event = feed.body.events.find((e: { id: string }) => e.id === postId);
      expect(event.event.myRsvp).toEqual({ response: "MAYBE", guestCount: 0 });
    });

    it("lets a parent take back their child's RSVP", async () => {
      const postId = await createEvent();
      await as(parent).call("PUT", rsvp(postId), { response: "YES", personId: childId });
      const res = await as(parent).call("DELETE", `${rsvp(postId)}?personId=${childId}`);
      expect(res.status).toBe(200);
      expect(res.body.event.rsvpCounts.yes).toBe(0);
    });

    it("refuses an RSVP for somebody outside the family", async () => {
      const postId = await createEvent();
      const res = await as(stranger).call("PUT", rsvp(postId), {
        response: "YES",
        personId: childId,
      });
      expect(res.status).toBe(403);
      const del = await as(stranger).call("DELETE", `${rsvp(postId)}?personId=${parent.personId}`);
      expect(del.status).toBe(403);
    });

    it("lets the author, a group admin and a parish admin RSVP for anyone", async () => {
      const postId = await createEvent();
      for (const [who, target] of [
        [organizer, stranger.personId],
        [groupAdmin, childId],
        [parishAdmin, parent.personId],
      ] as const) {
        const res = await as(who).call("PUT", rsvp(postId), { response: "YES", personId: target });
        expect(res.status).toBe(200);
        expect(res.body.event.canRsvpForAnyone).toBe(true);
      }
      const roster = await as(organizer).call(
        "GET",
        `/api/groups/${groupId}/posts/${postId}/rsvps`
      );
      expect(roster.body.rsvps).toHaveLength(3);
      expect(roster.body.rsvps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ personId: stranger.personId, respondedByName: "Cara Org" }),
        ])
      );
    });

    it("refuses somebody from another parish, even for an admin", async () => {
      const postId = await createEvent();
      const elsewhere = await createOrganization(db(), "St Elsewhere", "st-elsewhere");
      const outsider = await createNonUserPerson(db(), {
        organizationId: elsewhere,
        familyId: null,
      });
      const res = await as(organizer).call("PUT", rsvp(postId), {
        response: "YES",
        personId: outsider,
      });
      expect(res.status).toBe(404);
    });
  });

  describe("sign-ups", () => {
    async function createSignup(): Promise<{ id: string; slotId: string }> {
      const res = await as(organizer).call("POST", `/api/groups/${groupId}/posts`, {
        kind: "SIGNUP",
        signup: {
          title: "Potluck",
          template: "POTLUCK",
          noteMode: "NONE",
          slots: [{ label: "Dessert", capacity: 4 }],
        },
      });
      expect(res.status).toBe(201);
      return { id: res.body.id, slotId: res.body.signup.slots[0].id };
    }
    const entries = (postId: string) => `/api/groups/${groupId}/posts/${postId}/signup/entries`;

    it("lets a parent sign up themselves and their child for the same slot", async () => {
      const { id, slotId } = await createSignup();
      const me = await as(parent).call("POST", entries(id), { slotId, quantity: 1 });
      expect(me.status).toBe(200);
      const kid = await as(parent).call("POST", entries(id), {
        slotId,
        quantity: 1,
        personId: childId,
      });
      expect(kid.status).toBe(200);

      const slot = kid.body.signup.slots[0];
      expect(slot.taken).toBe(2);
      expect(kid.body.signup.household.map((h: { name: string }) => h.name)).toEqual([
        "Kit Rivera",
        "Sal Rivera",
      ]);
      const kidEntry = slot.entries.find((e: { personId: string }) => e.personId === childId);
      expect(kidEntry).toMatchObject({
        name: "Kit Rivera",
        isMine: false,
        isFamily: true,
        canEdit: true,
        canRemove: true,
        signedUpByName: "Pia Rivera",
      });

      // The same person twice is still a conflict.
      const again = await as(spouse).call("POST", entries(id), {
        slotId,
        quantity: 1,
        personId: childId,
      });
      expect(again.status).toBe(409);

      // The other parent may change and remove it too.
      const changed = await as(spouse).call("PATCH", `${entries(id)}/${kidEntry.id}`, {
        quantity: 2,
      });
      expect(changed.status).toBe(200);
      const removed = await as(spouse).call("DELETE", `${entries(id)}/${kidEntry.id}`);
      expect(removed.status).toBe(200);
      expect(removed.body.signup.slots[0].taken).toBe(1);
    });

    it("keeps a non-family member out of someone else's entry", async () => {
      const { id, slotId } = await createSignup();
      const kid = await as(parent).call("POST", entries(id), {
        slotId,
        quantity: 1,
        personId: childId,
      });
      const entryId = kid.body.signup.slots[0].entries[0].id;

      const forKid = await as(stranger).call("POST", entries(id), {
        slotId,
        quantity: 1,
        personId: parent.personId,
      });
      expect(forKid.status).toBe(403);
      const view = await as(stranger).call("GET", `/api/groups/${groupId}/signups`);
      const entry = view.body.signups[0].signup.slots[0].entries[0];
      expect(entry).toMatchObject({ canEdit: false, canRemove: false, isFamily: false });
      expect(
        (await as(stranger).call("PATCH", `${entries(id)}/${entryId}`, { quantity: 2 })).status
      ).toBe(403);
      expect((await as(stranger).call("DELETE", `${entries(id)}/${entryId}`)).status).toBe(403);
    });

    it("lets the organizer and admins sign up and change anyone", async () => {
      const { id, slotId } = await createSignup();
      const byOrganizer = await as(organizer).call("POST", entries(id), {
        slotId,
        quantity: 1,
        personId: stranger.personId,
      });
      expect(byOrganizer.status).toBe(200);
      const entry = byOrganizer.body.signup.slots[0].entries[0];
      expect(entry).toMatchObject({ canEdit: true, signedUpByName: "Cara Org" });

      const byGroupAdmin = await as(groupAdmin).call("PATCH", `${entries(id)}/${entry.id}`, {
        quantity: 2,
      });
      expect(byGroupAdmin.status).toBe(200);

      // A parish admin who is not in the group can still fill it in.
      const byParishAdmin = await as(parishAdmin).call("POST", entries(id), {
        slotId,
        quantity: 1,
        personId: childId,
      });
      expect(byParishAdmin.status).toBe(200);
      expect(byParishAdmin.body.signup.slots[0].taken).toBe(3);
    });
  });
});
