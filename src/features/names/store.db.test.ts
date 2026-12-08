import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { UserError } from "../../actions/errors.ts";
import { insertAction } from "../../actions/store.ts";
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
  pendingReviewThread,
  reviewNameRequest,
  STILL_OPENING,
  THREAD_NOT_READY,
  unlinkReviewThread,
} from "./store.ts";

let database: TestDatabase;
const now = new Date("2026-12-08T12:00:00.000Z");

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

const request = (member = buildMember({ nickname: "Old" }), actionId = 0) =>
  database.db.transaction((tx) =>
    createNameRequest(tx, {
      member,
      requestedName: "New",
      reason: "Typo",
      actionId,
    }),
  );

test("approval waits for the thread, sets status, reviewer and base nickname together; a second review is refused", async () => {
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

  await expect(review("approve")).rejects.toThrow(
    new UserError(THREAD_NOT_READY),
  );
  await db.transaction((tx) =>
    linkReviewThread(tx, created.id, "300000000000000002"),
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

test("a second pending request is refused, and only one action finishes an unfinished one", async () => {
  const { db } = database;
  const requester = buildMember();
  const first = await request(requester);
  const opening = await insertAction(
    db,
    {
      kind: "name.request",
      payload: {},
      source: "command",
      actorDiscordUserId: requester.userId,
    },
    { now, runningOn: null },
  );
  if (opening === undefined) throw new Error("No action recorded");
  await expect(request(requester, opening.id + 1)).rejects.toThrow(
    new UserError(STILL_OPENING),
  );
  const [current] = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.discordUserId, requester.userId));
  const replaced = buildMember();
  await db.insert(user).values({
    discordUserId: replaced.userId,
    discordUsername: replaced.username,
    discordNickname: "Replaced",
    discordAvatarUrl: "",
    mergedIntoUserId: current?.id,
    mergedAt: now,
  });
  await expect(request(replaced, opening.id + 1)).rejects.toThrow(
    new UserError(STILL_OPENING),
  );
  const unfinished = await request(requester, opening.id);
  expect(unfinished).toEqual({ request: first.request, resumed: true });

  await db.transaction((tx) =>
    linkReviewThread(tx, first.request.id, "300000000000000001"),
  );
  await expect(request(requester, opening.id)).rejects.toThrow(
    new UserError(alreadyPending("300000000000000001")),
  );
  const rows = await db
    .select({ id: nameChangeRequest.id })
    .from(nameChangeRequest)
    .innerJoin(user, eq(user.id, nameChangeRequest.requesterUserId))
    .where(eq(user.discordUserId, requester.userId));
  expect(rows).toHaveLength(1);
});

test("a pending request whose thread was deleted is unlinked once, and the next request resumes it", async () => {
  const { db } = database;
  const requester = buildMember({ nickname: "Old" });
  const { request: created } = await request(requester);
  await db.transaction((tx) => linkReviewThread(tx, created.id, "gone"));

  const linked = await pendingReviewThread(db, requester.userId);
  expect(linked).toEqual({ requestId: created.id, threadId: "gone" });
  await db.transaction((tx) => unlinkReviewThread(tx, linked!));
  await db.transaction((tx) => unlinkReviewThread(tx, linked!));

  expect(await pendingReviewThread(db, requester.userId)).toBeUndefined();
  const again = await request(requester);
  expect(again).toMatchObject({ request: { id: created.id }, resumed: true });
});

async function untilWaitingOnLock(): Promise<void> {
  const { rows } = await database.db.execute(sql`
    select 1 from pg_stat_activity
    where datname = current_database() and wait_event_type = 'Lock'`);
  if (rows.length === 0) await untilWaitingOnLock();
}

test("a request from a replaced account that waited on the surviving user's lock is refused", async () => {
  const { db } = database;
  const survivor = buildMember();
  await request(survivor);
  const [current] = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.discordUserId, survivor.userId));
  await db
    .update(nameChangeRequest)
    .set({ status: "DENIED" })
    .where(eq(nameChangeRequest.requesterUserId, current!.id));
  const replaced = buildMember();
  await db.insert(user).values({
    discordUserId: replaced.userId,
    discordUsername: replaced.username,
    discordNickname: "Replaced",
    discordAvatarUrl: "",
    mergedIntoUserId: current!.id,
    mergedAt: now,
  });
  const saved = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const threadId = "300000000000000002";
  const first = db.transaction(async (tx) => {
    const { request: made } = await createNameRequest(tx, {
      member: survivor,
      requestedName: "Newer",
      reason: "Typo",
      actionId: 0,
    });
    await linkReviewThread(tx, made.id, threadId);
    saved.resolve();
    await gate.promise;
  });
  await saved.promise;
  const second = request(replaced);
  await untilWaitingOnLock();
  gate.resolve();
  await first;
  await expect(second).rejects.toThrow(new UserError(alreadyPending(threadId)));
});
