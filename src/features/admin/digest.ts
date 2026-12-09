import {
  and,
  asc,
  count,
  eq,
  gte,
  inArray,
  lt,
  or,
  param,
  sql,
  type SQL,
} from "drizzle-orm";
import { ComponentType } from "discord-api-types/v10";
import {
  ACTION_BUTTONS,
  actionButton,
} from "../../incidents/action-buttons.ts";
import type { Db } from "../../db/client.ts";
import {
  action,
  event,
  nameChangeRequest,
  user,
} from "../../db/schema/index.ts";
import type { Incident } from "../../incidents/render.ts";
import { pendingActionId } from "../events/policy.ts";

const HOUR_MS = 60 * 60_000;

export const DIGEST = {
  draftAfterMs: 24 * HOUR_MS,
  activeGraceMs: 6 * HOUR_MS,
  plannedWhenUnsetMinutes: 12 * 60,
  reviewAfterMs: 3 * 24 * HOUR_MS,
  nameRequestAfterMs: 3 * 24 * HOUR_MS,
  stuckActionAfterMs: HOUR_MS,
  failedWindowMs: 24 * HOUR_MS,
  youngestMs: 30 * 60_000,
  listed: 3,
  nameLength: 32,
} as const;

export interface Section {
  readonly heading: string;
  readonly lines: readonly string[];
  readonly more: boolean;
  readonly actions: readonly number[];
}

const ago = (now: Date, ms: number): Date => new Date(now.getTime() - ms);

const short = (text: string): string =>
  text.length <= DIGEST.nameLength
    ? text
    : `${text.slice(0, DIGEST.nameLength - 1)}…`;

function thread(threadId: string): string {
  const setup = pendingActionId(threadId);
  return setup === null ? `<#${threadId}>` : `(thread not made, A-${setup})`;
}

const when = (at: Date | null): string =>
  at === null ? "" : ` since <t:${Math.floor(at.getTime() / 1000)}:R>`;

function section(
  heading: string,
  lines: readonly string[],
  actions: readonly number[] = [],
): Section {
  return {
    heading,
    lines: lines.slice(0, DIGEST.listed),
    more: lines.length > DIGEST.listed,
    actions: actions.slice(0, DIGEST.listed),
  };
}

async function staleEvents(
  db: Db,
  state: "DRAFT" | "ACTIVE" | "ENDED_PENDING_REVIEW",
  stale: SQL | undefined,
): Promise<string[]> {
  const rows = await db
    .select({
      name: event.name,
      threadId: event.threadId,
      since:
        sql<Date>`coalesce(${event.endedAt}, ${event.startedAt}, ${event.createdAt})`.mapWith(
          event.createdAt,
        ),
    })
    .from(event)
    .where(and(eq(event.state, state), stale))
    .orderBy(asc(event.id))
    .limit(DIGEST.listed + 1);
  return rows.map(
    (row) => `${short(row.name)} ${thread(row.threadId)}${when(row.since)}`,
  );
}

export async function digestSections(db: Db, now: Date): Promise<Section[]> {
  const planned = sql`make_interval(mins => coalesce(${event.expectedEventDuration}, ${DIGEST.plannedWhenUnsetMinutes}))`;
  const grace = sql`make_interval(secs => ${DIGEST.activeGraceMs / 1000})`;
  const [drafts, active, reviews, names, stuck, [failed]] = await Promise.all([
    staleEvents(
      db,
      "DRAFT",
      lt(event.createdAt, ago(now, DIGEST.draftAfterMs)),
    ),
    staleEvents(
      db,
      "ACTIVE",
      sql`${event.startedAt} + ${planned} + ${grace} < ${param(now, event.startedAt)}`,
    ),
    staleEvents(
      db,
      "ENDED_PENDING_REVIEW",
      lt(event.endedAt, ago(now, DIGEST.reviewAfterMs)),
    ),
    db
      .select({
        id: nameChangeRequest.id,
        requester: user.discordUserId,
        requestedName: nameChangeRequest.requestedName,
        threadId: nameChangeRequest.reviewThreadId,
        createdAt: nameChangeRequest.createdAt,
      })
      .from(nameChangeRequest)
      .innerJoin(user, eq(user.id, nameChangeRequest.requesterUserId))
      .where(
        and(
          eq(nameChangeRequest.status, "PENDING"),
          lt(nameChangeRequest.createdAt, ago(now, DIGEST.nameRequestAfterMs)),
        ),
      )
      .orderBy(asc(nameChangeRequest.id))
      .limit(DIGEST.listed + 1),
    db
      .select({
        id: action.id,
        kind: action.kind,
        status: action.status,
        since: action.startedAt,
        runAt: action.runAt,
      })
      .from(action)
      .where(
        or(
          and(
            eq(action.status, "QUEUED"),
            lt(action.runAt, ago(now, DIGEST.stuckActionAfterMs)),
          ),
          and(
            eq(action.status, "RUNNING"),
            lt(action.startedAt, ago(now, DIGEST.stuckActionAfterMs)),
          ),
        ),
      )
      .orderBy(asc(action.id))
      .limit(DIGEST.listed + 1),
    db
      .select({ count: count() })
      .from(action)
      .where(
        and(
          inArray(action.status, ["FAILED", "PARTIAL"]),
          gte(action.finishedAt, ago(now, DIGEST.failedWindowMs)),
          lt(action.createdAt, ago(now, DIGEST.youngestMs)),
        ),
      ),
  ]);
  const failures = failed?.count ?? 0;
  return [
    section("Drafts never started", drafts),
    section("Events still active past their planned length", active),
    section("Reviews waiting to be submitted", reviews),
    section(
      "Name requests waiting",
      names.map(
        (row) =>
          `<@${row.requester}> as "${short(row.requestedName)}" ${row.threadId === null ? `(request ${row.id})` : `<#${row.threadId}>`}${when(row.createdAt)}`,
      ),
    ),
    section(
      "Actions queued or running",
      stuck.map(
        (row) =>
          `A-${row.id} ${row.kind}, ${row.status.toLowerCase()}${when(row.status === "RUNNING" ? row.since : row.runAt)}`,
      ),
      stuck.map((row) => row.id),
    ),
    section(
      "Actions that failed or were partly done in the last day",
      failures === 0
        ? []
        : [
            `${failures}: see \`/staff actions list status:FAILED\` and \`status:PARTIAL\``,
          ],
    ),
  ].filter((s) => s.lines.length > 0);
}

export function digestIncident(
  day: string,
  sections: readonly Section[],
): Incident | undefined {
  if (sections.length === 0) return undefined;
  const body = sections
    .map(
      (s) =>
        `**${s.heading}**\n${s.lines.map((line) => `- ${line}`).join("\n")}${s.more ? "\n- and more" : ""}`,
    )
    .join("\n\n");
  const stuck = sections.flatMap((s) => s.actions);
  return {
    key: `digest:${day}`,
    severity: "info",
    title: `Daily summary for ${day}: things waiting on someone`,
    body,
    ...(stuck.length === 0
      ? {}
      : {
          components: [
            {
              type: ComponentType.ActionRow,
              components: stuck.map((id) =>
                actionButton(ACTION_BUTTONS.cancel, [id], `Cancel A-${id}`, {
                  danger: true,
                }),
              ),
            },
          ],
        }),
  };
}
