import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { user } from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import type { Member } from "../../discord/port.ts";
import { createTestApp, type TestApp } from "../../testing/app.ts";
import { ensureUsers, mergedAccounts } from "./store.ts";

let database: TestDatabase;
let bot: TestApp;

beforeAll(async () => {
  database = await createTestDatabase();
  bot = await createTestApp({ db: database.db });
});

afterAll(async () => {
  bot.stop();
  await database.drop();
});

const member = (n: number, names: Partial<Member> = {}): Member => ({
  userId: String(100000000000000000n + BigInt(n)),
  username: `user${n}`,
  globalName: null,
  nickname: null,
  avatarUrl: `https://cdn.example/${n}.png`,
  roleIds: [],
  isBot: false,
  isOwner: false,
  ...names,
});

test("ensureUsers for 50 members is one statement and keeps existing base nicknames", async () => {
  const { db } = bot.app;
  await db.insert(user).values(
    [0, 1].map((n) => ({
      discordUserId: member(n).userId,
      discordUsername: "old",
      discordNickname: `Kept${n}`,
      discordAvatarUrl: "",
    })),
  );
  const members = Array.from({ length: 50 }, (_, n) =>
    member(n, {
      nickname: n % 3 === 0 ? `Nick${n}` : null,
      globalName: n % 3 === 1 ? `Global${n}` : null,
    }),
  );

  for (let run = 0; run < 2; run += 1) {
    const before = db.statements();
    const ensured = await ensureUsers(db, members);
    expect(db.statements() - before).toBe(1);
    expect(ensured).toHaveLength(50);
  }

  const rows = await db.select().from(user);
  const byId = new Map(rows.map((row) => [row.discordUserId, row]));
  expect(rows).toHaveLength(50);
  expect(byId.get(member(0).userId)).toMatchObject({
    discordNickname: "Kept0",
    discordUsername: "user0",
    discordAvatarUrl: "https://cdn.example/0.png",
  });
  expect(byId.get(member(1).userId)?.discordNickname).toBe("Kept1");
  expect(byId.get(member(3).userId)?.discordNickname).toBe("Nick3");
  expect(byId.get(member(4).userId)?.discordNickname).toBe("Global4");
  expect(byId.get(member(5).userId)?.discordNickname).toBe("user5");
});

test("ensureUsers for a merged account returns the user it was merged into, in one statement", async () => {
  const { db } = bot.app;
  const [kept] = await db
    .insert(user)
    .values({
      discordUserId: member(200).userId,
      discordUsername: "new",
      discordNickname: "New",
      discordAvatarUrl: "",
    })
    .returning({ id: user.id });
  await db.insert(user).values({
    discordUserId: member(201).userId,
    discordUsername: "old",
    discordNickname: "Old",
    discordAvatarUrl: "",
    mergedIntoUserId: kept?.id,
    mergedAt: new Date(),
  });

  for (let run = 0; run < 2; run += 1) {
    const before = db.statements();
    const ensured = await ensureUsers(db, [member(201), member(200)]);
    expect(db.statements() - before).toBe(1);
    const byDiscordId = new Map(ensured.map((u) => [u.discordUserId, u]));
    expect(byDiscordId.get(member(201).userId)).toEqual({
      id: kept?.id,
      discordUserId: member(201).userId,
      merged: true,
    });
    expect(byDiscordId.get(member(200).userId)).toEqual({
      id: kept?.id,
      discordUserId: member(200).userId,
      merged: false,
    });
  }
});

test("mergedAccounts for a batch returns only its replaced accounts, in one statement", async () => {
  const { db } = bot.app;
  const [kept] = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.discordUserId, member(200).userId));
  await db.insert(user).values({
    discordUserId: member(202).userId,
    discordUsername: "outside",
    discordNickname: "Outside",
    discordAvatarUrl: "",
    mergedIntoUserId: kept?.id,
    mergedAt: new Date(),
  });
  const batch = [member(201).userId, member(200).userId, member(0).userId];

  for (let run = 0; run < 2; run += 1) {
    const before = db.statements();
    expect(await mergedAccounts(db, batch)).toEqual(
      new Set([member(201).userId]),
    );
    expect(db.statements() - before).toBe(1);
  }
  const before = db.statements();
  expect(await mergedAccounts(db, [])).toEqual(new Set());
  expect(db.statements() - before).toBe(0);
});
