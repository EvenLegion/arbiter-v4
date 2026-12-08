import { and, eq, inArray, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { union } from "drizzle-orm/pg-core";
import type { Db } from "../db/client.ts";
import { action } from "../db/schema/index.ts";
import { assertTransition, type ActionStatus } from "./machine.ts";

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
    .onConflictDoNothing({ target: action.dedupeKey })
    .returning();
  return row;
}

export interface Claim {
  readonly workerId: string;
  readonly now: Date;
  readonly kinds: readonly string[];
  readonly bulkKinds: readonly string[];
  readonly free: number;
  readonly bulkFree: number;
}

const claimable = (now: Date): SQL | undefined =>
  or(
    and(eq(action.status, "QUEUED"), lte(action.runAt, now)),
    and(eq(action.status, "RUNNING"), lt(action.leaseUntil, now)),
  );

export async function claimActions(db: Db, claim: Claim): Promise<ActionRow[]> {
  const { now, free } = claim;
  assertTransition("QUEUED", "RUNNING");
  assertTransition("RUNNING", "QUEUED");
  const pick = (name: string, kinds: readonly string[], limit: number) =>
    db.$with(name).as(
      db
        .select({ id: action.id, runAt: action.runAt })
        .from(action)
        .where(and(inArray(action.kind, [...kinds]), claimable(now)))
        .orderBy(action.runAt, action.id)
        .limit(limit)
        .for("update", { skipLocked: true }),
    );
  const groups = [];
  if (claim.kinds.length > 0)
    groups.push(pick("interactive", claim.kinds, free));
  if (claim.bulkKinds.length > 0 && claim.bulkFree > 0) {
    groups.push(pick("bulk", claim.bulkKinds, Math.min(free, claim.bulkFree)));
  }
  const [first, second] = groups;
  if (first === undefined || free <= 0) return [];
  const picked = db.$with("picked").as(
    second === undefined
      ? db.select().from(first)
      : union(db.select().from(first), db.select().from(second))
          .orderBy(sql`"runAt"`)
          .limit(free),
  );
  return db
    .with(...groups, picked)
    .update(action)
    .set({
      status: "RUNNING",
      workerId: claim.workerId,
      leaseUntil: leaseFrom(now),
      startedAt: sql`coalesce(${action.startedAt}, ${now})`,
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

export async function saveSteps(
  tx: Db | Tx,
  owner: Fence & { readonly id: number },
  steps: unknown,
  now: Date,
): Promise<boolean> {
  const saved = await tx
    .update(action)
    .set({ steps, leaseUntil: leaseFrom(now) })
    .where(
      and(eq(action.id, owner.id), eq(action.status, "RUNNING"), fenced(owner)),
    )
    .returning({ id: action.id });
  return saved.length === 1;
}

export async function transition(
  db: Db,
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
