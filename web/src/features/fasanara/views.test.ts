import { describe, expect, it } from "vitest";
import { COMPANIES } from "@/lib/companies";
import { FASANARA_VIEWS } from "./FasanaraPage";

describe("Fasanara views", () => {
  it("match the Companies list the sidebar and palette read", () => {
    const listed = COMPANIES.find((c) => c.id === "fasanara")!.views;
    expect(FASANARA_VIEWS.map((v) => [v.id, v.label])).toEqual(listed);
  });
});
