-- Etapa 1 da central de vendas: funil conta na Arena.

CREATE TYPE "StageKind" AS ENUM ('LEAD', 'QUOTE', 'PROPOSAL', 'ISSUED', 'REFUSED');

ALTER TABLE "pipeline_stages" ADD COLUMN "kind" "StageKind";
CREATE UNIQUE INDEX "pipeline_stages_kind_key" ON "pipeline_stages"("kind");

-- Etapas padrão viram as etapas de venda (só as que ainda têm o nome original).
UPDATE "pipeline_stages" SET "name" = 'Lead', "kind" = 'LEAD' WHERE "id" = (SELECT "id" FROM "pipeline_stages" WHERE "name" IN ('Novo lead', 'Lead') ORDER BY "position" LIMIT 1);
UPDATE "pipeline_stages" SET "name" = 'Cotação', "kind" = 'QUOTE' WHERE "id" = (SELECT "id" FROM "pipeline_stages" WHERE "name" IN ('Em cotação', 'Cotação') ORDER BY "position" LIMIT 1);
UPDATE "pipeline_stages" SET "kind" = 'PROPOSAL' WHERE "id" = (SELECT "id" FROM "pipeline_stages" WHERE "name" = 'Proposta enviada' ORDER BY "position" LIMIT 1);
UPDATE "pipeline_stages" SET "name" = 'Apólice emitida', "kind" = 'ISSUED' WHERE "id" = (SELECT "id" FROM "pipeline_stages" WHERE "name" IN ('Fechado', 'Apólice emitida') ORDER BY "position" LIMIT 1);
UPDATE "pipeline_stages" SET "name" = 'Recusada', "kind" = 'REFUSED' WHERE "id" = (SELECT "id" FROM "pipeline_stages" WHERE "name" IN ('Perdido', 'Recusada') ORDER BY "position" LIMIT 1);

ALTER TABLE "deals"
  ADD COLUMN "insurer" TEXT,
  ADD COLUMN "product" TEXT,
  ADD COLUMN "sale_type" TEXT,
  ADD COLUMN "net_premium_cents" INTEGER,
  ADD COLUMN "credit_cents" INTEGER,
  ADD COLUMN "commission_bp" INTEGER,
  ADD COLUMN "proposal_at" TIMESTAMP(3);

ALTER TABLE "users" ADD COLUMN "arena_seller" TEXT;

CREATE TABLE "arena_outbox" (
    "deal_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMP(3),
    "last_error" TEXT,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "arena_outbox_pkey" PRIMARY KEY ("deal_id")
);
CREATE INDEX "arena_outbox_status_next_attempt_at_idx" ON "arena_outbox"("status", "next_attempt_at");
