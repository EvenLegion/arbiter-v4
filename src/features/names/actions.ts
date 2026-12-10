import { z } from "zod";
import { UserError } from "../../actions/errors.ts";
import {
  defineAction,
  enteredFirstTime,
  type ActionContext,
} from "../../actions/steps.ts";
import { DiscordError, type Member } from "../../discord/port.ts";
import { nicknameStep } from "../members/actions.ts";
import {
  divisionPrefixes,
  normalizeRequestedName,
  requestRefusal,
} from "./policy.ts";
import {
  createNameRequest,
  editNameRequest,
  findNameRequest,
  linkReviewThread,
  pendingReviewThread,
  unlinkReviewThread,
  reviewNameRequest,
  type NameRequest,
} from "./store.ts";
import {
  createdReply,
  editedNotice,
  REQUESTED_NAME_FIELD,
  reviewedNotice,
  reviewMessage,
  threadName,
} from "./view.ts";

const REVIEWER_CODES = ["SEC", "CMD", "TIR"];

const nameRequest = z.object({
  id: z.number(),
  requesterDiscordUserId: z.string(),
  currentName: z.string(),
  requestedName: z.string(),
  reason: z.string(),
  status: z.enum(["PENDING", "APPROVED", "DENIED"]),
  reviewThreadId: z.string().nullable(),
  reviewerDiscordUserId: z.string().nullable(),
});

const requestId = z.coerce.number().int().positive();

function pingRoleIds(ctx: ActionContext): string[] {
  const ids = ctx.divisions
    .list()
    .filter((d) => REVIEWER_CODES.includes(d.code))
    .flatMap((d) => (d.discordRoleId === null ? [] : [d.discordRoleId]));
  return [...new Set(ids)];
}

const notFound = () =>
  new UserError(
    "I could not find you in this server. Nothing was changed.",
    "If you just joined, wait a minute and try again.",
  );

function actorId(ctx: ActionContext): string {
  const userId = ctx.action.actorDiscordUserId;
  if (userId === null) throw notFound();
  return userId;
}

async function actingMember(ctx: ActionContext): Promise<Member> {
  const member = await ctx.discord.getMember(actorId(ctx));
  if (member === null) throw notFound();
  return member;
}

function normalized(ctx: ActionContext, raw: string) {
  const prefixes = divisionPrefixes(ctx.divisions.list());
  const result = normalizeRequestedName(raw, prefixes);
  if (!result.ok) {
    throw new UserError(
      result.message,
      "Nothing was changed. Try again with a name.",
    );
  }
  return result;
}

async function openReviewThread(
  ctx: ActionContext,
  request: NameRequest,
  recovering: boolean,
): Promise<string> {
  const channelId = ctx.config.channels.botRequests;
  const name = threadName(request);
  const message = reviewMessage(request, {
    pingRoleIds: pingRoleIds(ctx),
    at: ctx.clock.now(),
  });
  const found = recovering
    ? await ctx.discord.findThread(channelId, name)
    : null;
  if (found === null) {
    return (await ctx.discord.createThread(channelId, { name, message }))
      .threadId;
  }
  if (found.starterMessageId === null) {
    const nonce = `${ctx.action.id}:review`;
    await ctx.discord.sendMessage(found.threadId, message, { nonce });
  }
  return found.threadId;
}

const REFRESH_PASSES = 3;

async function refreshReviewMessage(
  ctx: ActionContext,
  target: {
    readonly requestId: number;
    readonly threadId: string;
    readonly messageId: string;
  },
): Promise<void> {
  let shown: string | undefined;
  for (let pass = 0; pass < REFRESH_PASSES; pass += 1) {
    const latest = await findNameRequest(ctx.db, target.requestId);
    if (latest === undefined) {
      throw new Error(`Name change request ${target.requestId} vanished`);
    }
    const version = JSON.stringify(latest);
    if (version === shown) return;
    const message = reviewMessage(latest, {
      pingRoleIds: pingRoleIds(ctx),
      at: ctx.clock.now(),
    });
    await ctx.discord.editMessage(target.threadId, target.messageId, message);
    shown = version;
  }
  const last = await findNameRequest(ctx.db, target.requestId);
  if (last === undefined) {
    throw new Error(`Name change request ${target.requestId} vanished`);
  }
  if (JSON.stringify(last) !== shown) {
    throw new DiscordError(
      "unavailable",
      `Name change request ${target.requestId} kept changing while its review message was refreshed`,
    );
  }
}

function linkedThread(request: NameRequest): string {
  if (request.reviewThreadId === null) {
    throw new Error(`Name change request ${request.id} has no review thread`);
  }
  return request.reviewThreadId;
}

async function threadStillExists(
  ctx: ActionContext,
  linked: { readonly threadId: string },
): Promise<boolean> {
  try {
    return await ctx.discord.threadExists(linked.threadId);
  } catch (error) {
    if (error instanceof DiscordError && error.kind === "permission")
      return true;
    throw error;
  }
}

