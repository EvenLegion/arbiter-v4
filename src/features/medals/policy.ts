import { NOTHING_MORE, type Refusal } from "../../actions/errors.ts";
import type { eventSessionState } from "../../db/schema/index.ts";
import type { Member, Role } from "../../discord/port.ts";

export type EventState = (typeof eventSessionState.enumValues)[number];

export const MEDAL_PREFIX = "Medal:";

export const MEDAL_EVENT_DAYS = 7;

export const MEDAL_EVENT_STATES = [
  "ACTIVE",
  "ENDED_PENDING_REVIEW",
  "FINALIZED_WITH_MERITS",
  "FINALIZED_NO_MERITS",
] as const satisfies readonly EventState[];

export const STANDALONE_DIVISIONS = ["INT", "LGN", "RES"] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

export const medalEventSince = (now: Date): Date =>
  new Date(now.getTime() - MEDAL_EVENT_DAYS * DAY_MS);

export const MEDAL_REFUSALS = {
  role: ["Invalid `medal` value.", "Select a medal role from autocomplete."],
  target: [
    "Choose who gets the medal.",
    "Select an `event` for an event medal, or a `member`.",
  ],
  event: [
    "Selected event is not available.",
    `Choose an event created in the last ${MEDAL_EVENT_DAYS} days.`,
  ],
  noMerits: [
    "You can't award all attendees with a medal because the event was submitted without merits.",
    "Give it to each attendee with `member` and `event` instead.",
  ],
  notFinalized: [
    "The event has not been submitted with merits yet.",
    "End it and press Submit With Merits, then run this again.",
  ],
} as const satisfies Record<string, Refusal>;

export const cannotManage = (name: string): Refusal => [
  `I cannot manage **${name}**.`,
  "Move my role above it and check I have Manage Roles, then run the command again.",
];

export const managedRole = (name: string): Refusal => [
  `I cannot give **${name}**: an integration manages that role.`,
  "Pick another medal role.",
];

export const didNotAttend = (memberId: string, eventName: string): Refusal => [
  `<@${memberId}> did not attend **${eventName}**.`,
  "Select an attendee.",
];

export const notStandalone = (memberId: string): Refusal => [
  `<@${memberId}> is not eligible for a medal without an event.`,
  "Select a member in INT, LGN or RES, or add the `event` they attended.",
];

export const notInServer = (memberId: string, name: string): Refusal => [
  `Could not give **${name}** to <@${memberId}> because they are not in the server.`,
  NOTHING_MORE,
];

export type MedalRole =
  | { readonly ok: true; readonly id: string; readonly name: string }
  | { readonly ok: false; readonly refusal: Refusal };

export function medalRole(roles: readonly Role[], roleId: string): MedalRole {
  const role = roles.find((r) => r.id === roleId);
  if (role === undefined || !role.name.startsWith(MEDAL_PREFIX)) {
    return { ok: false, refusal: MEDAL_REFUSALS.role };
  }
  if (role.managed) return { ok: false, refusal: managedRole(role.name) };
  if (!role.manageable) return { ok: false, refusal: cannotManage(role.name) };
  return { ok: true, id: role.id, name: role.name };
}

export function eventMedalRefusal(state: EventState): Refusal | null {
  if (state === "FINALIZED_WITH_MERITS") return null;
  if (state === "FINALIZED_NO_MERITS") return MEDAL_REFUSALS.noMerits;
  return MEDAL_REFUSALS.notFinalized;
}

export interface Recipients {
  readonly give: readonly string[];
  readonly has: number;
  readonly absent: number;
}

export function medalRecipients(
  meritUserIds: readonly string[],
  members: readonly Pick<Member, "userId" | "roleIds">[],
  roleId: string,
): Recipients {
  const byId = new Map(members.map((member) => [member.userId, member]));
  const give: string[] = [];
  let has = 0;
  let absent = 0;
  for (const userId of new Set(meritUserIds)) {
    const member = byId.get(userId);
    if (member === undefined) absent += 1;
    else if (member.roleIds.includes(roleId)) has += 1;
    else give.push(userId);
  }
  return { give: give.toSorted(), has, absent };
}

export interface SingleTarget {
  readonly memberId: string;
  readonly roleId: string;
  readonly roleName: string;
  readonly event: {
    readonly name: string;
    readonly state: EventState;
  } | null;
  readonly attended: boolean;
  readonly standalone: boolean;
  readonly member: Pick<Member, "roleIds"> | null;
}

export type SingleCheck =
  | { readonly kind: "refused"; readonly refusal: Refusal }
  | { readonly kind: "has" }
  | { readonly kind: "give" };

function eligibility(target: SingleTarget): Refusal | null {
  const { event, memberId } = target;
  if (event === null) {
    return target.standalone ? null : notStandalone(memberId);
  }
  if (target.attended) return null;
  if (event.state === "ACTIVE" && target.standalone) return null;
  return didNotAttend(memberId, event.name);
}

export function checkSingle(target: SingleTarget): SingleCheck {
  const refusal = eligibility(target);
  if (refusal !== null) return { kind: "refused", refusal };
  if (target.member === null) {
    return {
      kind: "refused",
      refusal: notInServer(target.memberId, target.roleName),
    };
  }
  if (target.member.roleIds.includes(target.roleId)) return { kind: "has" };
  return { kind: "give" };
}

export interface ConfirmBatch {
  readonly key: string;
  readonly userIds: readonly string[];
}

export function confirmedRecipients(
  batches: readonly ConfirmBatch[],
  confirmed: {
    readonly skipped: number;
    readonly problems: readonly { readonly key: string }[];
  },
): string[] {
  if (confirmed.skipped > 0) return [];
  const unconfirmed = new Set(confirmed.problems.map((problem) => problem.key));
  return batches.flatMap((batch) =>
    unconfirmed.has(batch.key) ? [] : batch.userIds,
  );
}
