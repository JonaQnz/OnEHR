CREATE TYPE "PostCommitStepStatus" AS ENUM ('pending', 'completed', 'failed');
CREATE TABLE "post_commit_steps" (
  "id" TEXT NOT NULL,
  "version_uid" TEXT NOT NULL,
  "ehr_id" TEXT NOT NULL,
  "form_session_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "status" "PostCommitStepStatus" NOT NULL DEFAULT 'pending',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_error" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "post_commit_steps_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "post_commit_steps_version_uid_kind_key" ON "post_commit_steps" ("version_uid", "kind");
CREATE INDEX "post_commit_steps_status_next_attempt_at_idx" ON "post_commit_steps" ("status", "next_attempt_at");
