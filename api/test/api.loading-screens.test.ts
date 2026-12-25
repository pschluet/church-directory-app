import { afterAll, beforeEach, describe, expect, inject, it } from "vitest";
import { closeDatabase, resetTables, testDb } from "./helpers/testDb";
import { client } from "./helpers/request";
import { createOrganization, createUser, type CreatedUser } from "./helpers/fixtures";
import {
  LOADING_SCREEN_ANIMATIONS,
  LOADING_SCREEN_ARTWORKS,
  LOADING_SCREEN_BACKGROUNDS,
  LOADING_SCREEN_PRESET_KEYS,
  LOADING_SCREEN_PRESETS,
} from "../src/types";

/** Loading screens: the library, choosing one, and what /me hands the app. */

const hasDb = inject("hasDatabase");
const LIBRARY = "/api/organizations/current/loading-screens";
const CHOICE = "/api/organizations/current/loading-screen";

const TIMING = "/api/organizations/current/loading-screen-timing";

const DESIGN = {
  name: "Lent",
  artwork: "NONE",
  photoKey: null,
  greeting: "Forgive me, a sinner",
  animation: "FADE",
  background: "PURPLE",
};

it("greets with the right words", () => {
  expect(LOADING_SCREEN_PRESETS.CHRISTMAS.greeting).toBe("Christ is Born!");
  expect(LOADING_SCREEN_PRESETS.THEOPHANY.greeting).toBe("Christ is Baptized!");
  expect(LOADING_SCREEN_PRESETS.PASCHA.greeting).toBe("Christ is Risen!");
});

