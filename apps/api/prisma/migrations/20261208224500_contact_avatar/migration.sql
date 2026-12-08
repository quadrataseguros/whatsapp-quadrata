-- AlterTable
ALTER TABLE "contacts" ADD COLUMN     "avatar_checked_at" TIMESTAMP(3),
ADD COLUMN     "avatar_media_id" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "contacts_avatar_media_id_key" ON "contacts"("avatar_media_id");

-- AddForeignKey
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_avatar_media_id_fkey" FOREIGN KEY ("avatar_media_id") REFERENCES "media"("id") ON DELETE SET NULL ON UPDATE CASCADE;

