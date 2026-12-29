import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyTerraceExposure,
  hasOutdoorSeating,
  isOutdoorSeatingArea
} from "../lib/terrace-search";

describe("terrace search helpers", () => {
  it("recognises common OpenStreetMap outdoor seating values", () => {
    for (const value of ["yes", "terrace", "patio", "garden", "street", "sidewalk", "separate"]) {
      assert.equal(hasOutdoorSeating({ outdoor_seating: value }), true, value);
    }
    assert.equal(hasOutdoorSeating({ outdoor_seating: "no" }), false);
    assert.equal(hasOutdoorSeating({ outdoor_seating: "indoor" }), false);
    assert.equal(hasOutdoorSeating({}), false);
  });

  it("recognises separately mapped outdoor seating areas", () => {
    assert.equal(isOutdoorSeatingArea({ leisure: "outdoor_seating" }), true);
    assert.equal(isOutdoorSeatingArea({ leisure: "park" }), false);
  });

  it("classifies a mostly sunny or shaded terrace", () => {
    assert.equal(classifyTerraceExposure([false, false, false]).exposure, "sun");
    assert.equal(classifyTerraceExposure([true, true, true]).exposure, "shade");
  });

  it("keeps split terraces as mixed rather than forcing a binary answer", () => {
    const result = classifyTerraceExposure([false, true, false, true]);
    assert.equal(result.exposure, "mixed");
    assert.equal(result.sunlitPercent, 50);
    assert.equal(result.shadePercent, 50);
  });

  it("returns unknown when no ground ray can be evaluated", () => {
    assert.equal(classifyTerraceExposure([]).exposure, "unknown");
  });
});