describe.skipIf(!hasDb)("loading screens", () => {
  const db = testDb();
  let orgId: string;
  let otherOrgId: string;
  let admin: CreatedUser;
  let member: CreatedUser;
  let otherAdmin: CreatedUser;
  const as = (user: CreatedUser) => client(db, { sub: user.cognitoSub, email: user.email });

  beforeEach(async () => {
    await resetTables();
    orgId = await createOrganization(db);
    otherOrgId = await createOrganization(db, "St. George", "st-george");
    admin = await createUser(db, { organizationId: orgId, roles: ["ADMIN"] });
    member = await createUser(db, { organizationId: orgId });
    otherAdmin = await createUser(db, { organizationId: otherOrgId, roles: ["ADMIN"] });
  });
  afterAll(closeDatabase);

  const screenOf = async (user: CreatedUser) =>
    (await as(user).call("GET", "/api/me")).body.loadingScreen;

  it("starts on the default, with nothing saved", async () => {
    const res = await as(admin).call("GET", LIBRARY);
    expect(res.body).toEqual({
      selection: { kind: "DEFAULT" },
      seconds: 3,
      exit: "FADE",
      screens: [],
    });
    expect(await screenOf(member)).toBeNull();
  });

  it("shows every member of that church the standard one chosen, and nobody else", async () => {
    const res = await as(admin).call("PUT", CHOICE, { kind: "PRESET", preset: "CHRISTMAS" });
    expect(res.status).toBe(200);
    expect(await screenOf(member)).toMatchObject({
      greeting: "Christ is Born!",
      artwork: "CHRISTMAS",
    });
    expect(await screenOf(otherAdmin)).toBeNull();

    await as(admin).call("PUT", CHOICE, { kind: "DEFAULT" });
    expect(await screenOf(member)).toBeNull();
  });

  it("lasts three seconds until the church says otherwise, down to no wait at all", async () => {
    for (const user of [admin, otherAdmin]) {
      await as(user).call("PUT", CHOICE, { kind: "PRESET", preset: "CHRISTMAS" });
    }
    expect((await screenOf(member)).seconds).toBe(3);
    for (const seconds of [10, 0]) {
      expect((await as(admin).call("PUT", TIMING, { seconds })).status).toBe(200);
      expect((await screenOf(member)).seconds).toBe(seconds);
    }
    expect((await screenOf(otherAdmin)).seconds).toBe(3);

    // The church's, not the screen's: choosing another keeps it.
    await as(admin).call("PUT", CHOICE, { kind: "PRESET", preset: "PASCHA" });
    expect((await screenOf(member)).seconds).toBe(0);

    for (const seconds of [-1, 11, 2.5, "3", null]) {
      expect((await as(admin).call("PUT", TIMING, { seconds })).status).toBe(400);
    }
  });

  it("goes the way the church chose, without disturbing how long it stays", async () => {
    await as(admin).call("PUT", CHOICE, { kind: "PRESET", preset: "CHRISTMAS" });
    expect((await screenOf(member)).exit).toBe("FADE");
    await as(admin).call("PUT", TIMING, { seconds: 5 });
    expect((await as(admin).call("PUT", TIMING, { exit: "CIRCLE" })).status).toBe(200);
    expect(await screenOf(member)).toMatchObject({ seconds: 5, exit: "CIRCLE" });
    for (const bad of [{ exit: "EXPLODE" }, {}]) {
      expect((await as(admin).call("PUT", TIMING, bad)).status).toBe(400);
    }
  });

  // The database keeps its own copy of these lists, in CHECK constraints.
  it("accepts every standard screen, picture, animation and background on offer", async () => {
    for (const preset of LOADING_SCREEN_PRESET_KEYS) {
      expect((await as(admin).call("PUT", CHOICE, { kind: "PRESET", preset })).status).toBe(200);
      expect(await screenOf(member)).toMatchObject(LOADING_SCREEN_PRESETS[preset]);
    }
    const designs = [
      ...LOADING_SCREEN_ARTWORKS.filter((a) => a !== "IMAGE").map((artwork) => ({ artwork })),
      ...LOADING_SCREEN_ANIMATIONS.map((animation) => ({ animation })),
      ...LOADING_SCREEN_BACKGROUNDS.map((background) => ({ background })),
    ];
    for (const design of designs) {
      expect((await as(admin).call("POST", LIBRARY, { ...DESIGN, ...design })).status).toBe(201);
    }
  });

  it("saves without using, then uses, edits and deletes", async () => {
    const created = await as(admin).call("POST", LIBRARY, DESIGN);
    expect(created.status).toBe(201);
    expect(await screenOf(member)).toBeNull();

    const { id } = created.body;
    await as(admin).call("PUT", CHOICE, { kind: "CUSTOM", id });
    expect(await screenOf(member)).toMatchObject({ greeting: DESIGN.greeting });

    await as(admin).call("PATCH", `${LIBRARY}/${id}`, { ...DESIGN, greeting: "Changed" });
    expect(await screenOf(member)).toMatchObject({ greeting: "Changed" });

    expect((await as(admin).call("DELETE", `${LIBRARY}/${id}`)).status).toBe(204);
    expect((await as(admin).call("GET", LIBRARY)).body).toEqual({
      selection: { kind: "DEFAULT" },
      seconds: 3,
      exit: "FADE",
      screens: [],
    });
    expect(await screenOf(member)).toBeNull();
  });

  it("saves and uses in one go, replacing a standard one", async () => {
    await as(admin).call("PUT", CHOICE, { kind: "PRESET", preset: "PASCHA" });
    const created = await as(admin).call("POST", LIBRARY, { ...DESIGN, use: true });
    expect((await as(admin).call("GET", LIBRARY)).body.selection).toEqual({
      kind: "CUSTOM",
      id: created.body.id,
    });
  });

  it("takes an uploaded image, but only this church's", async () => {
    const upload = await as(admin).call("POST", "/api/uploads/loading-screen-image", {
      contentType: "image/webp",
      renditions: { thumb: { contentLength: 10 }, full: { contentLength: 20 } },
    });
    expect(upload.status).toBe(200);
    const { photoKey } = upload.body;
    expect(photoKey).toMatch(new RegExp(`^photos/${orgId}/loading-screen/[0-9A-Z]+/$`));

    const image = { ...DESIGN, artwork: "IMAGE", photoKey };
    const created = await as(admin).call("POST", LIBRARY, { ...image, use: true });
    expect(created.status).toBe(201);
    expect((await screenOf(member)).imageUrl).toBe(`/${photoKey}full`);

    expect((await as(otherAdmin).call("POST", LIBRARY, image)).status).toBe(400);
    for (const bad of [`photos/${orgId}/person/x/01ABC/`, `photos/${orgId}/loading-screen/../`]) {
      const res = await as(admin).call("POST", LIBRARY, { ...image, photoKey: bad });
      expect(res.status).toBe(400);
    }
  });

  it("refuses one that would show nothing, or an image that is missing", async () => {
    for (const bad of [
      { ...DESIGN, greeting: "  " },
      { ...DESIGN, artwork: "IMAGE" },
      { ...DESIGN, name: "" },
      { ...DESIGN, greeting: "x".repeat(81) },
      { ...DESIGN, animation: "SPIN" },
    ]) {
      expect((await as(admin).call("POST", LIBRARY, bad)).status).toBe(400);
    }
  });

  it("is for administrators only", async () => {
    const id = (await as(admin).call("POST", LIBRARY, DESIGN)).body.id;
    for (const [method, path, body] of [
      ["GET", LIBRARY, undefined],
      ["POST", LIBRARY, DESIGN],
      ["PATCH", `${LIBRARY}/${id}`, DESIGN],
      ["DELETE", `${LIBRARY}/${id}`, undefined],
      ["PUT", CHOICE, { kind: "DEFAULT" }],
      ["PUT", TIMING, { seconds: 5 }],
      ["POST", "/api/uploads/loading-screen-image", {}],
    ] as const) {
      expect((await as(member).call(method, path, body)).status).toBe(403);
    }
  });

  it("keeps one church out of another's library", async () => {
    const id = (await as(admin).call("POST", LIBRARY, DESIGN)).body.id;
    const other = as(otherAdmin);
    expect((await other.call("GET", LIBRARY)).body.screens).toEqual([]);
    expect((await other.call("PUT", CHOICE, { kind: "CUSTOM", id })).status).toBe(404);
    expect((await other.call("PATCH", `${LIBRARY}/${id}`, DESIGN)).status).toBe(404);
    expect((await other.call("DELETE", `${LIBRARY}/${id}`)).status).toBe(404);
  });

  it("records each change in the audit log", async () => {
    const id = (await as(admin).call("POST", LIBRARY, DESIGN)).body.id;
    await as(admin).call("PATCH", `${LIBRARY}/${id}`, DESIGN);
    await as(admin).call("PUT", CHOICE, { kind: "CUSTOM", id });
    await as(admin).call("PUT", TIMING, { seconds: 0 });
    await as(admin).call("DELETE", `${LIBRARY}/${id}`);
    const { rows } = await db.query<{ action: string }>(
      "select action from audit_log where action like '%LoadingScreen%' order by created_at, id"
    );
    expect(rows.map((row) => row.action).sort()).toEqual([
      "organization.chooseLoadingScreen",
      "organization.createLoadingScreen",
      "organization.deleteLoadingScreen",
      "organization.setLoadingScreenTiming",
      "organization.updateLoadingScreen",
    ]);
  });
});
