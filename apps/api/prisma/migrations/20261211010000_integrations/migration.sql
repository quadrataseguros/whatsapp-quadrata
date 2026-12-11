-- Chaves de integração e pedidos de envio de outros sistemas (Caixa Mágica).

-- CreateTable
CREATE TABLE "integration_keys" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "created_by_id" TEXT,
    "last_used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_requests" (
    "id" TEXT NOT NULL,
    "key_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "source" TEXT,
    "conversation_id" TEXT,
    "message_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "integration_keys_prefix_key" ON "integration_keys"("prefix");

-- CreateIndex
CREATE INDEX "integration_requests_key_id_created_at_idx" ON "integration_requests"("key_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "integration_requests_key_id_idempotency_key_key" ON "integration_requests"("key_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "integration_requests" ADD CONSTRAINT "integration_requests_key_id_fkey" FOREIGN KEY ("key_id") REFERENCES "integration_keys"("id") ON DELETE CASCADE ON UPDATE CASCADE;

