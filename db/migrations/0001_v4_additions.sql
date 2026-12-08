CREATE TYPE "public"."ActionItemStatus" AS ENUM('PENDING', 'STARTED', 'DONE', 'WARNED', 'FAILED', 'SKIPPED');--> statement-breakpoint
CREATE TYPE "public"."ActionSource" AS ENUM('command', 'button', 'modal', 'event', 'system');--> statement-breakpoint
CREATE TYPE "public"."ActionStatus" AS ENUM('QUEUED', 'RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."MeritSource" AS ENUM('MANUAL', 'ATTENDANCE', 'HOST');--> statement-breakpoint
CREATE TABLE "Action" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"status" "ActionStatus" NOT NULL,
	"payload" jsonb NOT NULL,
	"steps" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"actorDiscordUserId" text,
	"source" "ActionSource" NOT NULL,
	"dedupeKey" text,
	"singletonKey" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"maxAttempts" integer DEFAULT 5 NOT NULL,
	"runAt" timestamp (3) NOT NULL,
	"leaseUntil" timestamp (3),
	"workerId" text,
	"cancelRequestedAt" timestamp (3),
	"progress" jsonb,
	"report" jsonb,
	"lastError" text,
	"replyToken" text,
	"replyExpiresAt" timestamp (3),
	"reportDeliveredVia" text,
	"createdAt" timestamp (3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"startedAt" timestamp (3),
	"finishedAt" timestamp (3),
	"updatedAt" timestamp (3) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ActionItem" (
	"actionId" bigint NOT NULL,
	"key" text NOT NULL,
	"status" "ActionItemStatus" DEFAULT 'PENDING' NOT NULL,
	"note" text,
	"result" jsonb,
	"attempts" integer DEFAULT 0 NOT NULL,
	"updatedAt" timestamp (3) NOT NULL,
	CONSTRAINT "ActionItem_pkey" PRIMARY KEY("actionId","key")
);
--> statement-breakpoint
ALTER TABLE "Merit" DROP CONSTRAINT "Merit_userId_fkey";
--> statement-breakpoint
ALTER TABLE "Merit" DROP CONSTRAINT "Merit_awardedByUserId_fkey";
--> statement-breakpoint
ALTER TABLE "Event" DROP CONSTRAINT "Event_hostUserId_fkey";
--> statement-breakpoint
ALTER TABLE "User" ADD COLUMN "mergedIntoUserId" text;--> statement-breakpoint
ALTER TABLE "User" ADD COLUMN "mergedAt" timestamp (3);--> statement-breakpoint
ALTER TABLE "Merit" ADD COLUMN "points" integer;--> statement-breakpoint
ALTER TABLE "Merit" ADD COLUMN "source" "MeritSource";--> statement-breakpoint
ALTER TABLE "Merit" ADD COLUMN "retryKey" text;--> statement-breakpoint
ALTER TABLE "Event" ADD COLUMN "trackingLastTickAt" timestamp (3);--> statement-breakpoint
ALTER TABLE "Event" ADD COLUMN "trackedSeconds" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "Event" ADD COLUMN "reviewReadyAt" timestamp (3);--> statement-breakpoint
ALTER TABLE "ActionItem" ADD CONSTRAINT "ActionItem_actionId_fkey" FOREIGN KEY ("actionId") REFERENCES "public"."Action"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX "Action_dedupeKey_key" ON "Action" USING btree ("dedupeKey");--> statement-breakpoint
CREATE UNIQUE INDEX "Action_singletonKey_active_key" ON "Action" USING btree ("singletonKey") WHERE "status" in ('QUEUED', 'RUNNING');--> statement-breakpoint
CREATE INDEX "Action_status_runAt_idx" ON "Action" USING btree ("status","runAt");--> statement-breakpoint
CREATE INDEX "Action_createdAt_idx" ON "Action" USING btree ("createdAt");--> statement-breakpoint
ALTER TABLE "User" ADD CONSTRAINT "User_mergedIntoUserId_fkey" FOREIGN KEY ("mergedIntoUserId") REFERENCES "public"."User"("id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "Merit" ADD CONSTRAINT "Merit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "Merit" ADD CONSTRAINT "Merit_awardedByUserId_fkey" FOREIGN KEY ("awardedByUserId") REFERENCES "public"."User"("id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "Event" ADD CONSTRAINT "Event_hostUserId_fkey" FOREIGN KEY ("hostUserId") REFERENCES "public"."User"("id") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX "Merit_retryKey_key" ON "Merit" USING btree ("retryKey");--> statement-breakpoint
UPDATE "Merit" SET "points" = "MeritType"."meritAmount" FROM "MeritType" WHERE "Merit"."meritTypeId" = "MeritType"."id" AND "Merit"."points" IS NULL;--> statement-breakpoint
UPDATE "Event" SET "reviewReadyAt" = "reviewFinalizedAt" WHERE "state" IN ('FINALIZED_WITH_MERITS', 'FINALIZED_NO_MERITS') AND "reviewReadyAt" IS NULL AND "reviewFinalizedAt" IS NOT NULL;
