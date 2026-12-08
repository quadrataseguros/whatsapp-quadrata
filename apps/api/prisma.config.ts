import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: {
    // Durante o `prisma generate` no build a URL pode não existir; só é usada em migrações.
    url: process.env.DATABASE_URL ?? "postgresql://localhost:5432/placeholder",
  },
});
