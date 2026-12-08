import {
  and,
  eq,
  getTableName,
  inArray,
  isNotNull,
  or,
  sql,
} from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import { UserError } from "../../actions/errors.ts";
import type { Db } from "../../db/client.ts";
import {
  division,
  divisionMembership,
  event,
  eventChannel,
  eventParticipantStat,
  eventReviewDecision,
  merit,
  nameChangeRequest,
  user,
} from "../../db/schema/index.ts";
import { ensureUsers, type Profile } from "../members/store.ts";
import { uniteHistory } from "./unite.ts";
import { blockerText } from "./view.ts";

export type Tx = Pick<Db, "select" | "insert" | "update" | "delete">;

const REASSIGNED = {
  nameChanges: [
    nameChangeRequest.requesterUserId,
    nameChangeRequest.reviewerUserId,
  ],
  awards: [merit.userId, merit.awardedByUserId],
  events: [event.hostUserId, event.reviewFinalizedByUserId],
  eventChannels: [eventChannel.addedByUserId],
} as const;

const UNITED = {
  memberships: [divisionMembership.userId, divisionMembership.divisionId],
  attendance: [
    eventParticipantStat.userId,
    eventParticipantStat.eventSessionId,
  ],
  decisions: [
    eventReviewDecision.targetUserId,
    eventReviewDecision.eventSessionId,
  ],
} as const;

const columnName = (column: AnyPgColumn) =>
  `${getTableName(column.table)}.${column.name}`;

export const USER_REFERENCES = {
  handled: [
    ...Object.values(REASSIGNED).flat(),
    ...Object.values(UNITED).map(([owner]) => owner),
    user.mergedIntoUserId,
  ].map(columnName),
  leftAlone: [
    "ApiIntegration.createdByUserId",
    "ApiIntegration.updatedByUserId",
    "ApiIntegration.archivedByUserId",
    "ApiCredential.createdByUserId",
    "ApiCredential.revokedByUserId",
  ],
} as const;

export interface ReplacementPair {
  readonly oldDiscordUserId: string;
  readonly newDiscordUserId: string;
}

export type Blocker =
  | { readonly kind: "same_user" }
  | { readonly kind: "old_missing" }
  | { readonly kind: "new_missing" }
  | { readonly kind: "old_merged_elsewhere" }
  | { readonly kind: "new_merged" }
  | { readonly kind: "in_event"; readonly account: "old" | "new" };

export type ReplacementCounts = Readonly<
  Record<keyof typeof REASSIGNED | keyof typeof UNITED, number>
>;

export type ReplacementOverlaps = Readonly<
  Record<keyof typeof UNITED, number>
> & {
  readonly pendingNames: boolean;
  readonly awardEvents: readonly {
    readonly id: number;
    readonly name: string;
  }[];
};

export interface ReplacementPreview {
  readonly blockers: readonly Blocker[];
  readonly alreadyReplaced: boolean;
  readonly counts: ReplacementCounts;
  readonly overlaps: ReplacementOverlaps;
  readonly copiedNickname: string | null;
}

export type Replacement =
  | {
      readonly kind: "replaced";
      readonly counts: ReplacementCounts;
      readonly copiedNickname: string | null;
    }
  | { readonly kind: "already_replaced"; readonly counts: ReplacementCounts };

const NO_OVERLAPS = { memberships: 0, attendance: 0, decisions: 0 };
const NO_COUNTS: ReplacementCounts = {
  nameChanges: 0,
  awards: 0,
  events: 0,
  eventChannels: 0,
  ...NO_OVERLAPS,
};

const merged = alias(user, "merged");

function accounts(db: Tx, pair: ReplacementPair) {
  return db
    .select({
      id: user.id,
      discordUserId: user.discordUserId,
      discordNickname: user.discordNickname,
      mergedIntoUserId: user.mergedIntoUserId,
    })
    .from(user)
    .where(
      or(
        inArray(user.discordUserId, [
          pair.oldDiscordUserId,
          pair.newDiscordUserId,
        ]),
        inArray(
          user.mergedIntoUserId,
          db
            .select({ id: merged.id })
            .from(merged)
            .where(eq(merged.discordUserId, pair.oldDiscordUserId)),
        ),
      ),
    )
    .orderBy(user.id);
}

