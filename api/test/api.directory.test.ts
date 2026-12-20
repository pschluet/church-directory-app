import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { inject } from "vitest";
import { closeDatabase, resetTables, testDb } from "./helpers/testDb";
import { client } from "./helpers/request";
import {
  createFamily,
  createNonUserPerson,
  createOrganization,
  createUser,
  setInheritance,
  type CreatedUser,
} from "./helpers/fixtures";

const hasDb = inject("hasDatabase");

describe.skipIf(!hasDb)("directory browse and search", () => {
  const db = () => testDb();
  let orgId: string;
  let familyId: string;
  let me: CreatedUser;

  beforeEach(async () => {
    await resetTables();
    orgId = await createOrganization(db());
    familyId = await createFamily(db(), orgId);
    me = await createUser(db(), {
      organizationId: orgId,
      familyId,
      email: "me@test.example",
      firstName: "Paul",
      lastName: "Schlueter",
    });
  });

  afterAll(async () => {
    await closeDatabase();
  });

  const as = (u: CreatedUser) => client(db(), { sub: u.cognitoSub, email: u.email });

  describe("browse", () => {
    it("sorts by last name, then first name", async () => {
      await createNonUserPerson(db(), {
        organizationId: orgId,
        familyId,
        firstName: "Zoe",
        lastName: "Antonov",
      });
      await createNonUserPerson(db(), {
        organizationId: orgId,
        familyId,
        firstName: "Anna",
        lastName: "Antonov",
      });
      await createNonUserPerson(db(), {
        organizationId: orgId,
        familyId,
        firstName: "Boris",
        lastName: "Popov",
      });

      const { body } = await as(me).call("GET", "/api/directory");
      expect(body.people.map((p: any) => `${p.lastName} ${p.firstName}`)).toEqual([
        "Antonov Anna",
        "Antonov Zoe",
        "Popov Boris",
        "Schlueter Paul",
      ]);
    });

    it("puts people with no last name at the end rather than the start", async () => {
      await createNonUserPerson(db(), {
        organizationId: orgId,
        familyId,
        firstName: "Nameless",
        lastName: null,
      });
      const { body } = await as(me).call("GET", "/api/directory");
      expect(body.people[body.people.length - 1].firstName).toBe("Nameless");
    });

    it("pages without skipping or repeating anyone", async () => {
      for (const [first, last] of [
        ["Aaron", "Adams"],
        ["Bella", "Baker"],
        ["Cyril", "Carter"],
        ["Dora", "Davis"],
      ]) {
        await createNonUserPerson(db(), {
          organizationId: orgId,
          familyId,
          firstName: first,
          lastName: last,
        });
      }

      const seen: string[] = [];
      let query = "/api/directory?limit=2";
      for (let page = 0; page < 5; page += 1) {
        const { body } = await as(me).call("GET", query);
        // The whole directory on the first page, not the two on it; nothing after.
        expect(body.total).toBe(page === 0 ? 5 : null);
        seen.push(...body.people.map((p: any) => p.id));
        if (!body.nextCursor) break;
        const { lastName, firstName, id } = body.nextCursor;
        query = `/api/directory?limit=2&cursorLastName=${encodeURIComponent(
          lastName ?? ""
        )}&cursorFirstName=${encodeURIComponent(firstName)}&cursorId=${id}`;
      }

      expect(seen).toHaveLength(5);
      expect(new Set(seen).size).toBe(5);
    });

    it("leaves out soft-deleted people", async () => {
      const gone = await createNonUserPerson(db(), {
        organizationId: orgId,
        familyId,
        firstName: "Gone",
      });
      await db().query("update persons set deleted_at = now() where id = $1", [gone]);
      const { body } = await as(me).call("GET", "/api/directory");
      expect(body.people.map((p: any) => p.firstName)).not.toContain("Gone");
    });
  });

  describe("search", () => {
    beforeEach(async () => {
      await db().query(
        `update persons
            set phone = '+13125551234', city = 'Chicago', state = 'IL',
                address_line1 = '4129 W Newport Ave', postal_code = '60641',
                patron_saint = 'St. Paul the Apostle', occupation = 'Cabinetmaker'
          where id = $1`,
        [me.personId]
      );
    });

    it("matches a name fragment", async () => {
      const { body } = await as(me).call("GET", "/api/directory/search?q=chlue");
      expect(body.people.map((p: any) => p.firstName)).toEqual(["Paul"]);
    });

    it("matches a phone fragment", async () => {
      const { body } = await as(me).call("GET", "/api/directory/search?q=5551234");
      expect(body.people).toHaveLength(1);
    });

    it("matches an address fragment", async () => {
      const { body } = await as(me).call("GET", "/api/directory/search?q=Newport");
      expect(body.people).toHaveLength(1);
    });

    it("matches a patron saint", async () => {
      const { body } = await as(me).call("GET", "/api/directory/search?q=Apostle");
      expect(body.people).toHaveLength(1);
    });

    it("matches an occupation", async () => {
      const { body } = await as(me).call("GET", "/api/directory/search?q=cabinet");
      expect(body.people.map((p: any) => p.firstName)).toEqual(["Paul"]);
      expect(body.people[0].occupation).toBe("Cabinetmaker");
    });

    it("matches a family name", async () => {
      const { body } = await as(me).call("GET", "/api/directory/search?q=Schlueter");
      expect(body.people).toHaveLength(1);
    });

    it("finds inherited values, not just a person's own", async () => {
      const child = await createNonUserPerson(db(), {
        organizationId: orgId,
        familyId,
        firstName: "Anna",
        lastName: null,
      });
      await setInheritance(db(), child, { lastName: me.personId!, address: me.personId! });

      const byName = await as(me).call("GET", "/api/directory/search?q=Schlueter");
      expect(byName.body.people.map((p: any) => p.firstName).sort()).toEqual(["Anna", "Paul"]);

      const byAddress = await as(me).call("GET", "/api/directory/search?q=60641");
      expect(byAddress.body.people).toHaveLength(2);
    });

    it("narrows with every term rather than widening", async () => {
      await createNonUserPerson(db(), {
        organizationId: orgId,
        familyId,
        firstName: "Boris",
        lastName: "Popov",
        city: "Chicago",
      });
      const both = await as(me).call("GET", "/api/directory/search?q=Chicago%20Popov");
      expect(both.body.people.map((p: any) => p.firstName)).toEqual(["Boris"]);
    });

    it("treats a typed wildcard as a literal", async () => {
      const { body } = await as(me).call("GET", "/api/directory/search?q=%25");
      expect(body.people).toHaveLength(0);
    });

    it("returns nothing for an empty query rather than everyone", async () => {
      const { body } = await as(me).call("GET", "/api/directory/search?q=%20%20");
      expect(body.people).toEqual([]);
    });
  });

  /**
   * "Show account holders only" -- the checkbox in the directory heading. The
   * predicate is `app_user_id is not null`, so createUser rows are in and
   * createNonUserPerson rows are out.
   */
  describe("the account holders filter", () => {
    const names = (body: any) =>
      body.people.map((p: any) => `${p.lastName ?? ""} ${p.firstName}`.trim());

    const holder = (firstName: string, lastName: string | null) =>
      createUser(db(), {
        organizationId: orgId,
        familyId,
        email: `${firstName.toLowerCase()}@test.example`,
        firstName,
        lastName,
      });

    beforeEach(async () => {
      await createNonUserPerson(db(), {
        organizationId: orgId,
        familyId,
        firstName: "Boris",
        lastName: "Popov",
      });
    });

    it("leaves out the people who have no account", async () => {
      const { body } = await as(me).call("GET", "/api/directory?accountHoldersOnly=true");
      expect(names(body)).toEqual(["Schlueter Paul"]);
    });

    it("includes them when it is not asked for, so the default is unchanged", async () => {
      const { body } = await as(me).call("GET", "/api/directory");
      expect(names(body)).toEqual(["Popov Boris", "Schlueter Paul"]);
    });

    it("treats anything other than an explicit true as off", async () => {
      for (const raw of ["", "1", "yes", "false", "TRUE"]) {
        const { body } = await as(me).call("GET", `/api/directory?accountHoldersOnly=${raw}`);
        expect(names(body), `?accountHoldersOnly=${raw}`).toContain("Popov Boris");
      }
    });

    /*
     * The filter is interpolated into the same `where` as the keyset comparison,
     * which hardcodes $2/$3/$4 and takes `limit` as the last placeholder. This
     * walks every page to prove those numbers still line up and that filtering
     * happens before the limit+1 probe, so no page is short and nobody is
     * skipped.
     */
    it("pages correctly with the filter on", async () => {
      await holder("Aaron", "Adams");
      await holder("Cyril", "Carter");
      for (const [first, last] of [
        ["Bella", "Baker"],
        ["Dora", "Davis"],
      ]) {
        await createNonUserPerson(db(), {
          organizationId: orgId,
          familyId,
          firstName: first,
          lastName: last,
        });
      }

      const seen: string[] = [];
      let query = "/api/directory?limit=1&accountHoldersOnly=true";
      for (let page = 0; page < 6; page += 1) {
        const { body } = await as(me).call("GET", query);
        expect(body.people).toHaveLength(1);
        expect(body.total).toBe(page === 0 ? 3 : null);
        seen.push(...names(body));
        if (!body.nextCursor) break;
        const { lastName, firstName, id } = body.nextCursor;
        query =
          `/api/directory?limit=1&accountHoldersOnly=true` +
          `&cursorLastName=${encodeURIComponent(lastName ?? "")}` +
          `&cursorFirstName=${encodeURIComponent(firstName)}&cursorId=${id}`;
      }

      expect(seen).toEqual(["Adams Aaron", "Carter Cyril", "Schlueter Paul"]);
    });

    it("still puts an account holder with no last name at the end", async () => {
      // createUser falls back to "User" for a null surname, and the point of
      // this test is a real null -- that is the chr(65535) branch of the sort.
      const nameless = await holder("Nameless", null);
      await db().query("update persons set last_name = null where id = $1", [nameless.personId]);

      const { body } = await as(me).call("GET", "/api/directory?accountHoldersOnly=true");
      expect(names(body)).toEqual(["Schlueter Paul", "Nameless"]);
    });

    it("narrows a search too, rather than only the browse list", async () => {
      await holder("Vera", "Popov");

      const all = await as(me).call("GET", "/api/directory/search?q=Popov");
      expect(names(all.body)).toEqual(["Popov Boris", "Popov Vera"]);

      const held = await as(me).call(
        "GET",
        "/api/directory/search?q=Popov&accountHoldersOnly=true"
      );
      expect(names(held.body)).toEqual(["Popov Vera"]);
    });

    // Search numbers its ILIKE terms $2..$n; the filter must not disturb them.
    it("keeps a multi-term search correct with the filter on", async () => {
      await holder("Vera", "Popov");
      const { body } = await as(me).call(
        "GET",
        "/api/directory/search?q=popov%20vera&accountHoldersOnly=true"
      );
      expect(names(body)).toEqual(["Popov Vera"]);
    });

    it("finds nobody when only people without accounts match", async () => {
      const { body } = await as(me).call(
        "GET",
        "/api/directory/search?q=Popov&accountHoldersOnly=true"
      );
      expect(body).toEqual({ people: [], query: "Popov" });
    });
  });

  describe("occupations", () => {
    const person = (occupation: string | null, extra: object = {}) =>
      createNonUserPerson(db(), { organizationId: orgId, familyId, occupation, ...extra });
    const list = async (query = "") =>
      (await as(me).call("GET", `/api/directory/occupations${query}`)).body.occupations;

    it("folds case variants into the most common spelling", async () => {
      await person("Teacher");
      await person("Teacher");
      await person("teacher");
      expect(await list()).toEqual(["Teacher"]);
    });

    it("puts prefix matches first, then the most used", async () => {
      await person("Art teacher");
      await person("Teacher");
      await person("Teacher");
      await person("Nurse");
      expect(await list("?q=tea")).toEqual(["Teacher", "Art teacher"]);
    });

    it("treats a typed wildcard literally", async () => {
      await person("Teacher");
      expect(await list("?q=%25")).toEqual([]);
    });

    it("leaves out deleted people, blanks and other parishes", async () => {
      const gone = await person("Astronaut");
      await db().query("update persons set deleted_at = now() where id = $1", [gone]);
      await person(null);
      const otherOrg = await createOrganization(db(), "Elsewhere", "elsewhere");
      await createNonUserPerson(db(), {
        organizationId: otherOrg,
        familyId: null,
        occupation: "Spy",
      });
      await person("Baker");
      expect(await list()).toEqual(["Baker"]);
    });
  });

  /**
   * The type-ahead picker. The distinction that matters against /search is that
   * this one is names only -- a spouse picker should not offer everyone who
   * happens to share a street.
   */
  describe("lookup", () => {
    beforeEach(async () => {
      await db().query(
        `update persons set address_line1 = '4129 W Newport Ave', city = 'Chicago'
          where id = $1`,
        [me.personId]
      );
    });

    const names = (body: any) => body.people.map((p: any) => p.name);

    it("matches a fragment of either name", async () => {
      expect(names((await as(me).call("GET", "/api/directory/lookup?q=chlue")).body)).toEqual([
        "Paul Schlueter",
      ]);
      expect(names((await as(me).call("GET", "/api/directory/lookup?q=pau")).body)).toEqual([
        "Paul Schlueter",
      ]);
    });

    it("ignores everything that is not a name", async () => {
      // /search finds this person by "Newport"; a picker must not.
      expect((await as(me).call("GET", "/api/directory/lookup?q=Newport")).body.people).toEqual([]);
      expect((await as(me).call("GET", "/api/directory/lookup?q=Chicago")).body.people).toEqual([]);
    });

    it("narrows with every term", async () => {
      await createNonUserPerson(db(), {
        organizationId: orgId,
        familyId,
        firstName: "Paul",
        lastName: "Popov",
      });
      expect(names((await as(me).call("GET", "/api/directory/lookup?q=paul")).body).sort()).toEqual(
        ["Paul Popov", "Paul Schlueter"]
      );
      expect(names((await as(me).call("GET", "/api/directory/lookup?q=paul%20pop")).body)).toEqual([
        "Paul Popov",
      ]);
    });

    it("finds someone by a last name they inherit", async () => {
      const child = await createNonUserPerson(db(), {
        organizationId: orgId,
        familyId,
        firstName: "Anna",
        lastName: null,
      });
      await setInheritance(db(), child, { lastName: me.personId! });

      expect(names((await as(me).call("GET", "/api/directory/lookup?q=Schlueter")).body)).toEqual([
        "Anna Schlueter",
        "Paul Schlueter",
      ]);
    });

    it("carries the family name so like-named people can be told apart", async () => {
      const { body } = await as(me).call("GET", "/api/directory/lookup?q=Paul");
      expect(body.people[0].familyName).toBe("Schlueter");
      expect(body.people[0].id).toBe(me.personId);
    });

    it("drops the excluded person, so nobody can marry themselves", async () => {
      await createNonUserPerson(db(), {
        organizationId: orgId,
        familyId,
        firstName: "Maria",
        lastName: "Schlueter",
      });
      const { body } = await as(me).call(
        "GET",
        `/api/directory/lookup?q=Schlueter&exclude=${me.personId}`
      );
      expect(names(body)).toEqual(["Maria Schlueter"]);
    });

    it("drops everyone in an excluded family and keeps people with none", async () => {
      await createNonUserPerson(db(), {
        organizationId: orgId,
        familyId,
        firstName: "Maria",
        lastName: "Schlueter",
      });
      await createNonUserPerson(db(), {
        organizationId: orgId,
        familyId: null,
        firstName: "Anna",
        lastName: "Schlueter",
      });
      const popovs = await createFamily(db(), orgId, "Popov");
      await createNonUserPerson(db(), {
        organizationId: orgId,
        familyId: popovs,
        firstName: "Ivan",
        lastName: "Schlueter",
      });

      const { body } = await as(me).call(
        "GET",
        `/api/directory/lookup?q=Schlueter&excludeFamily=${familyId}`
      );
      expect(names(body)).toEqual(["Anna Schlueter", "Ivan Schlueter"]);
    });

    it("ignores an exclude that is not a uuid rather than failing", async () => {
      const { status, body } = await as(me).call("GET", "/api/directory/lookup?exclude=nonsense");
      expect(status).toBe(200);
      expect(names(body)).toEqual(["Paul Schlueter"]);
    });

    // The one thing a plain <select> did well: you could browse it before you
    // knew what you were looking for.
    it("returns a first page for an empty query", async () => {
      await createNonUserPerson(db(), {
        organizationId: orgId,
        familyId,
        firstName: "Anna",
        lastName: "Antonov",
      });
      expect(names((await as(me).call("GET", "/api/directory/lookup")).body)).toEqual([
        "Anna Antonov",
        "Paul Schlueter",
      ]);
    });

    it("caps how many rows a dropdown can ask for", async () => {
      for (let i = 0; i < 4; i += 1) {
        await createNonUserPerson(db(), {
          organizationId: orgId,
          familyId,
          firstName: `Person${i}`,
          lastName: "Antonov",
        });
      }
      expect((await as(me).call("GET", "/api/directory/lookup?limit=2")).body.people).toHaveLength(
        2
      );
      // Above the ceiling it clamps rather than obeying.
      expect(
        (await as(me).call("GET", "/api/directory/lookup?limit=9999")).body.people
      ).toHaveLength(5);
    });

    it("never reaches into another parish", async () => {
      const otherOrg = await createOrganization(db(), "St George", "st-george");
      await createNonUserPerson(db(), {
        organizationId: otherOrg,
        familyId: null,
        firstName: "Paul",
        lastName: "Georgiev",
      });
      expect(names((await as(me).call("GET", "/api/directory/lookup?q=Paul")).body)).toEqual([
        "Paul Schlueter",
      ]);
    });

    // The two merge forms each need one side of the account divide: "who am I
    // really?" can only be an account holder, "which duplicate is me?" cannot.
    describe("?accounts", () => {
      beforeEach(async () => {
        await createNonUserPerson(db(), {
          organizationId: orgId,
          familyId,
          firstName: "Anna",
          lastName: "Schlueter",
        });
      });

      it("keeps only account holders", async () => {
        expect(
          names((await as(me).call("GET", "/api/directory/lookup?accounts=only")).body)
        ).toEqual(["Paul Schlueter"]);
      });

      it("keeps only people without an account", async () => {
        expect(
          names((await as(me).call("GET", "/api/directory/lookup?accounts=none")).body)
        ).toEqual(["Anna Schlueter"]);
      });

      it("ignores a value it does not recognise rather than filtering oddly", async () => {
        expect(
          names((await as(me).call("GET", "/api/directory/lookup?accounts=yes")).body).sort()
        ).toEqual(["Anna Schlueter", "Paul Schlueter"]);
      });
    });

    // Tagging a parishioner's house, or the church, as an event's location.
    describe("?withAddress", () => {
      const setChurchAddress = (organizationId: string, line1: string | null) =>
        db().query(
          `update organizations
              set address_line1 = $2, city = 'Chicago', state = 'IL', postal_code = '60601'
            where id = $1`,
          [organizationId, line1]
        );

      it("leaves the address off unless it is asked for", async () => {
        const { body } = await as(me).call("GET", "/api/directory/lookup?q=Paul");
        expect(body.people[0].address).toBeUndefined();
        expect(body).not.toHaveProperty("church");
      });

      it("carries each person's address and drops anyone without one", async () => {
        await createNonUserPerson(db(), {
          organizationId: orgId,
          familyId: null,
          firstName: "Paula",
          lastName: "Homeless",
        });
        const { body } = await as(me).call("GET", "/api/directory/lookup?q=Paul&withAddress=true");
        expect(names(body)).toEqual(["Paul Schlueter"]);
        expect(body.people[0].address).toEqual({
          addressLine1: "4129 W Newport Ave",
          addressLine2: null,
          city: "Chicago",
          state: null,
          postalCode: null,
          country: null,
        });
      });

      it("resolves an address someone inherits", async () => {
        const child = await createNonUserPerson(db(), {
          organizationId: orgId,
          familyId,
          firstName: "Anna",
          lastName: "Schlueter",
        });
        await setInheritance(db(), child, { address: me.personId! });
        const { body } = await as(me).call("GET", "/api/directory/lookup?q=Anna&withAddress=true");
        expect(body.people[0].address.addressLine1).toBe("4129 W Newport Ave");
      });

      it("offers the church for 'church' or part of its name", async () => {
        await setChurchAddress(orgId, "100 Church St");
        for (const q of ["church", "chu", "all", "all%20saints", "saints%20church"]) {
          const { body } = await as(me).call(
            "GET",
            `/api/directory/lookup?q=${q}&withAddress=true`
          );
          expect(body.church, q).toEqual({
            name: "All Saints",
            address: {
              addressLine1: "100 Church St",
              addressLine2: null,
              city: "Chicago",
              state: "IL",
              postalCode: "60601",
              country: null,
            },
          });
        }
      });

      it("does not offer the church for anything else, or with no query", async () => {
        await setChurchAddress(orgId, "100 Church St");
        for (const q of ["paul", "church%20paul", ""]) {
          const { body } = await as(me).call(
            "GET",
            `/api/directory/lookup?q=${q}&withAddress=true`
          );
          expect(body.church, q).toBeNull();
        }
      });

      it("does not offer a church with no street address", async () => {
        await setChurchAddress(orgId, null);
        const { body } = await as(me).call(
          "GET",
          "/api/directory/lookup?q=church&withAddress=true"
        );
        expect(body.church).toBeNull();
      });

      it("offers only the caller's own church", async () => {
        const otherOrg = await createOrganization(db(), "St George", "st-george");
        await setChurchAddress(otherOrg, "1 Other Rd");
        const { body } = await as(me).call(
          "GET",
          "/api/directory/lookup?q=george&withAddress=true"
        );
        expect(body.church).toBeNull();
      });
    });
  });
});
