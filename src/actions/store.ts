import {
  and,
  eq,
  gt,
  inArray,
  lt,
  lte,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias, union } from "drizzle-orm/pg-core";
import type { Db } from "../db/client.ts";
import { action } from "../db/schema/index.ts";
import { assertTransition, TERMINAL, type ActionStatus } from "./machine.ts";

export type ActionRow = typeof action.$inferSelect;

type ActionFields = Partial<typeof action.$inferInsert>;

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export const LEASE_MS = 60_000;

export const leaseFrom = (now: Date) => new Date(now.getTime() + LEASE_MS);

export interface NewAction {
  readonly kind: string;
  readonly payload: unknown;
  readonly source: ActionRow["source"];
  readonly actorDiscordUserId?: string | null;
  readonly dedupeKey?: string | null;
  readonly singletonKey?: string | null;
  readonly replyToken?: string | null;
  readonly replyExpiresAt?: Date | null;
}

export async function insertAction(
  db: Db,
  values: NewAction,
  options: { readonly now: Date; readonly runningOn: string | null },
): Promise<ActionRow | undefined> {
  const { now, runningOn } = options;
  const status: ActionStatus = runningOn === null ? "QUEUED" : "RUNNING";
  assertTransition("new", status);
  const running =
    runningOn === null
      ? {}
      : { workerId: runningOn, leaseUntil: leaseFrom(now), startedAt: now };
  const [row] = await db
    .insert(action)
    .values({ ...values, status, runAt: now, ...running })
    .onConflictDoNothing()
    .returning();
  return row;
}

export async function findConflicting(
  db: Db,
  keys: { readonly dedupeKey: string | null; readonly singletonKey: string },
): Promise<ActionRow[]> {
  return db
    .select()
    .from(action)
    .where(
      or(
        keys.dedupeKey === null
          ? undefined
          : eq(action.dedupeKey, keys.dedupeKey),
        and(
          eq(action.singletonKey, keys.singletonKey),
          inArray(action.status, ["QUEUED", "RUNNING"]),
        ),
      ),
    );
}

export interface Claim {
  readonly workerId: string;
  readonly now: Date;
  readonly kinds: readonly string[];
  readonly bulkKinds: readonly string[];
  readonly interactiveKinds: readonly string[];
  readonly free: number;
  readonly bulkFree: number;
  readonly running?: readonly number[];
}

const claimable = (now: Date, running: readonly number[]): SQL | undefined =>
  and(
    or(
      and(eq(action.status, "QUEUED"), lte(action.runAt, now)),
      and(eq(action.status, "RUNNING"), lt(action.leaseUntil, now)),
    ),
    running.length === 0 ? undefined : notInArray(action.id, [...running]),
  );

export async function renewLeases(
  db: Db,
  workerId: string,
  held: readonly { readonly id: number; readonly attempts: number }[],
  now: Date,
): Promise<void> {
  if (held.length === 0) return;
  await db
    .update(action)
    .set({ leaseUntil: leaseFrom(now) })
    .where(
      and(
        eq(action.status, "RUNNING"),
        eq(action.workerId, workerId),
        or(
          ...held.map((h) =>
            and(eq(action.id, h.id), eq(action.attempts, h.attempts)),
          ),
        ),
      ),
    );
}

export async function nextRunAt(
  db: Db,
  kinds: readonly string[],
  now: Date,
): Promise<Date | undefined> {
  if (kinds.length === 0) return undefined;
  const [row] = await db
    .select({
      runAt: sql<Date | null>`min(${action.runAt})`.mapWith(action.runAt),
    })
    .from(action)
    .where(
      and(
        eq(action.status, "QUEUED"),
        inArray(action.kind, [...kinds]),
        gt(action.runAt, now),
      ),
    );
  return row?.runAt ?? undefined;
}

export async function claimActions(db: Db, claim: Claim): Promise<ActionRow[]> {
  const { now, free } = claim;
  assertTransition("QUEUED", "RUNNING");
  assertTransition("RUNNING", "QUEUED");
  const rank = sql<number>`case when ${inArray(action.kind, [...claim.interactiveKinds])} then 0 else 1 end`;
  const pick = (name: string, kinds: readonly string[], limit: number) =>
    db.$with(name).as(
      db
        .select({ id: action.id, runAt: action.runAt, rank: rank.as("rank") })
        .from(action)
        .where(
          and(
            inArray(action.kind, [...kinds]),
            claimable(now, claim.running ?? []),
          ),
        )
        .orderBy(rank, action.runAt, action.id)
        .limit(limit)
        .for("update", { skipLocked: true }),
    );
  const groups = [];
  if (claim.kinds.length > 0) groups.push(pick("ordinary", claim.kinds, free));
  if (claim.bulkKinds.length > 0 && claim.bulkFree > 0) {
    groups.push(pick("bulk", claim.bulkKinds, Math.min(free, claim.bulkFree)));
  }
  const [first, second] = groups;
  if (first === undefined || free <= 0) return [];
  const picked = db.$with("picked").as(
    second === undefined
      ? db.select().from(first)
      : union(db.select().from(first), db.select().from(second))
          .orderBy(sql`"rank"`, sql`"runAt"`, sql`"id"`)
          .limit(free),
  );
  return db
    .with(...groups, picked)
    .update(action)
    .set({
      status: "RUNNING",
      workerId: claim.workerId,
      leaseUntil: leaseFrom(now),
      startedAt: sql`coalesce(${action.startedAt}, ${sql.param(now, action.startedAt)})`,
      attempts: sql`${action.attempts} + case when ${action.status} = 'RUNNING' then 1 else 0 end`,
    })
    .where(
      and(
        inArray(action.id, db.select({ id: picked.id }).from(picked)),
        or(eq(action.status, "QUEUED"), lt(action.leaseUntil, now)),
      ),
    )
    .returning();
}