type Account = Awaited<ReturnType<typeof accounts>>[number];

async function inOpenEvents(db: Tx, ids: string[]): Promise<Set<string>> {
  const open = inArray(event.state, ["ACTIVE", "ENDED_PENDING_REVIEW"]);
  const rows = await db
    .select({ id: eventParticipantStat.userId })
    .from(eventParticipantStat)
    .innerJoin(event, eq(event.id, eventParticipantStat.eventSessionId))
    .where(and(inArray(eventParticipantStat.userId, ids), open))
    .union(
      db
        .select({ id: event.hostUserId })
        .from(event)
        .where(and(inArray(event.hostUserId, ids), open)),
    );
  return new Set(rows.map((row) => row.id));
}

async function assess(db: Tx, rows: readonly Account[], pair: ReplacementPair) {
  const old = rows.find((r) => r.discordUserId === pair.oldDiscordUserId);
  const next = rows.find((r) => r.discordUserId === pair.newDiscordUserId);
  const result = (blockers: Blocker[], alreadyReplaced = false) => ({
    old,
    new: next,
    blockers,
    alreadyReplaced,
  });
  if (pair.oldDiscordUserId === pair.newDiscordUserId) {
    return result([{ kind: "same_user" }]);
  }
  const blockers: Blocker[] = [];
  if (old === undefined) blockers.push({ kind: "old_missing" });
  if (next === undefined) blockers.push({ kind: "new_missing" });
  if (old === undefined) return result(blockers);
  if (next !== undefined && old.mergedIntoUserId === next.id) {
    return result([], true);
  }
  if (old.mergedIntoUserId !== null) {
    blockers.push({ kind: "old_merged_elsewhere" });
  }
  if (next !== undefined && next.mergedIntoUserId !== null) {
    blockers.push({ kind: "new_merged" });
  }
  const open = await inOpenEvents(db, [old.id, ...(next ? [next.id] : [])]);
  if (open.has(old.id)) blockers.push({ kind: "in_event", account: "old" });
  if (next && open.has(next.id)) {
    blockers.push({ kind: "in_event", account: "new" });
  }
  return result(blockers);
}

function copiedNickname(old: Account, next?: Account): string | null {
  return old.discordNickname.trim() !== "" &&
    old.discordNickname !== next?.discordNickname
    ? old.discordNickname
    : null;
}

const referencing = (columns: readonly AnyPgColumn[], userId: string) =>
  or(...columns.map((column) => eq(column, userId)));

export async function membershipRoleIds(
  db: Pick<Db, "select">,
  discordUserId: string,
  excluded: ReadonlySet<string>,
): Promise<string[]> {
  const rows = await db
    .select({ roleId: division.discordRoleId })
    .from(divisionMembership)
    .innerJoin(user, eq(user.id, divisionMembership.userId))
    .innerJoin(division, eq(division.id, divisionMembership.divisionId))
    .where(
      and(
        eq(user.discordUserId, discordUserId),
        isNotNull(division.discordRoleId),
      ),
    );
  return rows.flatMap((row) =>
    row.roleId === null || excluded.has(row.roleId) ? [] : [row.roleId],
  );
}

