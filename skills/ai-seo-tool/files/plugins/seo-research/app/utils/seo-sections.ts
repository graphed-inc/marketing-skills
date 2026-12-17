export const seoSections = [
  { id: "overview", label: "SEO overview", icon: "◈" },
  { id: "keywords", label: "Keywords & gap", icon: "⌕" },
  { id: "backlinks", label: "Backlinks & gap", icon: "↗" },
  { id: "serp", label: "SERP check", icon: "≡" },
  { id: "rankings", label: "Rank tracking", icon: "↕" },
  { id: "lists", label: "Keyword lists", icon: "☷" },
  { id: "audit", label: "Site audit", icon: "✓" },
  { id: "local", label: "Local grid", icon: "▦" },
  { id: "ga4", label: "GA4", icon: "▥" },
  { id: "report", label: "SEO report", icon: "▤" },
  { id: "usage", label: "Usage & runs", icon: "◷" },
  { id: "projects", label: "Projects", icon: "◇" },
] as const;

export type SeoSection = (typeof seoSections)[number]["id"];
