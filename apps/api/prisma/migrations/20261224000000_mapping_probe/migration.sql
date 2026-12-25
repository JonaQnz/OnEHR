-- CreateEnum
CREATE TYPE "MappingProbeStatus" AS ENUM ('running', 'finished', 'failed', 'cancelled');

-- CreateTable
CREATE TABLE "mapping_test_patients" (
    "address" TEXT NOT NULL,
    "ehr_id" TEXT NOT NULL,
    "fhir_patient_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mapping_test_patients_pkey" PRIMARY KEY ("address")
);

-- CreateTable
CREATE TABLE "mapping_probe_runs" (
    "id" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "active_address" TEXT,
    "ehr_id" TEXT,
    "template_id" TEXT NOT NULL,
    "resource_type" TEXT NOT NULL,
    "mapping_version" TEXT,
    "status" "MappingProbeStatus" NOT NULL DEFAULT 'running',
    "step" TEXT NOT NULL DEFAULT 'patient',
    "progress" JSONB NOT NULL DEFAULT '{}',
    "message" TEXT,
    "results" JSONB NOT NULL DEFAULT '[]',
    "unexplained" JSONB NOT NULL DEFAULT '[]',
    "sample" JSONB,
    "remaining" INTEGER NOT NULL DEFAULT 0,
    "left_in_fhir" INTEGER,
    "started_by" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "mapping_probe_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mapping_target_plans" (
    "template_id" TEXT NOT NULL,
    "flat_path" TEXT NOT NULL,
    "resource_type" TEXT NOT NULL,
    "target_path" TEXT NOT NULL,
    "note" TEXT,
    "updated_by" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mapping_target_plans_pkey" PRIMARY KEY ("template_id","flat_path")
);

-- CreateIndex
CREATE UNIQUE INDEX "mapping_probe_runs_active_address_key" ON "mapping_probe_runs"("active_address");

-- CreateIndex
CREATE INDEX "mapping_probe_runs_address_template_id_started_at_idx" ON "mapping_probe_runs"("address", "template_id", "started_at");

