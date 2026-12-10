import {
  aliasedTable,
  and,
  eq,
  inArray,
  isNotNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { UserError, type Refusal } from "../../actions/errors.ts";
import type { Db } from "../../db/client.ts";
import {
  action,
  division,
  divisionMembership,
  nameChangeRequest,
  user,
} from "../../db/schema/index.ts";
import { ensureUsers, type Profile } from "../members/store.ts";
import type { PrefixDivision } from "../nicknames/policy.ts";
import { fitsNickname } from "./policy.ts";

export type Tx = Pick<Db, "select" | "insert" | "update">;

export type NameRequestStatus =
  (typeof nameChangeRequest.$inferSelect)["status"];

export interface NameRequest {
  readonly id: number;
  readonly requesterDiscordUserId: string;
  readonly currentName: string;
  readonly requestedName: string;
  readonly reason: string;
  readonly status: NameRequestStatus;
  readonly reviewThreadId: string | null;
  readonly reviewerDiscordUserId: string | null;
}

export const stillOpening = () =>
  new UserError(
    "Your name change request is still being set up.",
    "Try again in a minute. If it still says this after five minutes, tell staff.",
  );

export const threadNotReady = () =>
  new UserError(
    "This request's review thread is still being set up.",
    "Try again in a minute.",
  );

export const alreadyReviewed = (
  status: NameRequestStatus,
  reviewerDiscordUserId: string | null,
): UserError =>
  new UserError(
    `This request was already ${status === "APPROVED" ? "approved" : "denied"}${reviewerDiscordUserId === null ? "" : ` by <@${reviewerDiscordUserId}>`}.`,
    "Nothing more to do.",
  );

export const requestNotFound = (requestId: number): UserError =>
  new UserError(
    `I could not find name change request #${requestId}.`,
    "Nothing was changed. Nothing more to do.",
  );

export const OWNER_NAME: Refusal = [
  "Discord does not let me change the server owner's nickname, so I cannot take a name change request from you. Nothing was sent.",
  "Change your nickname yourself in Discord with Edit Server Profile.",
];

export const TOO_LONG_TO_REQUEST: Refusal = [
  "Requested name is too long once any division prefix is added.",
  "Please submit a shorter name that fits Discord nickname limits.",
];

export const TOO_LONG_TO_APPROVE: Refusal = [
  "Cannot approve this request because the resulting nickname, including any division prefix, would exceed Discord limits.",
  "Ask the requester for a shorter name.",
];

export const TOO_LONG_TO_EDIT: Refusal = [
  "Edited requested name is too long once any division prefix is added.",
  "Please choose a shorter name.",
];

export const alreadyPending = (threadId: string): Refusal => [
  `You already have a pending name change request: <#${threadId}>.`,
  "Wait for staff to review it.",
];

const requester = aliasedTable(user, "requester");
const reviewerUser = aliasedTable(user, "reviewer");

const requestColumns = {
  id: nameChangeRequest.id,
  requesterUserId: nameChangeRequest.requesterUserId,
  requesterDiscordUserId: requester.discordUserId,
  currentName: nameChangeRequest.currentName,
  requestedName: nameChangeRequest.requestedName,
  reason: nameChangeRequest.reason,
  status: nameChangeRequest.status,
  reviewThreadId: nameChangeRequest.reviewThreadId,
};

const divisionColumns = {
  divisionId: division.id,
  code: division.code,
  kind: division.kind,
  displayNamePrefix: division.displayNamePrefix,
};

type DivisionRow = {
  readonly divisionId: number | null;
  readonly code: string | null;
  readonly kind: PrefixDivision["kind"] | null;
  readonly displayNamePrefix: string | null;
};

function divisionsOf(rows: readonly DivisionRow[]): PrefixDivision[] {
  const byCode = new Map<string, PrefixDivision>();
  for (const { divisionId: id, code, kind, displayNamePrefix } of rows) {
    if (id !== null && code !== null && kind !== null) {
      byCode.set(code, { id, code, kind, displayNamePrefix });
    }
  }
  return [...byCode.values()];
}

export async function createNameRequest(
  tx: Tx,
  input: {
    readonly member: Profile;
    readonly requestedName: string;
    readonly reason: string;
    readonly actionId: number;
  },
): Promise<{ readonly request: NameRequest; readonly resumed: boolean }> {
  const [ensured] = await ensureUsers(tx, [input.member]);
  if (ensured === undefined) throw new Error("ensureUsers returned no user");
  await tx
    .select({ id: user.id })
    .from(user)
    .where(eq(user.id, ensured.id))
    .for("update");
  const rows = await tx
    .select({
      discordNickname: user.discordNickname,
      discordUsername: user.discordUsername,
      pending: {
        id: nameChangeRequest.id,
        currentName: nameChangeRequest.currentName,
        requestedName: nameChangeRequest.requestedName,
        reason: nameChangeRequest.reason,
        reviewThreadId: nameChangeRequest.reviewThreadId,
      },
      ...divisionColumns,
    })
    .from(user)
    .leftJoin(
      nameChangeRequest,
      and(
        eq(nameChangeRequest.requesterUserId, user.id),
        eq(nameChangeRequest.status, "PENDING"),
      ),
    )
    .leftJoin(divisionMembership, eq(divisionMembership.userId, user.id))
    .leftJoin(division, eq(division.id, divisionMembership.divisionId))
    .where(eq(user.id, ensured.id))
    .orderBy(nameChangeRequest.reviewThreadId, nameChangeRequest.id)
    .for("update", { of: user });
  const [first] = rows;
  if (first === undefined) throw new Error(`User ${ensured.id} vanished`);
  const { pending } = first;
  if (pending !== null) {
    if (pending.reviewThreadId !== null) {
      throw new UserError(...alreadyPending(pending.reviewThreadId));
    }
    const [other] = await tx
      .select({ id: action.id })
      .from(action)
      .where(
        and(
          eq(action.kind, "name.request"),
          inArray(
            action.actorDiscordUserId,
            tx
              .select({ discordUserId: user.discordUserId })
              .from(user)
              .where(
                or(
                  eq(user.id, ensured.id),
                  eq(user.mergedIntoUserId, ensured.id),
                ),
              ),
          ),
          inArray(action.status, ["QUEUED", "RUNNING"]),
          ne(action.id, input.actionId),
        ),
      )
      .limit(1);
    if (other !== undefined) throw stillOpening();
    const unfinished: NameRequest = {
      ...pending,
      requesterDiscordUserId: input.member.userId,
      status: "PENDING",
      reviewerDiscordUserId: null,
    };
    return { request: unfinished, resumed: true };
  }
  if (!fitsNickname(input.requestedName, divisionsOf(rows))) {
    throw new UserError(...TOO_LONG_TO_REQUEST);
  }
  const currentName = first.discordNickname || first.discordUsername;
  const [created] = await tx
    .insert(nameChangeRequest)
    .values({
      requesterUserId: ensured.id,
      currentName,
      requestedName: input.requestedName,
      reason: input.reason,
    })
    .returning({ id: nameChangeRequest.id });
  if (created === undefined) throw new Error("The request was not inserted");
  const request: NameRequest = {
    id: created.id,
    requesterDiscordUserId: input.member.userId,
    currentName,
    requestedName: input.requestedName,
    reason: input.reason,
    status: "PENDING",
    reviewThreadId: null,
    reviewerDiscordUserId: null,
  };
  return { request, resumed: false };
}

async function lockPending(tx: Tx, requestId: number) {
  const rows = await tx
    .select({ ...requestColumns, ...divisionColumns })
    .from(nameChangeRequest)
    .innerJoin(requester, eq(requester.id, nameChangeRequest.requesterUserId))
    .leftJoin(divisionMembership, eq(divisionMembership.userId, requester.id))
    .leftJoin(division, eq(division.id, divisionMembership.divisionId))
    .where(eq(nameChangeRequest.id, requestId))
    .for("update", { of: nameChangeRequest });
  const [first] = rows;
  if (first === undefined) throw requestNotFound(requestId);
  if (first.status !== "PENDING") {
    const reviewed = await findNameRequest(tx, requestId);
    throw alreadyReviewed(
      first.status,
      reviewed?.reviewerDiscordUserId ?? null,
    );
  }
  if (first.reviewThreadId === null) throw threadNotReady();
  const request: Row = {
    ...toRequest({ ...first, reviewerDiscordUserId: null }),
    requesterUserId: first.requesterUserId,
  };
  return { request, divisions: divisionsOf(rows) };
}

type Row = NameRequest & { readonly requesterUserId: string };

const toRequest = (row: Row): NameRequest => ({
  id: row.id,
  requesterDiscordUserId: row.requesterDiscordUserId,
  currentName: row.currentName,
  requestedName: row.requestedName,
  reason: row.reason,
  status: row.status,
  reviewThreadId: row.reviewThreadId,
  reviewerDiscordUserId: row.reviewerDiscordUserId,
});

export type Decision = "approve" | "deny";

export async function reviewNameRequest(
  tx: Tx,
  input: {
    readonly requestId: number;
    readonly reviewer: Profile;
    readonly decision: Decision;
    readonly now: Date;
  },
): Promise<NameRequest> {
  const [reviewer] = await ensureUsers(tx, [input.reviewer]);
  if (reviewer === undefined) throw new Error("ensureUsers returned no user");
  const { request, divisions } = await lockPending(tx, input.requestId);
  const approve = input.decision === "approve";
  if (approve && !fitsNickname(request.requestedName, divisions)) {
    throw new UserError(...TOO_LONG_TO_APPROVE);
  }
  const status = approve ? "APPROVED" : "DENIED";
  await tx
    .update(nameChangeRequest)
    .set({
      status,
      reviewerUserId: reviewer.id,
      reviewedAt: input.now,
      updatedAt: input.now,
    })
    .where(
      and(
        eq(nameChangeRequest.id, request.id),
        eq(nameChangeRequest.status, "PENDING"),
      ),
    );
  if (approve) {
    await tx
      .update(user)
      .set({ discordNickname: request.requestedName, updatedAt: input.now })
      .where(eq(user.id, request.requesterUserId));
  }
  return {
    ...toRequest(request),
    status,
    reviewerDiscordUserId: reviewer.discordUserId,
  };
}

export async function editNameRequest(
  tx: Tx,
  input: {
    readonly requestId: number;
    readonly requestedName: string;
    readonly now: Date;
  },
): Promise<{ readonly request: NameRequest; readonly previousName: string }> {
  const { request, divisions } = await lockPending(tx, input.requestId);
  if (!fitsNickname(input.requestedName, divisions)) {
    throw new UserError(...TOO_LONG_TO_EDIT);
  }
  await tx
    .update(nameChangeRequest)
    .set({ requestedName: input.requestedName, updatedAt: input.now })
    .where(eq(nameChangeRequest.id, request.id));
  return {
    request: { ...toRequest(request), requestedName: input.requestedName },
    previousName: request.requestedName,
  };
}

export async function pendingReviewThread(
  db: Pick<Db, "select">,
  discordUserId: string,
): Promise<{ requestId: number; threadId: string } | undefined> {
  const requesterIds = db
    .select({ id: sql`coalesce(${user.mergedIntoUserId}, ${user.id})` })
    .from(user)
    .where(eq(user.discordUserId, discordUserId));
  const [row] = await db
    .select({
      requestId: nameChangeRequest.id,
      threadId: nameChangeRequest.reviewThreadId,
    })
    .from(nameChangeRequest)
    .where(
      and(
        inArray(nameChangeRequest.requesterUserId, requesterIds),
        eq(nameChangeRequest.status, "PENDING"),
        isNotNull(nameChangeRequest.reviewThreadId),
      ),
    )
    .orderBy(nameChangeRequest.reviewThreadId, nameChangeRequest.id)
    .limit(1);
  if (row?.threadId == null) return undefined;
  return { requestId: row.requestId, threadId: row.threadId };
}

export async function unlinkReviewThread(
  tx: Tx,
  link: { readonly requestId: number; readonly threadId: string },
): Promise<void> {
  await tx
    .update(nameChangeRequest)
    .set({ reviewThreadId: null })
    .where(
      and(
        eq(nameChangeRequest.id, link.requestId),
        eq(nameChangeRequest.status, "PENDING"),
        eq(nameChangeRequest.reviewThreadId, link.threadId),
      ),
    );
}

export async function linkReviewThread(
  tx: Tx,
  requestId: number,
  threadId: string,
): Promise<void> {
  await tx
    .update(nameChangeRequest)
    .set({ reviewThreadId: threadId })
    .where(eq(nameChangeRequest.id, requestId));
}

export async function findNameRequest(
  db: Pick<Db, "select">,
  requestId: number,
): Promise<NameRequest | undefined> {
  const [row] = await db
    .select({
      ...requestColumns,
      reviewerDiscordUserId: reviewerUser.discordUserId,
    })
    .from(nameChangeRequest)
    .innerJoin(requester, eq(requester.id, nameChangeRequest.requesterUserId))
    .leftJoin(
      reviewerUser,
      eq(reviewerUser.id, nameChangeRequest.reviewerUserId),
    )
    .where(eq(nameChangeRequest.id, requestId));
  return row === undefined ? undefined : toRequest(row);
}
