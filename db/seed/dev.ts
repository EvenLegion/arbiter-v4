import { inArray } from "drizzle-orm";
import type { Db } from "../../src/db/client.ts";
import {
  event,
  eventParticipantStat,
  merit,
  user,
} from "../../src/db/schema/index.ts";
import {
  buildAward,
  buildEvent,
  buildUser,
  snowflake,
  type NewAward,
} from "../../src/testing/fixtures.ts";
import {
  EVENT_TIERS,
  type MeritTypeCode,
  type Reference,
} from "./reference.ts";

const BADGE_FLOORS = [
  1, 2, 3, 4, 5, 6, 8, 11, 14, 18, 22, 27, 32, 40, 48, 60, 72, 86, 100, 116,
  134, 154, 174, 194, 214, 240, 267, 307, 347, 400, 467, 547, 640, 747, 867,
  1000,
];
const TOTALS = [-1, 0, ...BADGE_FLOORS];
const STAFF_ID = snowflake(1);
const LARGE = {
  users: 3_000,
  events: 600,
  manualAwards: 3_000,
  first: 100_000,
};
const CHUNK = 1_000;
const HOUR = 3_600_000;
const START = Date.UTC(2026, 10, 1, 19);

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type DevSeedResult = {
  readonly small: boolean;
  readonly large: boolean;
};

export async function seedDev(
  db: Db,
  reference: Reference,
  options: { readonly large: boolean },
): Promise<DevSeedResult> {
  const markers = await db
    .select({ discordUserId: user.discordUserId })
    .from(user)
    .where(inArray(user.discordUserId, [STAFF_ID, snowflake(LARGE.first)]));
  const seeded = new Set(markers.map((row) => row.discordUserId));
  const small = !seeded.has(STAFF_ID);
  const large = options.large && !seeded.has(snowflake(LARGE.first));
  await db.transaction(async (tx) => {
    if (small) await seedSmall(tx, reference);
    if (large) await seedLarge(tx, reference);
  });
  return { small, large };
}

function awardOf(
  reference: Reference,
  code: MeritTypeCode,
  people: Pick<NewAward, "userId" | "awardedByUserId">,
  extra: Partial<NewAward> = {},
): NewAward {
  const type = reference.meritTypes.get(code);
  if (type === undefined) throw new Error(`Merit type ${code} is not seeded`);
  return buildAward(
    { ...people, meritTypeId: type.id },
    { points: type.meritAmount, source: "MANUAL", ...extra },
  );
}

async function insertAwards(db: Tx, awards: readonly NewAward[]) {
  for (let i = 0; i < awards.length; i += CHUNK) {
    await db.insert(merit).values(awards.slice(i, i + CHUNK));
  }
}

