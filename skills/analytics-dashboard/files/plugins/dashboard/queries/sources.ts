import { query, type AppDatabase, type QueryTools } from "@graphed/cloud-sdk";
import { empty, type Settings } from "../inputs.js";
import { readSources } from "../source-catalog.js";

export default query(
  { input: empty },
  async (
    _,
    {
      db,
      tools,
      settings,
    }: {
      tools: Pick<QueryTools, "warehouse">;
      settings: Pick<Settings, "domain" | "domainSchemas">;
      db: AppDatabase;
    },
  ) => {
    const domain = settings.domain ?? null;
    try {
      const { sources, asOf, stale } = await readSources({ db, tools });
      const hostname = domain?.replaceAll(".", "_");
      const domainSchemas = new Set(settings.domainSchemas);
      const namedSchemas = hostname
        ? new Set([
            hostname,
            `ga4_${hostname}`,
            `gsc_${hostname}`,
            `search_${hostname}`,
          ])
        : new Set<string>();
      return {
        status: "ready" as const,
        domain,
        asOf,
        stale,
        sources: (sources ?? []).map((source) => ({
          ...source,
          matchesDomain:
            domain !== null &&
            (domainSchemas.has(source.schema) ||
              (namedSchemas.has(source.schema.toLowerCase()) &&
                (source.tables.includes("properties") ||
                  source.tables.includes("keyword_site_report_by_site")))),
        })),
      };
    } catch {
      return { status: "unavailable" as const, domain, sources: [] };
    }
  },
);
