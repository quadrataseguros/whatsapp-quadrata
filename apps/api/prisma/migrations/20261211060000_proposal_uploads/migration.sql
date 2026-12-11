-- Caixa de PDF do Dashboard: proposta arrastada vai para a Caixa Mágica.
CREATE TABLE "proposal_uploads" (
    "id" TEXT NOT NULL,
    "user_id" TEXT,
    "file_name" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "pdf" BYTEA,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMP(3),
    "last_error" TEXT,
    "reading" JSONB,
    "read_at" TIMESTAMP(3),
    "deal_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "proposal_uploads_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "proposal_uploads_status_next_attempt_at_idx" ON "proposal_uploads"("status", "next_attempt_at");
CREATE INDEX "proposal_uploads_sha256_idx" ON "proposal_uploads"("sha256");
ALTER TABLE "proposal_uploads" ADD CONSTRAINT "proposal_uploads_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
