// AI Search and SEO Research can be installed separately. Both follow the
// same property rules, exercised together in the assembled App tests.
import { cleanDomain, matchesDomain } from "./market.js";

function propertyHost(site: string) {
  const host = site.startsWith("sc-domain:")
    ? site.slice("sc-domain:".length)
    : /^https?:\/\/([^/]+)(?:\/[^\s\\?#]*)?$/i.exec(site)?.[1];
  // Reject credentials, lookalike prefixes, invalid labels and non-web schemes.
  if (
    !host ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*\.?$/i.test(
      host,
    )
  )
    return "";
  return host.toLowerCase().replace(/\.$/, "");
}

export function matchesSite(domain: string, site: string) {
  const host = propertyHost(site);
  const project = cleanDomain(domain);
  return !!project && !!host && matchesDomain(host, project);
}

export function projectSite(domain: string, site: string | null = "auto") {
  return site && (site === "auto" || matchesSite(domain, site)) ? site : null;
}

export function preferredSearchConsoleSite<T extends { site: string }>(
  choices: T[],
  domain: string,
  override: string | null = "auto",
) {
  if (override !== "auto") {
    if (!projectSite(domain, override)) return;
    return choices.find(({ site }) => site === override);
  }
  const project = cleanDomain(domain);
  if (!project) return;
  // A narrower subdomain is an explicit choice. Auto keeps the exact host.
  const exact = choices.filter(({ site }) => {
    const host = propertyHost(site);
    return site.startsWith("sc-domain:")
      ? host === project
      : host.replace(/^www\./, "") === project;
  });
  return (
    exact.find(({ site }) => site.startsWith("sc-domain:")) ??
    exact.find(({ site }) => /^https?:\/\/[^/]+\/?$/i.test(site)) ??
    exact[0]
  );
}
