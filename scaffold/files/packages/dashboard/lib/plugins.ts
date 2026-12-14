// Plugin nav registry — the dashboard's extension point.
//
// When a skill adds a dashboard page, it lives under app/<route>/ and gets
// one entry appended here.
// Disabled entries stay in the codebase but are hidden from nav.

export interface PluginNavEntry {
  key: string;
  label: string;
  href: string;
  group: string;
  enabled: boolean;
}

export const pluginNavEntries: PluginNavEntry[] = [
  // Example (added by the `seo` skill):
  // {
  //   key: "seo",
  //   label: "SEO",
  //   href: "/seo",
  //   group: "Channels",
  //   enabled: true,
  // },
];
