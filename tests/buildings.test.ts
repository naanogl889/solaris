import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getOpenFreeMapBuildingMetrics } from "../lib/openfreemap-buildings";

describe("OpenFreeMap 3D building attributes", () => {
  it("accepts valid render heights and minimum heights", () => {
    assert.deepEqual(
      getOpenFreeMapBuildingMetrics({
        render_height: 18,
        render_min_height: 3,
        hide_3d: false
      }),
      { height: 18, minHeight: 3 }
    );
  });

  it("accepts numeric strings without inventing fallback values", () => {
    assert.deepEqual(
      getOpenFreeMapBuildingMetrics({
        render_height: "12",
        render_min_height: "0"
      }),
      { height: 12, minHeight: 0 }
    );
  });

  it("rejects missing or null heights instead of creating arbitrary 9 m blocks", () => {
    assert.equal(getOpenFreeMapBuildingMetrics({ render_min_height: 0 }), null);
    assert.equal(getOpenFreeMapBuildingMetrics({ render_height: null, render_min_height: 0 }), null);
    assert.equal(getOpenFreeMapBuildingMetrics({ render_height: 12 }), null);
    assert.equal(getOpenFreeMapBuildingMetrics({ render_height: 12, render_min_height: null }), null);
  });

  it("rejects outlines marked hide_3d", () => {
    assert.equal(
      getOpenFreeMapBuildingMetrics({
        render_height: 20,
        render_min_height: 0,
        hide_3d: true
      }),
      null
    );
  });

  it("rejects impossible, negative, inverted or implausible height ranges", () => {
    assert.equal(getOpenFreeMapBuildingMetrics({ render_height: 1, render_min_height: 0 }), null);
    assert.equal(getOpenFreeMapBuildingMetrics({ render_height: 301, render_min_height: 0 }), null);
    assert.equal(getOpenFreeMapBuildingMetrics({ render_height: 10, render_min_height: -1 }), null);
    assert.equal(getOpenFreeMapBuildingMetrics({ render_height: 10, render_min_height: 10 }), null);
    assert.equal(getOpenFreeMapBuildingMetrics({ render_height: 8, render_min_height: 12 }), null);
    assert.equal(getOpenFreeMapBuildingMetrics({ render_height: Number.NaN, render_min_height: 0 }), null);
  });
});
