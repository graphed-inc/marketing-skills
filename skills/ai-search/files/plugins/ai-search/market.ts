export function cleanDomain(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[/?#].*$/, "")
    .replace(/\.$/, "");
}

export function matchesDomain(host: string, domain: string) {
  return host === domain || host.endsWith(`.${domain}`);
}
