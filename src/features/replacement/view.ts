import { NOTHING_MORE, type Refusal } from "../../actions/errors.ts";
import { ButtonStyle, ComponentType } from "discord-api-types/v10";
import { customId } from "../../discord/custom-id.ts";
import type { Message } from "../../discord/port.ts";
import { row } from "../rank/view.ts";
import type { RoleCopy } from "./policy.ts";
import type {
  Blocker,
  Replacement,
  ReplacementCounts,
  ReplacementOverlaps,
  ReplacementPair,
  ReplacementPreview,
} from "./store.ts";

const TEXT: Readonly<Record<Exclude<Blocker["kind"], "in_event">, Refusal>> = {
  same_user: [
    "The old and new accounts are the same account.",
    "Pick two different accounts.",
  ],
  old_missing: [
    "The old account has no record in Arbiter, so there is no history to move.",
    NOTHING_MORE,
  ],
  new_missing: [
    "The new account has no record in Arbiter yet.",
    "Run `/staff member migrate` again once the new account has joined this server.",
  ],
  old_merged_elsewhere: [
    "The old account was already replaced by a different account.",
    NOTHING_MORE,
  ],
  new_merged: [
    "The new account was itself replaced by another account.",
    "Choose the account the member uses now.",
  ],
};

export function blockerRefusal(blocker: Blocker): Refusal {
  if (blocker.kind === "in_event") {
    return [
      `The ${blocker.account} account has attendance in an event that is active or in review.`,
      "Finalize or cancel that event first.",
    ];
  }
  return TEXT[blocker.kind];
}

export const blockerText = (blocker: Blocker): string =>
  blockerRefusal(blocker).join(" ");

export function blockersRefusal(blockers: readonly Blocker[]): Refusal {
  const refusals = blockers.map(blockerRefusal);
  const steps = [
    ...new Set(
      refusals.map(([, next]) => next).filter((next) => next !== NOTHING_MORE),
    ),
  ];
  return [
    `${refusals.map(([reason]) => reason).join(" ")} Nothing was moved.`,
    steps.length === 0 ? NOTHING_MORE : steps.join(" "),
  ];
}

const CONTENT_MAX = 2000;

const clip = (text: string) =>
  text.length <= CONTENT_MAX ? text : `${text.slice(0, CONTENT_MAX - 3)}...`;

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

export function countsText(counts: ReplacementCounts): string {
  return [
    plural(counts.awards, "award"),
    plural(counts.nameChanges, "name change request"),
    plural(counts.events, "hosted or finalized event"),
    plural(counts.eventChannels, "event channel"),
    plural(counts.memberships, "division membership"),
    plural(counts.attendance, "attendance record"),
    plural(counts.decisions, "review decision"),
  ].join(", ");
}

const AWARD_EVENTS_SHOWN = 10;

const BOTH_PENDING =
  "Both accounts have a pending name change request; both stay pending after the move, so deny the one that no longer applies.";

function overlapLines(overlaps: ReplacementOverlaps): string[] {
  const { memberships, attendance, decisions, awardEvents } = overlaps;
  const lines =
    memberships + attendance + decisions === 0
      ? []
      : [
          `On both accounts, and united: ${plural(memberships, "division membership")}, ${plural(attendance, "attendance record")}, ${plural(decisions, "review decision")}.`,
        ];
  if (awardEvents.length === 0) return lines;
  const shown = awardEvents
    .slice(0, AWARD_EVENTS_SHOWN)
    .map((e) => `${e.name} (#${e.id})`);
  const more = awardEvents.length - shown.length;
  const rest = more > 0 ? ` and ${more} more` : "";
  return [
    ...lines,
    `Both accounts have awards for: ${shown.join(", ")}${rest}. Both are kept.`,
  ];
}

const roleNames = (roles: readonly { readonly name: string }[]) =>
  roles.map((role) => `**${role.name}**`).join(", ");

export type RolePlan =
  RoleCopy | { readonly oldAbsent: RoleCopy } | "new_absent";

