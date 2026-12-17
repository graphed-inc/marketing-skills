import { expect, it } from "vitest";
import {
  highlightBrands,
  lines,
  mergePrompts,
  promptLines,
  readList,
  webUrl,
} from "../app/utils/ais-data.js";
import { prompt } from "../inputs.js";

it("keeps sourced metadata for unchanged prompts and assigns defaults to new lines", () => {
  const saved = prompt.parse({
    text: "Best coffee beans?",
    volume: 500,
    source: "keyword",
  });
  expect(lines(" A \r\n\n B  ")).toEqual(["A", "B"]);
  expect(
    promptLines([saved], "Best coffee beans?\nBest beans for cold brew?"),
  ).toEqual([saved, prompt.parse({ text: "Best beans for cold brew?" })]);
  expect(
    mergePrompts([saved], [prompt.parse({ text: "BEST  COFFEE BEANS?" })]),
  ).toEqual([saved]);
  expect(readList(prompt, JSON.stringify([saved]))).toEqual([saved]);
  expect(() => readList(prompt, "garbage")).toThrow("saved list is invalid");
});

it("matches whole brand names and punctuation without interpreting answer markup", () => {
  expect(
    highlightBrands(
      "<b>Northstar+</b> beats Copper Coffee, including copper coffee. Northstars",
      ["Northstar+"],
      ["Copper Coffee"],
    ),
  ).toEqual([
    { text: "<b>", tone: "" },
    { text: "Northstar+", tone: "brand" },
    { text: "</b> beats ", tone: "" },
    { text: "Copper Coffee", tone: "rival" },
    { text: ", including ", tone: "" },
    { text: "copper coffee", tone: "rival" },
    { text: ". Northstars", tone: "" },
  ]);
  expect(webUrl("https://coffee.example/a")).toBe("https://coffee.example/a");
  expect(webUrl("javascript:void(0)")).toBeUndefined();
  expect(webUrl("not a URL")).toBeUndefined();
});