async function seedSmall(db: Tx, reference: Reference) {
  const [staff, ...members] = await db
    .insert(user)
    .values([
      buildUser({ discordUserId: STAFF_ID, discordNickname: "Dev Staff" }),
      ...TOTALS.map((total, i) =>
        buildUser({
          discordUserId: snowflake(10 + i),
          discordUsername: `member${i}`,
          discordNickname: `Member ${total}`,
        }),
      ),
    ])
    .returning({ id: user.id });
  const host = staff?.id ?? "";
  const [finalized] = await db
    .insert(event)
    .values(
      buildEvent(
        {
          hostUserId: host,
          eventTierId: reference.eventTiers.get("TIER_1") ?? 0,
        },
        {
          name: "Finalized op",
          state: "FINALIZED_WITH_MERITS",
          startedAt: new Date(START),
          endedAt: new Date(START + HOUR),
          reviewReadyAt: new Date(START + HOUR),
          reviewFinalizedAt: new Date(START + 2 * HOUR),
          reviewFinalizedByUserId: host,
          trackedSeconds: 3_600,
        },
      ),
    )
    .returning({ id: event.id });
  const attended = members.filter((_, i) => (TOTALS[i] ?? 0) >= 8);
  await db.insert(eventParticipantStat).values(
    attended.map((m) => ({
      eventSessionId: finalized?.id ?? 0,
      userId: m.id,
      attendedSeconds: 3_600,
    })),
  );
  const award = (
    code: MeritTypeCode,
    userId: string,
    extra: Partial<NewAward> = {},
  ) => awardOf(reference, code, { userId, awardedByUserId: host }, extra);
  const eventId = finalized?.id ?? 0;
  const awards = [
    award("CENTURION_HOST_MERIT", host, {
      source: "HOST",
      eventSessionId: eventId,
      retryKey: `event:${eventId}:host`,
    }),
    ...members.flatMap((m, i) => {
      const went = attended.includes(m);
      const rest = (TOTALS[i] ?? 0) - (went ? 1 : 0);
      return [
        ...(went
          ? [
              award("TIER_1", m.id, {
                source: "ATTENDANCE",
                eventSessionId: eventId,
                retryKey: `event:${eventId}:attendee:${m.id}`,
              }),
            ]
          : []),
        ...Array.from({ length: Math.max(0, -rest) }, () =>
          award("DEMERIT", m.id, { reason: "Seeded demerit" }),
        ),
        ...Array.from({ length: Math.floor(Math.max(0, rest) / 4) }, () =>
          award("TESSERARIUS_MERIT", m.id),
        ),
        ...Array.from({ length: Math.max(0, rest) % 4 }, () =>
          award("COMMANDER_MERIT", m.id),
        ),
      ];
    }),
  ];
  await insertAwards(db, awards);
}

function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4_294_967_296) * below);
  };
}

async function seedLarge(db: Tx, reference: Reference) {
  const pick = random(4);
  const users = await db
    .insert(user)
    .values(
      Array.from({ length: LARGE.users }, (_, i) =>
        buildUser({ discordUserId: snowflake(LARGE.first + i) }),
      ),
    )
    .returning({ id: user.id });
  const someone = () => users[pick(users.length)]?.id ?? "";
  const plan = Array.from({ length: LARGE.events }, (_, i) => ({
    code: EVENT_TIERS[pick(EVENT_TIERS.length)]?.code ?? "TIER_1",
    startedAt: new Date(START - (LARGE.events - i) * 30 * HOUR),
  }));
  const events = await db
    .insert(event)
    .values(
      plan.map((op) =>
        buildEvent(
          {
            hostUserId: someone(),
            eventTierId: reference.eventTiers.get(op.code) ?? 0,
          },
          {
            threadId: snowflake(
              LARGE.first * 10 + op.startedAt.getTime() / HOUR,
            ),
            state: "FINALIZED_WITH_MERITS",
            startedAt: op.startedAt,
            endedAt: new Date(op.startedAt.getTime() + 2 * HOUR),
            reviewReadyAt: new Date(op.startedAt.getTime() + 2 * HOUR),
            reviewFinalizedAt: new Date(op.startedAt.getTime() + 3 * HOUR),
          },
        ),
      ),
    )
    .returning({ id: event.id });
  const award = (
    code: MeritTypeCode,
    userId: string,
    extra: Partial<NewAward> = {},
  ) => awardOf(reference, code, { userId, awardedByUserId: someone() }, extra);
  const manual: MeritTypeCode[] = [
    "COMMANDER_MERIT",
    "TESSERARIUS_MERIT",
    "DEMERIT",
  ];
  const awards = [
    ...events.flatMap((op, i) => {
      const attendees = new Set(
        Array.from({ length: 10 + pick(50) }, () => someone()),
      );
      return [...attendees].map((userId) =>
        award(plan[i]?.code ?? "TIER_1", userId, {
          source: "ATTENDANCE",
          eventSessionId: op.id,
          retryKey: `event:${op.id}:attendee:${userId}`,
          createdAt: plan[i]?.startedAt ?? new Date(START),
        }),
      );
    }),
    ...Array.from({ length: LARGE.manualAwards }, () =>
      award(manual[pick(manual.length)] ?? "COMMANDER_MERIT", someone()),
    ),
  ];
  await insertAwards(db, awards);
}
