import {
  ButtonStyle,
  ComponentType,
  type APIActionRowComponent,
  type APIButtonComponent,
  type APIEmbedField,
} from "discord-api-types/v10";

export const COLOR = 0x2563eb;

export const MESSAGE_LIMIT = 2000;

export const PREVIEW_NOTE =
  "Preview only: nothing was changed. Run it again with `apply` set to True to apply it.";

export function row<Button extends APIButtonComponent>(
  ...buttons: Button[]
): APIActionRowComponent<Button> {
  return { type: ComponentType.ActionRow, components: buttons };
}

export const field = (name: string, value: number | string): APIEmbedField => ({
  name,
  value: String(value),
  inline: true,
});

export const pageButton = (
  label: string,
  customId: string,
  target: number,
  pages: number,
): APIButtonComponent => ({
  type: ComponentType.Button,
  style: ButtonStyle.Secondary,
  label,
  custom_id: customId,
  disabled: target < 1 || target > pages,
});

export const clip = (text: string, limit = MESSAGE_LIMIT, ellipsis = "…") =>
  text.length <= limit
    ? text
    : `${text.slice(0, limit - ellipsis.length)}${ellipsis}`;

export const choiceName = (name: string) => clip(name, 100, "");

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;
