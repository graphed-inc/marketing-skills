// SYNTHETIC FIXTURE — not a real company list. A generic account-list layout (30 columns) that exercises
// the importer's header aliases in fields.ts; every domain ends in .example and every company name starts
// with "Fixture".

export const TAM_HEADERS = [
  "Domain", "Company Name", "LinkedIn URL", "Segment", "Sub-segment", "Target Sub-segment", "Industry", "Platform",
  "Store Created Date", "Product Count", "Revenue Range", "Annual Revenue", "Employees", "City", "State", "Country",
  "Has Currency Selector", "Currencies", "Website Checked", "Has Pricing Page", "Has Signup CTA", "Has Demo CTA",
  "Has App Store Links", "New Leader (3 mo)", "Website Visit (12 mo)", "Store Less Than 3 Years", "Hit Any Signal",
  "Signals Hit", "Signal Type", "List Source",
];

type Row = Partial<Record<(typeof TAM_HEADERS)[number], string>>;

const SUBSEGMENTS = ["Pet", "Beauty & Personal Care", "Supplements & Nutrition", "Sports & Outdoors"];
const BANDS: [string, number][] = [["1M-5M", 3_000_000], ["5M-10M", 7_500_000], ["10M-25M", 15_000_000], ["25M-75M", 40_000_000]];

export function baseRows(n = 200): Row[] {
  const rows: Row[] = [];
  for (let i = 1; i <= n; i++) {
    const saas = i % 10 === 0;
    const [band, rev] = BANDS[i % BANDS.length];
    const year = 2016 + (i % 10); // 2016..2025
    rows.push({
      Domain: `fixture-${i}.example`,
      "Company Name": `Fixture Co ${i}`,
      "Hit Any Signal": i % 3 === 0 ? "TRUE" : "FALSE",
      "Signals Hit": i % 3 === 0 ? "New Leader (3 mo); Website Visit (12 mo)" : "",
      "Signal Type": i % 3 === 0 ? "Intent" : "",
      "New Leader (3 mo)": i % 3 === 0 ? "TRUE" : "FALSE",
      "Website Visit (12 mo)": i % 6 === 0 ? "TRUE" : "FALSE",
      "Target Sub-segment": i % 2 === 0 ? "TRUE" : "FALSE",
      "Store Less Than 3 Years": year >= 2024 ? "TRUE" : "FALSE",
      "LinkedIn URL": `https://www.linkedin.com/company/fixture-${i}`,
      Industry: saas ? "Computers & Electronics / Software" : i % 4 === 0 ? "Pets & Animals / Pet Food & Supplies" : "Beauty & Fitness / Face & Body Care",
      Segment: saas ? "SaaS" : "Ecommerce",
      "Sub-segment": saas ? "" : SUBSEGMENTS[i % SUBSEGMENTS.length],
      "Revenue Range": band,
      "Annual Revenue": String(rev + i),
      Employees: "11-50",
      City: "Testville",
      State: ["CA", "NY", "TX", "WA"][i % 4],
      Country: "United States",
      "Has Currency Selector": i % 5 === 0 ? "TRUE" : "FALSE",
      Currencies: i % 5 === 0 ? "USD, CAD, EUR" : "USD",
      "Website Checked": "2026-10-20",
      Platform: saas ? "" : ["Shopify", "WooCommerce", "Shopify", "BigCommerce"][i % 4],
      "Store Created Date": saas ? "" : `${year}-0${1 + (i % 9)}-15`,
      "Product Count": saas ? "" : String(20 + i),
      "Has Pricing Page": saas ? "TRUE" : "",
      "Has Signup CTA": saas ? "TRUE" : "",
      "Has Demo CTA": saas ? (i % 20 === 0 ? "TRUE" : "FALSE") : "",
      "Has App Store Links": saas ? "FALSE" : "",
      "List Source": saas ? "Fixture SaaS list" : "Fixture store list",
    });
  }
  // Edge cases
  rows.push({ ...rows[0], Domain: "https://www.FIXTURE-1.example/collections/all?ref=x" }); // same store, URL form → duplicate_in_file
  rows.push({ ...rows[0], Domain: "fixture-1.example." }); //                                     trailing dot → duplicate_in_file
  rows.push({ ...rows[1], Domain: "shop.fixture-2.example", "Company Name": "Fixture Co 2 Shop" }); // subdomain stays distinct
  rows.push({ ...rows[2], Domain: "fixture-hosted.myshopify.com", "Company Name": "Fixture Hosted" }); // hosted store
  rows.push({ ...rows[3], Domain: "", "Company Name": "Fixture No Domain", "LinkedIn URL": "https://www.linkedin.com/company/fixture-4" }); // review (+ linkedin hint)
  rows.push({ ...rows[4], Domain: "not a domain", "Company Name": "Fixture Bad Domain" }); //     review
  rows.push({ ...rows[5], Domain: "fixture-junkname.example", "Company Name": "Home" }); //       junk name skipped
  rows.push({ ...rows[6], Domain: "fixture-badrev.example", "Revenue Range": "1M-5M", "Annual Revenue": "90000000" }); // outside band
  rows.push({ ...rows[7], Domain: "fixture-badbool.example", "Has Currency Selector": "maybe" }); // unparseable bool kept raw only
  return rows;
}

export function toCsv(rows: Row[]): string {
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return [TAM_HEADERS.join(","), ...rows.map((r) => TAM_HEADERS.map((h) => esc(r[h] ?? "")).join(","))].join("\n") + "\n";
}