const BY_HAND =
  "Staff and event roles are not copied from an absent account; grant them by hand.";

function roleLines(plan: RolePlan): string[] {
  if (plan === "new_absent") {
    return ["The new account is not in the server: no roles are copied."];
  }
  const oldAbsent = "oldAbsent" in plan;
  const roles = oldAbsent ? plan.oldAbsent : plan;
  const above =
    roles.aboveBot.length === 0
      ? []
      : [
          `Above Arbiter's role, so they cannot be copied: ${roleNames(roles.aboveBot)}.`,
        ];
  if (oldAbsent && roles.copy.length === 0) {
    return [
      ...above,
      `The old account is not in the server: no roles are copied. ${BY_HAND}`,
    ];
  }
  if (roles.copy.length === 0) return [...above, "Roles to copy: none."];
  return [
    ...above,
    oldAbsent
      ? `The old account is not in the server. Roles of its divisions to copy: ${roleNames(roles.copy)}. ${BY_HAND}`
      : `Roles to copy: ${roleNames(roles.copy)}.`,
  ];
}

export function previewView(options: {
  readonly pair: ReplacementPair;
  readonly preview: ReplacementPreview;
  readonly blockers: readonly Blocker[];
  readonly totals: { readonly old: number; readonly new: number };
  readonly roles: RolePlan;
}): Message {
  const { pair, preview, blockers, totals } = options;
  const [old, next] = [pair.oldDiscordUserId, pair.newDiscordUserId];
  const lines = [`**Replace <@${old}> with <@${next}>**`];
  if (blockers.length > 0) {
    lines.push(...blockers.map(blockerText), "Nothing will be moved.");
    return { content: clip(lines.join("\n")), components: [] };
  }
  if (!preview.alreadyReplaced && preview.overlaps.pendingNames) {
    lines.push(BOTH_PENDING);
  }
  lines.push(...roleLines(options.roles));
  if (preview.alreadyReplaced) {
    lines.push(
      `<@${old}> was already replaced by <@${next}>. Confirm moves ${plural(preview.counts.awards, "award")} written to the old account since, and runs the Discord steps again.`,
    );
  } else {
    lines.push(`History to move: ${countsText(preview.counts)}.`);
    lines.push(...overlapLines(preview.overlaps));
    const nickname = preview.copiedNickname;
    lines.push(
      nickname === null
        ? "Base nickname: not copied."
        : `Base nickname copied: **${nickname}**.`,
    );
  }
  lines.push(
    `Merits: old account ${totals.old}, new account ${totals.new}; the new account will have ${totals.old + totals.new}.`,
  );
  return {
    content: clip(lines.join("\n")),
    components: [
      row({
        type: ComponentType.Button,
        style: ButtonStyle.Danger,
        label: "Confirm",
        custom_id: customId("replacement:confirm", old, next),
      }),
    ],
  };
}

export function replacedText(
  pair: ReplacementPair,
  result: Replacement,
  copied: readonly { readonly name: string }[],
): string {
  const [old, next] = [pair.oldDiscordUserId, pair.newDiscordUserId];
  const roles =
    copied.length === 0
      ? ""
      : ` Roles from the old account: ${roleNames(copied)}.`;
  if (result.kind === "already_replaced") {
    return clip(
      `<@${old}> was already replaced by <@${next}>; moved ${plural(result.counts.awards, "award")} written since.${roles}`,
    );
  }
  const nickname =
    result.copiedNickname === null
      ? ""
      : ` Base nickname copied: **${result.copiedNickname}**.`;
  return clip(
    `Moved <@${old}>'s history to <@${next}>: ${countsText(result.counts)}.${nickname}${roles}`,
  );
}

export const newReplacedSince = (newId: string): Refusal => [
  `History moved to <@${newId}>, but that account was itself replaced since, so I copied nothing more to it.`,
  "Copy any roles it is missing by hand to the account the member uses now.",
];
