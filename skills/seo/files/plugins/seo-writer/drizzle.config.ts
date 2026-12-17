import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./db-tables.ts",
  out: "./migrations",
  schemaFilter: ["seo-writer"],
});
