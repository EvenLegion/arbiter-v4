import { ButtonStyle, ComponentType } from "discord-api-types/v10";
import { QUIET } from "../../actions/report.ts";
import { customId } from "../../discord/custom-id.ts";
import type { Message } from "../../discord/port.ts";
import { row } from "../rank/view.ts";
import type { Recipients } from "./policy.ts";

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

export function medalDm(roleName: string, eventName: string | null): Message {
  const lines = [`You were awarded the **${roleName}** medal.`];
  if (eventName !== null) lines.push(`Related event: ${eventName}`);
  return { content: lines.join("\n"), ...QUIET };
}

export const medalReason = (roleName: string, eventName: string | null) =>
  eventName === null
    ? `Awarded ${roleName} via /staff medals give`
    : `Awarded ${roleName} via /staff medals give for event ${eventName}`;

export function previewView(plan: {
  readonly role: { readonly id: string; readonly name: string };
  readonly event: { readonly id: number; readonly name: string };
  readonly recipients: Recipients;
}): Message {
  const { role, event, recipients } = plan;
  const count = recipients.give.length;
  const lines = [
    `**${role.name}** for **${event.name}**`,
    count === 0
      ? "Every member with a merit for this event who is in the server already has this medal. Nothing to give."
      : `${plural(count, "member")} with a merit for this event will get the role and a DM.`,
  ];
  if (recipients.has > 0) {
    lines.push(`Already have it: ${recipients.has}.`);
  }
  if (recipients.absent > 0) {
    lines.push(`Not in the server: ${recipients.absent}.`);
  }
  if (count === 0) {
    return { content: lines.join("\n"), components: [], ...QUIET };
  }
  return {
    content: lines.join("\n"),
    ...QUIET,
    components: [
      row({
        type: ComponentType.Button,
        style: ButtonStyle.Primary,
        label: "Confirm",
        custom_id: customId("medals:confirm", role.id, event.id),
      }),
    ],
  };
}

export const givenOne = (roleName: string, memberId: string) =>
  `Gave **${roleName}** to <@${memberId}>.`;

export const alreadyHas = (roleName: string, memberId: string) =>
  `<@${memberId}> already has **${roleName}**.`;

export const nothingToGive = (roleName: string, eventName: string) =>
  `Every member with a merit for **${eventName}** who is in the server already has **${roleName}**.`;

export const givenMany = (roleName: string, eventName: string, count: number) =>
  `Gave **${roleName}** to ${plural(count, "member")} for **${eventName}**.`;

export const MEDAL_ROLE_REMEDY =
  "Move my role above the medal role and give me Manage Roles, then run the command again; it only gives the medal to members who lack it.";

export const MEDAL_CONFIRM_REMEDY =
  "Members in a failed batch may lack the medal role and were not sent a DM; run the command again to give it to them.";
