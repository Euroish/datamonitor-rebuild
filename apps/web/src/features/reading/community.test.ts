import { expect, it } from "vitest";
import { crossWindow, sparseDays } from "@contracts/community.examples";
import { coverage, withinDay } from "./community";

it("clips both UTC boundaries and distinguishes observed zero from a missing day", () => {
  const midnight = "2025-04-02T00:00:00.000Z";
  expect(withinDay(crossWindow, "2025-04-01")).toEqual({from: crossWindow.from, to: midnight});
  expect(withinDay(crossWindow, "2025-04-02")).toEqual({from: midnight, to: crossWindow.to});
  expect(coverage(crossWindow, sparseDays)).toEqual({last: "2025-04-01", partial: 1, missing: 1});
});
