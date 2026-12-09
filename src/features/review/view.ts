import {
  ButtonStyle,
  ComponentType,
  type APIButtonComponent,
  type APIEmbedField,
} from "discord-api-types/v10";
import { customId } from "../../discord/custom-id.ts";
import { UserError } from "../../actions/errors.ts";
import { QUIET } from "../../actions/report.ts";
import type { Message } from "../../discord/port.ts";
import {
  stripLegacyRankSymbol,
  stripPrefixSegments,
} from "../nicknames/policy.ts";
import type { EventState } from "../events/policy.ts";
import { eventNotFound, nextFor, stateLabel } from "../events/view.ts";
import { row } from "../rank/view.ts";
import {
  defaultDecision,
  durationSeconds,
  meritDenominator,
  REVIEW_PAGE_SIZE,
  type Decision,
  type Durations,
} from "./policy.ts";
import type { ReviewRow, ReviewView } from "./store.ts";

export type SubmitMode = "with" | "without";

const REVIEW_COLOR = 0xf59e0b;
const LABEL_MAX = 24;
const BUTTONS_PER_ROW = 5;

const NO_ATTENDEES = "No tracked attendees were found for this event.";

export const NOT_IMPORTED =
  "No attendance was imported from v3 for this event. Check before submitting.";

export const notImported = (
  review: Pick<ReviewView, "trackingLastTickAt" | "attendees">,
) => review.trackingLastTickAt === null && review.attendees === 0;

export const reviewFooter = (eventId: number) =>
  `Event session ID: ${eventId} | Review`;

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, seconds);
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

const minutes = (seconds: number) => Math.floor(Math.max(0, seconds) / 60);

function attendancePercent(attended: number, durations: Durations): number {
  const denominator = meritDenominator(durations);
  if (denominator <= 0) return 0;
  return Math.round(Math.min(1, Math.max(0, attended) / denominator) * 100);
}

const decisionLabel = (decision: Decision) =>
  decision === "MERIT" ? "Merit" : "No Merit";

const decisionOf = (attendee: ReviewRow, durations: Durations): Decision =>
  attendee.decision ?? defaultDecision(attendee.attendedSeconds, durations);

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

function truncate(text: string, max: number): string {
  let kept = "";
  for (const { segment } of graphemes.segment(text)) {
    if (kept.length + segment.length > max) break;
    kept += segment;
  }
  return kept;
}

function buttonLabel(attendee: ReviewRow): string {
  const raw = (attendee.discordNickname || attendee.discordUsername).trim();
  const cleaned = stripLegacyRankSymbol(stripPrefixSegments(raw)).trim();
  const label = truncate(cleaned.length > 0 ? cleaned : raw, LABEL_MAX);
  return label.length > 0 ? label : "Unknown";
}

const isOpen = (review: ReviewView) =>
  review.state === "ENDED_PENDING_REVIEW" && review.reviewReadyAt !== null;

const pageCount = (attendees: number) =>
  Math.max(1, Math.ceil(attendees / REVIEW_PAGE_SIZE));

function attendeeLines(review: ReviewView, durations: Durations): string {
  if (review.rows.length === 0) return NO_ATTENDEES;
  const first = (review.page - 1) * REVIEW_PAGE_SIZE + 1;
  return review.rows
    .map((attendee, index) => {
      const seconds = attendee.attendedSeconds;
      const percent = attendancePercent(seconds, durations);
      const decision = decisionLabel(decisionOf(attendee, durations));
      return `${first + index}. <@${attendee.discordUserId}> - ${minutes(seconds)} min (${percent}%) - **${decision}**`;
    })
    .join("\n");
}

function trackedField(
  review: ReviewView,
  actual: number,
  intervalSeconds: number,
): APIEmbedField[] {
  const { trackedSeconds } = review;
  const missed = actual - trackedSeconds;
  if (trackedSeconds === 0 || missed < 2 * intervalSeconds) return [];
  const value = `${minutes(trackedSeconds)} of ${minutes(actual)} min`;
  return [{ name: "Tracked", value, inline: true }];
}

const pageButton = (
  eventId: number,
  label: string,
  target: number,
  pages: number,
): APIButtonComponent => ({
  type: ComponentType.Button,
  style: ButtonStyle.Secondary,
  label,
  custom_id: customId("review:page", eventId, target),
  disabled: target < 1 || target > pages,
});

const submitButton = (
  eventId: number,
  mode: SubmitMode,
): APIButtonComponent => ({
  type: ComponentType.Button,
  style: mode === "with" ? ButtonStyle.Success : ButtonStyle.Danger,
  label: mode === "with" ? "Submit With Merits" : "Submit Without Merits",
  custom_id: customId("review:submit", eventId, mode),
});

function navigation(review: ReviewView, pages: number): APIButtonComponent[] {
  const { id, page } = review;
  return [
    pageButton(id, "Prev", page - 1, pages),
    {
      type: ComponentType.Button,
      style: ButtonStyle.Secondary,
      label: `Page ${page}/${pages}`,
      custom_id: customId("review:at", id),
      disabled: true,
    },
    pageButton(id, "Next", page + 1, pages),
    ...(isOpen(review)
      ? [submitButton(id, "without"), submitButton(id, "with")]
      : []),
  ];
}

