import type { APIEmbedField } from "discord-api-types/v10";
import { actionButtons } from "./action-buttons.ts";
import {
  problemsCsv,
  PROBLEMS_FILE,
  type ItemProblem,
} from "../actions/report.ts";
import { clip } from "../discord/message-parts.ts";
import type { Message } from "../discord/port.ts";

export type Severity = "error" | "warning" | "info";

export interface Incident {
  readonly key: string;
  readonly severity: Severity;
  readonly title: string;
  readonly body?: string;
  readonly triggeredBy?: string;
  readonly ref?: string;
  readonly step?: string;
  readonly cause?: string;
  readonly attempts?: string;
  readonly todo?: string;
  readonly repeats?: string;
  readonly nonce?: string;
  readonly problems?: readonly ItemProblem[];
  readonly components?: Message["components"];
}

export const SEVERITY_COLOURS: Record<Severity, number> = {
  error: 0xd83c3e,
  warning: 0xf0a020,
  info: 0x99aab5,
};

const TITLE_LIMIT = 256;
const DESCRIPTION_LIMIT = 2000;
const FIELD_LIMIT = 512;

const CAUSE_LIMIT = 200;

const ADDRESSES = [
  /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi,
  /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b/g,
  /\b[a-z][\w-]*(?:\.[\w-]+)+:\d{2,5}\b/gi,
];

export const masked = (text: string) =>
  ADDRESSES.reduce((out, pattern) => out.replace(pattern, "[address]"), text);

const firstLine = (text: string) => text.split(/\r?\n/, 1)[0]?.trim() ?? "";

const reference = (ref: string) =>
  /^A-\d+$/.test(ref)
    ? `${ref} · \`/staff actions show action:${ref.slice(2)}\``
    : ref;

const ACTION_REF = /^A-(\d+)$/;

function componentsOf(incident: Incident): Pick<Message, "components"> {
  if (incident.components !== undefined) {
    return { components: incident.components };
  }
  const id = ACTION_REF.exec(incident.ref ?? "")?.[1];
  return id === undefined ? {} : { components: [actionButtons(Number(id))] };
}

export const pingsStaff = (incident: Incident): boolean =>
  incident.severity !== "info" && incident.repeats === undefined;

function mentions(
  incident: Incident,
  pingRoleId: string | undefined,
): Pick<Message, "content" | "allowed_mentions"> {
  if (pingRoleId === undefined || !pingsStaff(incident)) {
    return { allowed_mentions: { parse: [] } };
  }
  return {
    content: `<@&${pingRoleId}>`,
    allowed_mentions: { parse: [], roles: [pingRoleId] },
  };
}

export function renderIncident(
  incident: Incident,
  pingRoleId?: string,
): Message {
  const parts: [string, string | undefined][] = [
    ["Triggered by", incident.triggeredBy],
    [
      "Reference",
      incident.ref === undefined ? undefined : reference(incident.ref),
    ],
    ["Step", incident.step],
    [
      "Cause",
      incident.cause === undefined
        ? undefined
        : clip(firstLine(incident.cause), CAUSE_LIMIT),
    ],
    ["Attempts", incident.attempts],
    ["What to do", incident.todo],
    ["Repeats", incident.repeats],
  ];
  const fields: APIEmbedField[] = parts.flatMap(([name, value]) =>
    value === undefined || value === ""
      ? []
      : [{ name, value: clip(masked(value), FIELD_LIMIT) }],
  );
  const embed = {
    title: clip(masked(incident.title), TITLE_LIMIT),
    color: SEVERITY_COLOURS[incident.severity],
    ...(incident.body === undefined || incident.body === ""
      ? {}
      : { description: clip(masked(incident.body), DESCRIPTION_LIMIT) }),
    ...(fields.length === 0 ? {} : { fields }),
  };
  return {
    ...mentions(incident, pingRoleId),
    embeds: [embed],
    ...componentsOf(incident),
    ...(incident.problems === undefined || incident.problems.length === 0
      ? {}
      : {
          files: [
            {
              name: PROBLEMS_FILE,
              content: problemsCsv(
                incident.problems.map((problem) => ({
                  ...problem,
                  label: masked(problem.label),
                  note: masked(problem.note),
                })),
              ),
            },
          ],
        }),
  };
}
