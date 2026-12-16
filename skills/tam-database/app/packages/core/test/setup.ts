// Every test file imports this first: the tests run against a made-up seller (fixtures/company.json), never the
// deployment's own clients/company.json, so they pass on a fresh install with the blank config template too.
import { readFileSync } from "node:fs";
import { setCompanyConfigForTest, type CompanyConfig } from "../src/tam/company";
import { setHubspotConfigForTest } from "../src/tam/hubspot";

export const TEST_COMPANY = JSON.parse(readFileSync(new URL("./fixtures/company.json", import.meta.url), "utf8")) as CompanyConfig;
setCompanyConfigForTest(TEST_COMPANY);
setHubspotConfigForTest({ schema: "hubspot_test", portal_id: "", signup_form_id: "", min_companies: 100, lifecycle_stages: {} } as never);
