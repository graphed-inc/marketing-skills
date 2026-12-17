import { location } from "../../inputs";

const names = [
  "United States",
  "United Kingdom",
  "Canada",
  "Australia",
  "Germany",
  "France",
  "Spain",
  "Netherlands",
  "Italy",
  "Mexico",
  "Brazil",
  "India",
  "New Zealand",
];
export const seoMarkets = [...location.values].map((value, index) => ({
  value,
  label: names[index] ?? String(value),
}));

export const seoLanguages = [
  { value: "en", label: "English" },
  { value: "es", label: "Spanish" },
  { value: "de", label: "German" },
  { value: "fr", label: "French" },
  { value: "nl", label: "Dutch" },
  { value: "it", label: "Italian" },
  { value: "pt", label: "Portuguese" },
];
