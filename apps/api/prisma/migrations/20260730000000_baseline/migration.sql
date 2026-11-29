-- CreateEnum
CREATE TYPE "CompositionSessionStatus" AS ENUM ('draft', 'in_progress', 'ready', 'submitted', 'failed', 'cancelled');

-- CreateEnum
CREATE TYPE "PatientOrigin" AS ENUM ('native', 'imported');

-- CreateTable
CREATE TABLE "forms" (
    "id" TEXT NOT NULL,
    "parent_id" TEXT,
    "name" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "canonical_json" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "forms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "templates" (
    "id" TEXT NOT NULL,
    "template_id" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "alias" TEXT NOT NULL,
    "parsed_registry_json" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "composition_sessions" (
    "id" TEXT NOT NULL,
    "composition_form_id" TEXT NOT NULL,
    "composition_version" TEXT NOT NULL,
    "patient_id" TEXT NOT NULL,
    "patient_namespace" TEXT,
    "ehr_id" TEXT,
    "user_id" TEXT NOT NULL,
    "auth_mode" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'create',
    "status" "CompositionSessionStatus" NOT NULL DEFAULT 'draft',
    "child_sessions" JSONB NOT NULL DEFAULT '{}',
    "revision" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "composition_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "form_sessions" (
    "id" TEXT NOT NULL,
    "form_id" TEXT NOT NULL,
    "form_version" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'create',
    "patient_id" TEXT NOT NULL,
    "patient_namespace" TEXT,
    "user_id" TEXT NOT NULL,
    "auth_mode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "values" JSONB NOT NULL,
    "validation" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "provider_id" TEXT,
    "provider_reference" TEXT,
    "draft_reference" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "form_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patients" (
    "id" TEXT NOT NULL,
    "patient_id" TEXT NOT NULL,
    "patient_namespace" TEXT NOT NULL,
    "first_name" TEXT NOT NULL,
    "last_name" TEXT NOT NULL,
    "birth_date" TEXT,
    "gender" TEXT,
    "ehr_id" TEXT NOT NULL,
    "origin" "PatientOrigin" NOT NULL DEFAULT 'native',
    "has_person_archetype" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "patients_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "composition_sessions_composition_form_id_patient_id_idx" ON "composition_sessions"("composition_form_id", "patient_id");

-- CreateIndex
CREATE INDEX "composition_sessions_user_id_updated_at_idx" ON "composition_sessions"("user_id", "updated_at");

-- CreateIndex
CREATE INDEX "form_sessions_patient_id_idx" ON "form_sessions"("patient_id");

-- CreateIndex
CREATE INDEX "form_sessions_form_id_idx" ON "form_sessions"("form_id");

-- CreateIndex
CREATE INDEX "form_sessions_user_id_idx" ON "form_sessions"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "patients_ehr_id_key" ON "patients"("ehr_id");

-- CreateIndex
CREATE UNIQUE INDEX "patients_patient_namespace_patient_id_key" ON "patients"("patient_namespace", "patient_id");

