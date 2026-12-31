-- Which filled-in forms EHRbase holds, per EHR. Filled from there, so it can be emptied at any time. No clinical values.
CREATE TABLE "form_instances" (
    "id" TEXT NOT NULL,
    "version_uid" TEXT NOT NULL,
    "ehr_id" TEXT NOT NULL,
    "form_uid" TEXT NOT NULL,
    "form_version" TEXT NOT NULL,
    "form_name" TEXT NOT NULL,
    "checksum" TEXT NOT NULL,
    "created_with" TEXT,
    "author_name" TEXT NOT NULL,
    "author_id" TEXT,
    "author_issuer" TEXT,
    "saved_at" TIMESTAMP(3) NOT NULL,
    "parts" JSONB NOT NULL,

    CONSTRAINT "form_instances_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "form_instances_ehr_id_saved_at_idx" ON "form_instances"("ehr_id", "saved_at");
