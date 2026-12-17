import { defineNuxtConfig } from "nuxt/config";

export default defineNuxtConfig({
  extends: ["@graphed/ui"],
  modules: ["@graphed/nuxt"],
  compatibilityDate: "2026-11-01",
  devtools: { enabled: false },
  app: {
    head: { title: "__PROJECT_NAME__", htmlAttrs: { lang: "en" } },
  },
});
