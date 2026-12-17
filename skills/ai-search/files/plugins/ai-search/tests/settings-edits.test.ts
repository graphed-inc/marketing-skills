import { describe, expect, it } from "vitest";
import { keepAisEdits } from "../app/utils/ais-edits.js";

describe("settings refreshed while being edited", () => {
  const last = { name: "Northstar", limit: 10 };

  it("keeps an unsaved edit and takes the other saved fields", () => {
    expect(
      keepAisEdits({ name: "Northstar", limit: 37 }, last, {
        name: "Northstar Coffee",
        limit: 20,
      }),
    ).toEqual({ name: "Northstar Coffee", limit: 37 });
  });

  it("takes every saved field when nothing was edited", () => {
    const saved = { name: "Northstar Coffee", limit: 20 };
    expect(keepAisEdits({ ...last }, last, saved)).toEqual(saved);
  });
});
