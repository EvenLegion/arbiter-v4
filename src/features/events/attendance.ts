import { and, eq, inArray } from "drizzle-orm";
import type { Tx } from "../../actions/store.ts";
import type { Db } from "../../db/client.ts";
import { event, eventChannel } from "../../db/schema/index.ts";
import type { Discord, Member } from "../../discord/port.ts";
import type { Incidents } from "../../incidents/reporter.ts";
import type { Log } from "../../log.ts";
import { ensureUsers } from "../members/store.ts";
import { isDue, TRACKED_KINDS, voiceSnapshot } from "./policy.ts";
import { tickEvent, type TickResult } from "./tick.sql.ts";

export interface AttendanceSample {
  readonly eventId: number;
  readonly at: Date;
  readonly channels: number;
  readonly present: readonly Member[];
}

export interface SampledEvent {
  readonly id: number;
  readonly name: string;
  readonly channelIds: readonly string[];
}

export interface Attendance<Into extends Db | Tx = Db | Tx> {
  readonly sample: (
    tracked: SampledEvent,
    at: Date,
  ) => Promise<AttendanceSample | null>;
  readonly sampleIfDue: (
    db: Db | Tx,
    eventId: number,
    at: Date,
  ) => Promise<AttendanceSample | null>;
  readonly credit: (db: Into, sample: AttendanceSample) => Promise<TickResult>;
}

interface AttendanceDeps {
  readonly discord: Pick<Discord, "gatewayReady" | "voiceMembers">;
  readonly intervalSeconds: number;
  readonly remembersMembers?: true;
  readonly missing?: {
    readonly log: Log;
    readonly incidents: Pick<Incidents, "report">;
  };
}

export function createAttendance(
  deps: AttendanceDeps & { readonly remembersMembers: true },
): Attendance<Db>;
export function createAttendance(
  deps: AttendanceDeps & { readonly remembersMembers?: undefined },
): Attendance;
export function createAttendance(deps: AttendanceDeps): Attendance {
  const { discord, intervalSeconds: seconds } = deps;
  const reported = new Set<string>();
  const seen = new Set<string>();

  function reportMissing(tracked: SampledEvent, channelId: string): void {
    const key = `${tracked.id}:${channelId}`;
    if (deps.missing === undefined || reported.has(key)) return;
    reported.add(key);
    const { log, incidents } = deps.missing;
    log.warn({ eventId: tracked.id, channelId }, "Tracked channel missing");
    incidents.report({
      key: `tracked-channel:${tracked.id}:${channelId}`,
      severity: "warning",
      title: `A tracked channel no longer exists · ${tracked.name}`,
      body: `**${tracked.name}** tracks a channel that no longer exists (${channelId}). Attendance there is not counted.`,
      todo: "If the event is still running, add the channel people moved to with `/event add-channel` and ask them to join it; if it is over, end it.",
    });
  }

  async function sample(
    tracked: SampledEvent,
    at: Date,
  ): Promise<AttendanceSample | null> {
    if (!discord.gatewayReady()) return null;
    const { channelIds } = tracked;
    const lists: (Member[] | null)[] = [];
    for (const channelId of channelIds) {
      const members = await discord.voiceMembers(channelId);
      if (members !== null) reported.delete(`${tracked.id}:${channelId}`);
      else reportMissing(tracked, channelId);
      lists.push(members);
    }
    return {
      eventId: tracked.id,
      at,
      channels: channelIds.length,
      present: voiceSnapshot(lists),
    };
  }

  return {
    sample,
    async sampleIfDue(db, eventId, at) {
      const row = await db.query.event.findFirst({
        where: and(eq(event.id, eventId), eq(event.state, "ACTIVE")),
        columns: { name: true, trackingLastTickAt: true, startedAt: true },
        with: {
          channels: {
            columns: { channelId: true },
            where: inArray(eventChannel.kind, [...TRACKED_KINDS]),
          },
        },
      });
      const last = row?.trackingLastTickAt ?? row?.startedAt ?? null;
      if (row === undefined || last === null || !isDue(last, at, seconds)) {
        return null;
      }
      const channelIds = row.channels.map((c) => c.channelId);
      return sample({ id: eventId, name: row.name, channelIds }, at);
    },
    async credit(db, taken) {
      if (deps.remembersMembers !== true) {
        await ensureUsers(db, taken.present);
      } else {
        const unseen = taken.present.filter((m) => !seen.has(m.userId));
        if (unseen.length > 0) {
          await ensureUsers(db, unseen);
          for (const member of unseen) seen.add(member.userId);
        }
      }
      return tickEvent(db, {
        eventId: taken.eventId,
        now: taken.at,
        intervalSeconds: seconds,
        channels: taken.channels,
        discordUserIds: taken.present.map((m) => m.userId),
      });
    },
  };
}
