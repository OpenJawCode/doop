CREATE TABLE "canvas_folders" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"parent_id" text,
	"name" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "canvas_folders_workspace_idx" ON "canvas_folders" USING btree ("workspace_id");--> statement-breakpoint
ALTER TABLE "canvases" ADD COLUMN "folder_id" text;--> statement-breakpoint
ALTER TABLE "canvases" ADD COLUMN "thumbnail_frame_id" text;
