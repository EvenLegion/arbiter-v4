import { relations } from "drizzle-orm";
import { eventChannel, eventMessage, event, eventTier } from "./events.ts";
import { meritType } from "./merits.ts";
import { user } from "./users.ts";

export const eventRelations = relations(event, ({ one, many }) => ({
  tier: one(eventTier, {
    fields: [event.eventTierId],
    references: [eventTier.id],
  }),
  host: one(user, { fields: [event.hostUserId], references: [user.id] }),
  channels: many(eventChannel),
  messages: many(eventMessage),
}));

export const eventTierRelations = relations(eventTier, ({ one }) => ({
  meritType: one(meritType, {
    fields: [eventTier.meritTypeId],
    references: [meritType.id],
  }),
}));

export const eventChannelRelations = relations(eventChannel, ({ one }) => ({
  event: one(event, {
    fields: [eventChannel.eventSessionId],
    references: [event.id],
  }),
}));

export const eventMessageRelations = relations(eventMessage, ({ one }) => ({
  event: one(event, {
    fields: [eventMessage.eventSessionId],
    references: [event.id],
  }),
}));
