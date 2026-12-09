import {
  ButtonStyle,
  ComponentType,
  type APIActionRowComponent,
  type APIButtonComponentWithCustomId,
} from "discord-api-types/v10";
import { z } from "zod";
import { control, type Control } from "../discord/control.ts";
import { row } from "../discord/message-parts.ts";

const actionNumber = z.coerce.number().int().positive();

export const ACTION_BUTTONS = {
  retry: control(
    "admin:retry",
    z.tuple([actionNumber, z.coerce.number().int().nonnegative()]),
  ),
  show: control("admin:show", z.tuple([z.coerce.number()]).rest(z.string())),
  cancel: control("admin:cancel", z.tuple([actionNumber])),
};

export type ActionButtonRow =
  APIActionRowComponent<APIButtonComponentWithCustomId>;

export function actionButton<Args extends readonly (number | string)[]>(
  of: Control<Args>,
  args: Args,
  label: string,
  options: { readonly danger?: boolean; readonly disabled?: boolean } = {},
): APIButtonComponentWithCustomId {
  return {
    type: ComponentType.Button,
    style: options.danger === true ? ButtonStyle.Danger : ButtonStyle.Secondary,
    label,
    custom_id: of.id(...args),
    ...(options.disabled === true ? { disabled: true } : {}),
  };
}

export function actionButtons(
  id: number,
  retry?: { readonly offered: number } | { readonly pressed: number },
): ActionButtonRow {
  const retries =
    retry === undefined
      ? undefined
      : "offered" in retry
        ? retry.offered
        : retry.pressed;
  const retryButton =
    retries === undefined
      ? []
      : [
          actionButton(ACTION_BUTTONS.retry, [id, retries], "Retry", {
            disabled: retry !== undefined && "pressed" in retry,
          }),
        ];
  return row(...retryButton, actionButton(ACTION_BUTTONS.show, [id], "Show"));
}