export interface Fence {
  readonly workerId: string;
  readonly attempts: number;
}

const fenced = (fence: Fence) =>
  and(eq(action.workerId, fence.workerId), eq(action.attempts, fence.attempts));

export type Owner = Fence & { readonly id: number };

export const owned = (owner: Owner) =>
  and(eq(action.id, owner.id), eq(action.status, "RUNNING"), fenced(owner));

export interface Saved {
  readonly cancelRequestedAt: Date | null;
}

export async function saveSteps(
  tx: Db | Tx,
  owner: Owner,
  steps: unknown,
  now: Date,
  progress?: unknown,
): Promise<Saved | undefined> {
  const [saved] = await tx
    .update(action)
    .set({
      steps,
      leaseUntil: leaseFrom(now),
      ...(progress === undefined ? {} : { progress }),
    })
    .where(owned(owner))
    .returning({ cancelRequestedAt: action.cancelRequestedAt });
  return saved;
}

export async function requestCancel(
  tx: Db | Tx,
  id: number,
  now: Date,
): Promise<"QUEUED" | "RUNNING" | undefined> {
  const at = sql.param(now, action.runAt);
  const [row] = await tx
    .update(action)
    .set({
      cancelRequestedAt: sql`coalesce(${action.cancelRequestedAt}, ${at})`,
      runAt: sql`case when ${action.status} = 'QUEUED' then least(${action.runAt}, ${at}) else ${action.runAt} end`,
    })
    .where(
      and(eq(action.id, id), inArray(action.status, ["QUEUED", "RUNNING"])),
    )
    .returning({ status: action.status });
  if (row === undefined) return undefined;
  return row.status === "QUEUED" ? "QUEUED" : "RUNNING";
}

export async function pruneActions(db: Db | Tx, before: Date): Promise<number> {
  const deleted = await db
    .delete(action)
    .where(
      and(
        inArray(action.status, [...TERMINAL]),
        lt(action.createdAt, before),
        lt(action.finishedAt, before),
      ),
    );
  return deleted.rowCount ?? 0;
}

export async function transition(
  db: Db | Tx,
  change: {
    readonly id: number;
    readonly from: ActionStatus;
    readonly to: ActionStatus;
    readonly fence?: Fence;
    readonly set?: ActionFields;
  },
): Promise<boolean> {
  assertTransition(change.from, change.to);
  const changed = await db
    .update(action)
    .set({ ...change.set, status: change.to })
    .where(
      and(
        eq(action.id, change.id),
        eq(action.status, change.from),
        change.fence === undefined ? undefined : fenced(change.fence),
      ),
    )
    .returning({ id: action.id });
  return changed.length === 1;
}

export async function recordDelivery(
  db: Db,
  id: number,
  reportDeliveredVia: string | null,
): Promise<void> {
  await db.update(action).set({ reportDeliveredVia }).where(eq(action.id, id));
}

export async function findByDedupeKey(
  db: Db,
  dedupeKey: string,
): Promise<ActionRow | undefined> {
  const [row] = await db
    .select()
    .from(action)
    .where(eq(action.dedupeKey, dedupeKey));
  return row;
}

export async function queuedState(
  db: Db,
  id: number,
  bulkKinds: readonly string[],
): Promise<{ status: ActionStatus; holder: number | null } | undefined> {
  const other = alias(action, "holder");
  const holder =
    bulkKinds.length === 0
      ? sql<null>`null`
      : sql<number | null>`(${db
          .select({ id: other.id })
          .from(other)
          .where(
            and(
              eq(other.status, "RUNNING"),
              inArray(other.kind, [...bulkKinds]),
            ),
          )
          .orderBy(other.startedAt)
          .limit(1)})`;
  const [row] = await db
    .select({ status: action.status, holder })
    .from(action)
    .where(eq(action.id, id));
  return row;
}
