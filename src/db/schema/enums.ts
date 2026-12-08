import { pgEnum } from "drizzle-orm/pg-core";

export const divisionKind = pgEnum("DivisionKind", [
  "STAFF",
  "SPECIAL",
  "LANCEARIUS",
  "NAVY",
  "MARINES",
  "SUPPORT",
  "RESERVE",
  "LEGIONNAIRE",
  "INITIATE",
]);

export const nameChangeRequestStatus = pgEnum("NameChangeRequestStatus", [
  "PENDING",
  "APPROVED",
  "DENIED",
]);

export const meritTypeCode = pgEnum("MeritTypeCode", [
  "TIER_0",
  "TIER_1",
  "TIER_2",
  "TIER_3",
  "TRAINING",
  "COMMANDER_MERIT",
  "CENTURION_HOST_MERIT",
  "TESSERARIUS_MERIT",
  "DEMERIT",
]);

export const eventSessionState = pgEnum("EventSessionState", [
  "DRAFT",
  "CANCELLED",
  "ACTIVE",
  "ENDED_PENDING_REVIEW",
  "FINALIZED_WITH_MERITS",
  "FINALIZED_NO_MERITS",
]);

export const eventReviewDecisionKind = pgEnum("EventReviewDecisionKind", [
  "MERIT",
  "NO_MERIT",
]);

export const eventSessionChannelKind = pgEnum("EventSessionChannelKind", [
  "EVENT_THREAD",
  "PARENT_VC",
  "CHILD_VC",
]);

export const eventSessionMessageKind = pgEnum("EventSessionMessageKind", [
  "ACTIVE",
  "TRACKING_SUMMARY",
  "TRACKING_SUMMARY_PARENT_VC",
  "REVIEW",
]);

export const apiIntegrationState = pgEnum("ApiIntegrationState", [
  "ACTIVE",
  "ARCHIVED",
]);

export const meritSource = pgEnum("MeritSource", [
  "MANUAL",
  "ATTENDANCE",
  "HOST",
]);

export const actionStatus = pgEnum("ActionStatus", [
  "QUEUED",
  "RUNNING",
  "SUCCEEDED",
  "PARTIAL",
  "FAILED",
  "CANCELLED",
]);

export const actionSource = pgEnum("ActionSource", [
  "command",
  "button",
  "modal",
  "event",
  "system",
]);

export const actionItemStatus = pgEnum("ActionItemStatus", [
  "PENDING",
  "STARTED",
  "DONE",
  "WARNED",
  "FAILED",
  "SKIPPED",
]);
