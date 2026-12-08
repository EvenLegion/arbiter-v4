import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { UserError } from "../../actions/errors.ts";
import { nameChangeRequest, user } from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { buildMember } from "../../testing/fixtures.ts";
import {
  ALREADY_REVIEWED,
  alreadyPending,
  createNameRequest,
  linkReviewThread,
  reviewNameRequest,
} from "./store.ts";

let database: TestDatabase;
const now = new Date("2026-12-08T12:00:00.000Z");

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

const request = (member = buildMember({ nickname: "Old" })) =>
  database.db.transaction((tx) =>
    createNameRequest(tx, { member, requestedName: "New", reason: "Typo" }),
  );

test("approval sets status, reviewer and base nickname together; a second review is refused", async () => {
  const { db } = database;
  const requester = buildMember({ nickname: "Old" });
  const reviewer = buildMember();
  const { request: created } = await request(requester);
  const review = (decision: "approve" | "deny") =>
    db.transaction((tx) =>
      reviewNameRequest(tx, {
        requestId: created.id,
        reviewer,
        decision,
        now,
      }),
    );

  const reviewed = await review("approve");
  expect(reviewed).toMatchObject({ status: "APPROVED", requestedName: "New" });
  const [row] = await db
    .select({
      status: nameChangeRequest.status,
      reviewedAt: nameChangeRequest.reviewedAt,
      reviewer: user.discordUserId,
    })
    .from(nameChangeRequest)
    .innerJoin(user, eq(user.id, nameChangeRequest.reviewerUserId))
    .where(eq(nameChangeRequest.id, created.id));
  expect(row).toEqual({
    status: "APPROVED",
    reviewedAt: now,
    reviewer: reviewer.userId,
  });
  const [stored] = await db
    .select({ base: user.discordNickname })
    .from(user)
    .where(eq(user.discordUserId, requester.userId));
  expect(stored?.base).toBe("New");

  await expect(review("deny")).rejects.toThrow(new UserError(ALREADY_REVIEWED));
  const [after] = await db
    .select({ status: nameChangeRequest.status })
    .from(nameChangeRequest)
    .where(eq(nameChangeRequest.id, created.id));
  expect(after?.status).toBe("APPROVED");
});

test("a second pending request is refused and links the first", async () => {
  const { db } = database;
  const requester = buildMember();
  const first = await request(requester);
  const unfinished = await request(requester);
  expect(unfinished).toEqual({ request: first.request, resumed: true });

  await db.transaction((tx) =>
    linkReviewThread(tx, first.request.id, "300000000000000001"),
  );
  await expect(request(requester)).rejects.toThrow(
    new UserError(alreadyPending("300000000000000001")),
  );
  const rows = await db
    .select({ id: nameChangeRequest.id })
    .from(nameChangeRequest)
    .innerJoin(user, eq(user.id, nameChangeRequest.requesterUserId))
    .where(eq(user.discordUserId, requester.userId));
  expect(rows).toHaveLength(1);
});
