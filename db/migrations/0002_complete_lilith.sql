ALTER TABLE "Action" ADD COLUMN "retries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "Action" ADD COLUMN "retriedByDiscordUserId" text;