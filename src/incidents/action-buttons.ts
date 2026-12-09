import {
  ButtonStyle,
  ComponentType,
  type APIActionRowComponent,
  type APIButtonComponentWithCustomId,
} from "discord-api-types/v10";
import { customId, type RouteId } from "../discord/custom-id.ts";

export const ACTION_BUTTONS = {
  retry: "admin:retry",
  show: "admin:show",
  cancel: "admin:cancel",
} as const satisfies Record<string, RouteId>;

export type ActionButtonRow =
  APIActionRowComponent<APIButtonComponentWithCustomId>;

export function actionButton(
  route: RouteId,
  args: readonly number[],
  label: string,
  options: { readonly danger?: boolean; readonly disabled?: boolean } = {},
): APIButtonComponentWithCustomId {
  return {
    type: ComponentType.Button,
    style: options.danger === true ? ButtonStyle.Danger : ButtonStyle.Secondary,
    label,
    custom_id: customId(route, ...args),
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
  return {
    type: ComponentType.ActionRow,
    components: [
      ...retryButton,
      actionButton(ACTION_BUTTONS.show, [id], "Show"),
    ],
  };
}
