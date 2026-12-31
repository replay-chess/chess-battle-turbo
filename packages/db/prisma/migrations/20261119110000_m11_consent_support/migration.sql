-- M11 (Phase 11): cookie-consent proof and contact-form messages (phase-11 plan 6.1-6.5).
-- Generated with `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma
-- --shadow-database-url <local Docker Postgres 17> --script`, then hand-edited:
--   * lock_timeout bounds the only lock on an existing table: the SHARE ROW EXCLUSIVE lock the new foreign key takes on
--     "users" (both tables are new and empty, so the validated FK is instant and needs no NOT VALID step);
--   * comments only otherwise; the statements are the generated ones, in the generated order.
-- Additive only (two enums, two tables, four indexes, one FK). user_settings.consent is P9's (M9) and is not touched.
-- consent_records has no FK on purpose: proof rows outlive a deleted account (the P10 deletion transaction sets
-- "userId" = NULL). consent_records_userId_id_idx serves the signed-in user's newest choice (the P9 stored-choice
-- adapter, interface check 2) and the manual audit lookup (plan 6.3).
SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "SupportTopic" AS ENUM ('BILLING', 'IMPORTING', 'COACH', 'BUG', 'OTHER');

-- CreateEnum
CREATE TYPE "SupportStatus" AS ENUM ('RECEIVED', 'SENT', 'FAILED', 'SPAM');

-- CreateTable
CREATE TABLE "consent_records" (
    "id" BIGSERIAL NOT NULL,
    "userId" BIGINT,
    "anonId" VARCHAR(40),
    "version" VARCHAR(8) NOT NULL,
    "analytics" BOOLEAN NOT NULL,
    "replay" BOOLEAN NOT NULL,
    "marketing" BOOLEAN NOT NULL,
    "method" VARCHAR(16) NOT NULL,
    "source" VARCHAR(12) NOT NULL DEFAULT 'banner',
    "country" CHAR(2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consent_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_requests" (
    "id" BIGSERIAL NOT NULL,
    "userId" BIGINT,
    "name" VARCHAR(120) NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "topic" "SupportTopic" NOT NULL,
    "message" VARCHAR(5000) NOT NULL,
    "context" JSONB,
    "status" "SupportStatus" NOT NULL DEFAULT 'RECEIVED',
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "emailId" VARCHAR(64),
    "lastError" VARCHAR(300),
    "ipHash" CHAR(32),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "support_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "consent_records_userId_id_idx" ON "consent_records"("userId", "id" DESC);

-- CreateIndex
CREATE INDEX "support_requests_userId_idx" ON "support_requests"("userId");

-- CreateIndex
CREATE INDEX "support_requests_createdAt_idx" ON "support_requests"("createdAt");

-- AddForeignKey
-- New, empty table: a validated FK is instant, so no NOT VALID step is needed.
ALTER TABLE "support_requests" ADD CONSTRAINT "support_requests_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
