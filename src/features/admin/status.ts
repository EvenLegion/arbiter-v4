import { inArray, param, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { action } from "../../db/schema/index.ts";
import type { IncidentStatus } from "../../incidents/reporter.ts";
import type { ActiveEvent } from "../events/tracker.ts";

export type Gateway =
  | { readonly kind: "none" }
  | { readonly kind: "connected" }
  | { readonly kind: "reconnecting"; readonly since: Date };

export interface Snapshot {
  readonly version: string;
  readonly workerId: string;
  readonly startedAt: Date;
  readonly gateway: Gateway;
  readonly pausedUntil: Date | null;
  readonly events: readonly ActiveEvent[];
  readonly incidents: IncidentStatus;
  readonly setup: readonly string[] | undefined;
}

export interface Counts {
  readonly running: number;
  readonly queued: number;
  readonly waiting: number;
  readonly bulk: readonly string[];
}

export async function actionCounts(
  db: Db,
  now: Date,
  bulkKinds: readonly string[],
): Promise<Counts> {
  const bulk =
    bulkKinds.length === 0
      ? sql`false`
      : sql`${action.kind} in (${sql.join(
          bulkKinds.map((kind) => sql`${kind}`),
          sql`, `,
        )})`;
  const due = sql`${action.runAt} <= ${param(now, action.runAt)}`;
  const [row] = await db
    .select({
      running:
        sql<number>`count(*) filter (where ${action.status} = 'RUNNING')`.mapWith(
          Number,
        ),
      queued:
        sql<number>`count(*) filter (where ${action.status} = 'QUEUED' and ${due})`.mapWith(
          Number,
        ),
      waiting:
        sql<number>`count(*) filter (where ${action.status} = 'QUEUED' and not ${due})`.mapWith(
          Number,
        ),
      bulk: sql<
        string[] | null
      >`array_agg(${action.id} order by ${action.id}) filter (where ${action.status} = 'RUNNING' and ${bulk})`,
    })
    .from(action)
    .where(inArray(action.status, ["QUEUED", "RUNNING"]));
  return {
    running: row?.running ?? 0,
    queued: row?.queued ?? 0,
    waiting: row?.waiting ?? 0,
    bulk: row?.bulk ?? [],
  };
}

const ago = (at: Date) => `<t:${Math.floor(at.getTime() / 1000)}:R>`;

function gatewayLine(gateway: Gateway): string {
  if (gateway.kind === "none") return "not connected (FakeDiscord)";
  if (gateway.kind === "connected") return "connected";
  return `reconnecting since ${ago(gateway.since)}`;
}

function errorChannelLine(incidents: IncidentStatus): string {
  if (!incidents.configured) return "not set";
  const reported = incidents.lastHour.reduce((sum, t) => sum + t.count, 0);
  const reach =
    incidents.suspendedSince !== null
      ? `unreachable since ${ago(incidents.suspendedSince)}`
      : incidents.refusedAt !== null
        ? `refused my last post ${ago(incidents.refusedAt)}`
        : "reachable";
  return `set, ${reach}; ${reported} ${reported === 1 ? "problem" : "problems"} reported in the last hour`;
}

const EVENTS_SHOWN = 8;

const FINDINGS_SHOWN = 4;

const FINDING_LENGTH = 150;

function listed(lines: readonly string[], shown: number, rest: string): string {
  const more = lines.length - shown;
  return [
    ...lines.slice(0, shown),
    ...(more > 0 ? [`and ${more} more ${rest}`] : []),
  ]
    .map((line) => `\n- ${line}`)
    .join("");
}

function setupLine(setup: readonly string[] | undefined): string {
  if (setup === undefined) return "not run";
  if (setup.length === 0) return "no problems";
  return listed(
    setup.map((finding) =>
      finding.length <= FINDING_LENGTH
        ? finding
        : `${finding.slice(0, FINDING_LENGTH - 1)}…`,
    ),
    FINDINGS_SHOWN,
    "(the log and the error channel have all of them)",
  );
}

export function statusText(snapshot: Snapshot, counts: Counts): string {
  const events =
    snapshot.events.length === 0
      ? "none"
      : listed(
          snapshot.events.map(
            (e) =>
              `**${e.name.slice(0, 60)}** (event ${e.id}), last tick ${ago(e.lastTickAt)}`,
          ),
          EVENTS_SHOWN,
          "active events",
        );
  const bulk =
    counts.bulk.length === 0
      ? "none"
      : counts.bulk.map((id) => `A-${id}`).join(", ");
  return [
    `**Arbiter ${snapshot.version}** (instance \`${snapshot.workerId}\`), started ${ago(snapshot.startedAt)}`,
    `**Discord:** ${gatewayLine(snapshot.gateway)}`,
    `**Actions:** ${counts.running} running, ${counts.queued} queued, ${counts.waiting} waiting to retry; bulk run: ${bulk}`,
    `**Background Discord work:** ${snapshot.pausedUntil === null ? "running" : `paused until ${ago(snapshot.pausedUntil)}`}`,
    `**Active events:** ${events}`,
    `**Error channel:** ${errorChannelLine(snapshot.incidents)}`,
    `**Startup check:** ${setupLine(snapshot.setup)}`,
  ].join("\n");
}