function decisionButton(
  review: ReviewView,
  attendee: ReviewRow,
  durations: Durations,
): APIButtonComponent {
  const merit = decisionOf(attendee, durations) === "MERIT";
  const target: Decision = merit ? "NO_MERIT" : "MERIT";
  return {
    type: ComponentType.Button,
    style: merit ? ButtonStyle.Success : ButtonStyle.Danger,
    label: buttonLabel(attendee),
    custom_id: customId(
      "review:decide",
      review.id,
      attendee.userId,
      target,
      review.page,
    ),
  };
}

function decisionRows(review: ReviewView, durations: Durations) {
  const buttons = review.rows.map((a) => decisionButton(review, a, durations));
  const rows = [];
  for (let at = 0; at < buttons.length; at += BUTTONS_PER_ROW) {
    rows.push(row(...buttons.slice(at, at + BUTTONS_PER_ROW)));
  }
  return rows;
}

export function reviewView(
  review: ReviewView,
  intervalSeconds: number,
): Message {
  const actualSeconds = durationSeconds(review.startedAt, review.endedAt);
  const durations = { actualSeconds, expectedMinutes: review.expectedMinutes };
  const pages = pageCount(review.attendees);
  return {
    embeds: [
      {
        title: "Event Merit Review",
        color: REVIEW_COLOR,
        ...(review.expectedMinutes === null
          ? {}
          : {
              description: `Expected duration: ${formatDuration(review.expectedMinutes * 60)}.`,
            }),
        fields: [
          ...(isOpen(review) && notImported(review)
            ? [{ name: "Warning", value: NOT_IMPORTED, inline: false }]
            : []),
          {
            name: "Duration",
            value: formatDuration(actualSeconds),
            inline: true,
          },
          ...trackedField(review, actualSeconds, intervalSeconds),
          {
            name: "Number of Attendees",
            value: String(review.attendees),
            inline: true,
          },
          { name: "Page", value: `${review.page}/${pages}`, inline: true },
          { name: "State", value: stateLabel(review.state), inline: true },
          {
            name: "Attendees",
            value: attendeeLines(review, durations),
            inline: false,
          },
        ],
        footer: { text: reviewFooter(review.id) },
      },
    ],
    components: [
      row(...navigation(review, pages)),
      ...(isOpen(review) ? decisionRows(review, durations) : []),
    ],
  };
}

type Found =
  { readonly state: EventState; readonly readyAt: Date | null } | undefined;

export function decisionRefused(found: Found): UserError {
  if (found === undefined) return eventNotFound();
  if (found.state.startsWith("FINALIZED_")) {
    return new UserError(
      `This review was already submitted (${stateLabel(found.state)}), so its decisions can no longer change.`,
      "Nothing more to do.",
    );
  }
  if (found.state !== "ENDED_PENDING_REVIEW") {
    return new UserError(
      `This event is ${stateLabel(found.state)}, so it has no review to change.`,
      nextFor(found.state),
    );
  }
  if (found.readyAt === null) {
    return new UserError(
      "This event's review is still being prepared.",
      "Try again in a minute.",
    );
  }
  return new UserError(
    "The review changed while you pressed, so nothing was changed.",
    "Press the button again on the updated message.",
  );
}

export function finalizeRefused(found: Found): UserError {
  if (found === undefined) return eventNotFound();
  if (found.state.startsWith("FINALIZED_")) {
    return new UserError(
      `This review was already submitted (${stateLabel(found.state)}).`,
      "Nothing more to do.",
    );
  }
  if (found.state === "ENDED_PENDING_REVIEW" && found.readyAt !== null) {
    return new UserError(
      "The review changed while you pressed, so it was not submitted.",
      "Press the button again on the updated message.",
    );
  }
  return decisionRefused(found);
}

export const NO_HOST_MERIT =
  "The Centurion Host Merit type is missing, so the review was not finalized and no merits were saved.";

export const noFinalizer = () =>
  new UserError(
    "I could not find you in this server, so I cannot record who submitted the review. Nothing was changed.",
    "Ask another operator to submit it.",
  );

export const FINALIZED_REVIEW_REMEDY =
  "The review is saved. Its message may still look open, but its decision and submit buttons now refuse, and Prev or Next refreshes it when the review has more than one page. Nothing more to do.";

export const REVIEW_REMEDY = (eventId: number) =>
  `Run \`/staff event resync event:${eventId}\` to update the review message.`;

export const submittedLine = (
  eventName: string,
  actorId: string,
  mode: SubmitMode,
): Message => ({
  content: `Event review for **${eventName}** was submitted by <@${actorId}> with **${mode === "with" ? "merits awarded" : "no merits awarded"}**.`,
  ...QUIET,
});

export const hostMeritLine = (hostId: string): Message => ({
  content: `<@${hostId}> was awarded the **Centurion Host Merit**.`,
  ...QUIET,
});

export const BADGES_NOT_SENT =
  "Badge roles were not set and promotion DMs were not sent. `/staff rank sync apply:True` sets the badge roles.";

export function finalizedHeadline(
  eventName: string,
  mode: SubmitMode,
  awards: number,
): string {
  if (mode === "without") {
    return `Review of **${eventName}** submitted with no merits awarded.`;
  }
  const unit = awards === 1 ? "member" : "members";
  return `Review of **${eventName}** submitted: merits awarded to ${awards} ${unit}.`;
}
