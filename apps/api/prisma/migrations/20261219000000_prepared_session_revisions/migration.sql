-- Leave legacy preparations unversioned. Re-prepare before posting to the CDR.
ALTER TABLE "clinical_transactions" ADD COLUMN "composition_revision" INTEGER;
ALTER TABLE "clinical_transaction_operations"
  ADD COLUMN "prepared_revision" INTEGER,
  ADD COLUMN "operation_index" INTEGER;
CREATE UNIQUE INDEX "clinical_transaction_operations_transaction_id_operation_in_key"
  ON "clinical_transaction_operations" ("transaction_id", "operation_index");
