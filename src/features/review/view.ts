import type { Message } from "../../discord/port.ts";
import { stateLabel } from "../events/view.ts";
import { durationSeconds } from "./policy.ts";
import type { ReviewView } from "./store.ts";

const REVIEW_COLOR = 0xf59e0b;

export const reviewFooter = (eventId: number) =>
  `Event session ID: ${eventId} | Review`;

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, seconds);
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

export function reviewView(review: ReviewView): Message {
  const duration = durationSeconds(review.startedAt, review.endedAt);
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
          { name: "Duration", value: formatDuration(duration), inline: true },
          {
            name: "Number of Attendees",
            value: String(review.attendees),
            inline: true,
          },
          { name: "State", value: stateLabel(review.state), inline: true },
        ],
        footer: { text: reviewFooter(review.id) },
      },
    ],
    components: [],
  };
}
