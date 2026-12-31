-- Where a filled-in form stands in EHRbase. Existing rows stay empty: they were saved without a document of their own.
ALTER TABLE "composition_sessions" ADD COLUMN "instance_version_uid" TEXT;
ALTER TABLE "form_sessions" ADD COLUMN "composition_session_id" TEXT, ADD COLUMN "block_id" TEXT;
CREATE INDEX "form_sessions_composition_session_id_idx" ON "form_sessions"("composition_session_id");
ALTER TABLE "clinical_transactions" ADD COLUMN "instance_base_version_uid" TEXT, ADD COLUMN "instance_result_version_uid" TEXT;