export const requestName = defineAction({
  kind: "name.request",
  input: z.object({ requested_name: z.string(), reason: z.string() }),
  async run(ctx, input) {
    const refusal = requestRefusal(await actingMember(ctx));
    if (refusal !== undefined) throw new UserError(...refusal);
    const { name, strippedPrefix } = normalized(ctx, input.requested_name);
    const reason = input.reason.trim();
    if (reason === "")
      throw new UserError(
        "The request needs a name and a reason. Nothing was sent.",
        "Run `/ticket name_change` again with both.",
      );
    const linked = await pendingReviewThread(ctx.db, actorId(ctx));
    if (linked !== undefined && !(await threadStillExists(ctx, linked))) {
      await ctx.commit("unlink", (tx) => unlinkReviewThread(tx, linked), {
        label: "Deleted review thread unlinked",
      });
    }
    const saved = await ctx.commit(
      "save",
      async (tx) =>
        createNameRequest(tx, {
          member: await actingMember(ctx),
          requestedName: name,
          reason,
          actionId: ctx.action.id,
        }),
      {
        label: "Request saved",
        result: z.object({ request: nameRequest, resumed: z.boolean() }),
      },
    );
    const { request } = saved;
    const first = await enteredFirstTime(
      ctx,
      "thread-begun",
      "Thread creation started",
    );
    const threadId = await ctx.step(
      "thread",
      () => openReviewThread(ctx, request, saved.resumed || !first),
      { label: "Review thread", result: z.string() },
    );
    await ctx.commit(
      "link",
      (tx) => linkReviewThread(tx, request.id, threadId),
      { label: "Review thread saved" },
    );
    const reply = createdReply(threadId, strippedPrefix !== null);
    if (!saved.resumed) return reply;
    return `${reply}\nYour earlier request for **${request.requestedName}** had no review thread, so I opened one for it instead of saving a new request.`;
  },
});

export const reviewName = defineAction({
  kind: "name.review",
  input: z.object({
    args: z.tuple([requestId, z.enum(["approve", "deny"])]),
    messageId: z.string(),
  }),
  async run(ctx, { args: [id, decision], messageId }) {
    const approve = decision === "approve";
    const request = await ctx.commit(
      "review",
      async (tx) =>
        reviewNameRequest(tx, {
          requestId: id,
          reviewer: await actingMember(ctx),
          decision,
          now: ctx.clock.now(),
        }),
      {
        label: approve ? "Approval saved" : "Denial saved",
        result: nameRequest,
      },
    );
    const requesterId = request.requesterDiscordUserId;
    const { tooLong } = approve
      ? await nicknameStep(ctx, requesterId, {
          includeStaff: true,
          reason: "Approved name change request",
        })
      : {};
    const threadId = linkedThread(request);
    await ctx.step(
      "embed",
      () => refreshReviewMessage(ctx, { requestId: id, threadId, messageId }),
      {
        label: "Review message",
        required: false,
        remedy:
          "The decision is saved; the review message may look open, and its buttons now refuse. Nothing more to do.",
      },
    );
    await ctx.step(
      "notify",
      () =>
        ctx.discord.sendMessage(
          threadId,
          reviewedNotice(
            request,
            request.reviewerDiscordUserId ?? actorId(ctx),
          ),
          { nonce: `${ctx.action.id}:notify` },
        ),
      {
        label: "Requester notified",
        mode: "once",
        required: false,
        remedy: `Check <#${threadId}>; if it is not there, tell them yourself. I will not send it again.`,
      },
    );
    await ctx.step("archive", () => ctx.discord.archiveThread(threadId), {
      label: "Thread archived",
      required: false,
      remedy: `Archive <#${threadId}> by hand.`,
    });
    if (!approve) return `Denied the request from <@${requesterId}>.`;
    const approved = `Approved. <@${requesterId}>'s stored name is now **${request.requestedName}**.`;
    return tooLong === undefined ? approved : `${approved} ${tooLong}`;
  },
});

export const editName = defineAction({
  kind: "name.edit",
  input: z.object({
    args: z.tuple([requestId, z.string()]),
    fields: z.object({ [REQUESTED_NAME_FIELD]: z.string() }),
  }),
  async run(ctx, { args: [id, messageId], fields }) {
    const { name } = normalized(ctx, fields[REQUESTED_NAME_FIELD]);
    const editorId = actorId(ctx);
    const edited = await ctx.commit(
      "edit",
      async (tx) => {
        await actingMember(ctx);
        return editNameRequest(tx, {
          requestId: id,
          requestedName: name,
          now: ctx.clock.now(),
        });
      },
      {
        label: "Requested name saved",
        result: z.object({ request: nameRequest, previousName: z.string() }),
      },
    );
    const { request, previousName } = edited;
    const threadId = linkedThread(request);
    await ctx.step(
      "embed",
      () => refreshReviewMessage(ctx, { requestId: id, threadId, messageId }),
      {
        label: "Review message",
        required: false,
        remedy:
          "The review message may still show the old name. Press Edit Name on it to see the saved name before approving.",
      },
    );
    await ctx.step(
      "announce",
      () =>
        ctx.discord.sendMessage(
          threadId,
          editedNotice({
            editorDiscordUserId: editorId,
            previousName,
            requestedName: request.requestedName,
          }),
          { nonce: `${ctx.action.id}:announce` },
        ),
      {
        label: "Edit announced",
        mode: "once",
        required: false,
        remedy: `Check <#${threadId}>; if it is not there, tell them yourself. I will not send it again.`,
      },
    );
    return `Requested name updated from **${previousName}** to **${request.requestedName}**.`;
  },
});

export const nameActions = [requestName, reviewName, editName];
