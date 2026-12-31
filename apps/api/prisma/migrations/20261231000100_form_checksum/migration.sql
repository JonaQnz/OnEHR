-- Filled by the API at startup (assignMissingFormChecksums), like "form_uid".
ALTER TABLE "forms" ADD COLUMN "content_checksum" TEXT;
