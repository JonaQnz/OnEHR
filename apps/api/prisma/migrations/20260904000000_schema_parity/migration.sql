-- Schema parity after the hand-written migration history.
--
-- The versioned history grew incrementally from `prisma db push`, so three
-- changes never got their own migration. Without this reconciliation an empty
-- database would end up with a schema that differs from schema.prisma:
--   * aql_functions.ehrbase_version was added by db push only;
--   * composition_sessions.mode was never converted to FormSessionMode;
--   * the unique index on clinical_transactions kept a truncated name from
--     the migration that created it.
--
-- Every statement is guarded so the same migration also applies cleanly to a
-- database that was created by db push from the current schema (the legacy
-- baseline path): there those objects already exist and must be left alone.

ALTER TABLE "aql_functions" ADD COLUMN IF NOT EXISTS "ehrbase_version" TEXT;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "composition_sessions"
    WHERE "mode" NOT IN ('create', 'edit', 'view', 'prefill')
  ) THEN
    RAISE EXCEPTION 'composition_sessions contains unsupported mode values';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'composition_sessions'
      AND column_name = 'mode'
      AND udt_name <> 'FormSessionMode'
  ) THEN
    ALTER TABLE "composition_sessions"
      ALTER COLUMN "mode" DROP DEFAULT,
      ALTER COLUMN "mode" TYPE "FormSessionMode" USING "mode"::"FormSessionMode",
      ALTER COLUMN "mode" SET DEFAULT 'create';
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_class
    WHERE relkind = 'i'
      AND relname = 'clinical_transactions_composition_session_id_client_reque_key'
  ) THEN
    ALTER INDEX "clinical_transactions_composition_session_id_client_reque_key"
      RENAME TO "clinical_transactions_composition_session_id_client_request_key";
  END IF;
END $$;
