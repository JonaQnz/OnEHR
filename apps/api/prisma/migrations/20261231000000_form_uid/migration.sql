-- Filled by the API at startup (assignMissingFormUids): a database that comes from `prisma db push`
-- never runs this file.
ALTER TABLE "forms" ADD COLUMN "form_uid" TEXT;
CREATE INDEX "forms_form_uid_idx" ON "forms"("form_uid");
