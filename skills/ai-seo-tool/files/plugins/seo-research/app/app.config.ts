import { seoSections } from "./utils/seo-sections";

export default defineAppConfig({
  graphed: {
    nav: seoSections.map(({ id, label, icon }) => ({
      label,
      icon,
      to: id === "overview" ? "/seo" : `/seo/${id}`,
    })),
  },
});