export async function previewReplacement(
  db: Db,
  pair: ReplacementPair,
): Promise<ReplacementPreview> {
  const {
    old,
    new: next,
    ...assessment
  } = await assess(db, await accounts(db, pair), pair);
  if (old === undefined || old.id === next?.id) {
    return {
      ...assessment,
      counts: NO_COUNTS,
      overlaps: { ...NO_OVERLAPS, pendingNames: false, awardEvents: [] },
      copiedNickname: null,
    };
  }
  const [from, to] = [old.id, next?.id];
  const count = (columns: readonly [AnyPgColumn, ...AnyPgColumn[]]) =>
    db.$count(columns[0].table, referencing(columns, from));
  const shared = ([owner, key]: readonly [AnyPgColumn, AnyPgColumn]) =>
    to === undefined
      ? sql<number>`0`
      : db.$count(
          owner.table,
          and(
            eq(owner, from),
            inArray(
              key,
              db.select({ key }).from(owner.table).where(eq(owner, to)),
            ),
          ),
        );
  const [row] = await db
    .select({
      counts: {
        nameChanges: count(REASSIGNED.nameChanges),
        awards: count(REASSIGNED.awards),
        events: count(REASSIGNED.events),
        eventChannels: count(REASSIGNED.eventChannels),
        memberships: count([UNITED.memberships[0]]),
        attendance: count([UNITED.attendance[0]]),
        decisions: count([UNITED.decisions[0]]),
      },
      shared: {
        memberships: shared(UNITED.memberships),
        attendance: shared(UNITED.attendance),
        decisions: shared(UNITED.decisions),
        pendingNames:
          to === undefined
            ? sql<boolean>`false`
            : sql<boolean>`exists(${pending(db, from)}) and exists(${pending(db, to)})`,
      },
    })
    .from(user)
    .where(eq(user.id, from));
  if (row === undefined) throw new Error(`User ${from} was not found`);
  const awardEvents =
    to === undefined
      ? []
      : await db
          .select({ id: event.id, name: event.name })
          .from(event)
          .where(
            and(
              inArray(event.id, awardEventIds(db, from)),
              inArray(event.id, awardEventIds(db, to)),
            ),
          )
          .orderBy(event.id);
  return {
    ...assessment,
    counts: assessment.alreadyReplaced
      ? { ...NO_COUNTS, awards: row.counts.awards }
      : row.counts,
    overlaps: { ...row.shared, awardEvents },
    copiedNickname: copiedNickname(old, next),
  };
}

function pending(db: Tx, userId: string) {
  return db
    .select({ id: nameChangeRequest.id })
    .from(nameChangeRequest)
    .where(
      and(
        eq(nameChangeRequest.requesterUserId, userId),
        eq(nameChangeRequest.status, "PENDING"),
      ),
    );
}

function lockPair(tx: Tx, pair: ReplacementPair) {
  return accounts(tx, pair).for("update");
}

export async function replaceWithNewAccount(
  tx: Tx,
  pair: ReplacementPair,
  newMember: Profile | null,
  now: Date,
): Promise<Replacement> {
  await lockPair(tx, pair);
  if (newMember !== null) await ensureUsers(tx, [newMember]);
  return replaceAccount(tx, pair, now);
}

function awardEventIds(db: Tx, userId: string) {
  return db
    .select({ id: merit.eventSessionId })
    .from(merit)
    .where(eq(merit.userId, userId));
}

export async function replaceAccount(
  tx: Tx,
  pair: ReplacementPair,
  now: Date,
): Promise<Replacement> {
  const rows = await lockPair(tx, pair);
  const assessment = await assess(tx, rows, pair);
  const { old, new: next } = assessment;
  if (old === undefined || next === undefined || assessment.blockers.length) {
    const reasons = assessment.blockers.map(blockerText).join(" ");
    throw new UserError(`${reasons} Nothing was moved.`);
  }
  const [from, to] = [old.id, next.id];
  const reassign = async (
    columns: readonly [AnyPgColumn, ...AnyPgColumn[]],
  ) => {
    const swapped = columns.map((column) => [
      column.name,
      sql`case when ${column} = ${from} then ${to} else ${column} end`,
    ]);
    const result = await tx
      .update(columns[0].table)
      .set(Object.fromEntries(swapped))
      .where(referencing(columns, from));
    return result.rowCount ?? 0;
  };
  if (assessment.alreadyReplaced) {
    const awards = await reassign(REASSIGNED.awards);
    return { kind: "already_replaced", counts: { ...NO_COUNTS, awards } };
  }
  const counts: ReplacementCounts = {
    nameChanges: await reassign(REASSIGNED.nameChanges),
    awards: await reassign(REASSIGNED.awards),
    events: await reassign(REASSIGNED.events),
    eventChannels: await reassign(REASSIGNED.eventChannels),
    ...(await uniteHistory(tx, from, to, now)),
  };
  const nickname = copiedNickname(old, next);
  if (nickname !== null) {
    await tx
      .update(user)
      .set({ discordNickname: nickname })
      .where(eq(user.id, to));
  }
  await tx
    .update(user)
    .set({
      mergedIntoUserId: to,
      mergedAt: sql`coalesce(${user.mergedAt}, ${sql.param(now, user.mergedAt)})`,
    })
    .where(or(eq(user.id, from), eq(user.mergedIntoUserId, from)));
  return {
    kind: "replaced",
    counts,
    copiedNickname: nickname,
  };
}
