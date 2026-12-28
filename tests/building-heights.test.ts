import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_BUILDING_HEIGHT_METERS,
  MAX_MAP_SHADOW_DISTANCE_METERS,
  MAX_SHADOW_BUILDING_HEIGHT_METERS,
  getShadowFetchReachMeters,
  parseOsmBuildingHeights,
  parseOsmHeightMeters
} from "../lib/building-heights";

describe("OSM building height parsing", () => {
  it("reads metres with and without a unit suffix", () => {
    assert.equal(parseOsmHeightMeters("12"), 12);
    assert.equal(parseOsmHeightMeters("12 m"), 12);
    assert.equal(parseOsmHeightMeters("12,5 m"), 12.5);
    assert.equal(parseOsmHeightMeters(18), 18);
  });

  it("converts feet and inches to metres instead of treating them as metres", () => {
    assert.ok(Math.abs((parseOsmHeightMeters("30 ft") ?? 0) - 9.144) < 1e-9);
    assert.ok(Math.abs((parseOsmHeightMeters("12'6\"") ?? 0) - 3.81) < 1e-9);
    assert.ok(Math.abs((parseOsmHeightMeters("12' 6\"") ?? 0) - 3.81) < 1e-9);
    assert.ok(Math.abs((parseOsmHeightMeters("12'") ?? 0) - 3.6576) < 1e-9);
    assert.equal(parseOsmHeightMeters("20 cm", 0), 0.2);
    assert.equal(parseOsmHeightMeters("250 mm", 0), 0.25);
  });

  it("rejects malformed, compound and implausible values instead of parsing a numeric prefix", () => {
    assert.equal(parseOsmHeightMeters("12;18"), null);
    assert.equal(parseOsmHeightMeters("12 meters approx"), null);
    assert.equal(parseOsmHeightMeters("9999"), null);
    assert.equal(parseOsmHeightMeters("0"), null);
    assert.equal(parseOsmHeightMeters("-5 m"), null);
  });

  it("uses explicit height first, then whole levels at three metres per floor", () => {
    const explicit = parseOsmBuildingHeights({ height: "12 ft", "building:levels": "5" });
    assert.ok(Math.abs(explicit.height - 3.6576) < 1e-10);
    assert.equal(explicit.minHeight, 0);
    assert.equal(explicit.heightSource, "tag");
    assert.deepEqual(parseOsmBuildingHeights({ "building:levels": "4" }), {
      height: 12, minHeight: 0, heightSource: "levels"
    });
    assert.deepEqual(parseOsmBuildingHeights({ "building:levels": "4", "roof:height": "2 m" }), {
      height: 14, minHeight: 0, heightSource: "levels"
    });
  });

  it("rejects fractional levels and uses a conservative type-aware fallback", () => {
    assert.deepEqual(parseOsmBuildingHeights({ building: "garage" }), {
      height: 3, minHeight: 0, heightSource: "default"
    });
    assert.deepEqual(parseOsmBuildingHeights({ building: "house" }), {
      height: 4, minHeight: 0, heightSource: "default"
    });
    assert.deepEqual(parseOsmBuildingHeights({ building: "warehouse" }), {
      height: 6, minHeight: 0, heightSource: "default"
    });
    assert.deepEqual(parseOsmBuildingHeights({ building: "yes" }), {
      height: DEFAULT_BUILDING_HEIGHT_METERS,
      minHeight: 0,
      heightSource: "default"
    });
    assert.deepEqual(parseOsmBuildingHeights({ "building:levels": "1.5" }), {
      height: DEFAULT_BUILDING_HEIGHT_METERS,
      minHeight: 0,
      heightSource: "default"
    });
  });

  it("rejects implausible roof additions and caps combined building height", () => {
    assert.equal(parseOsmHeightMeters("31 m", 0.5, 30), null);
    assert.deepEqual(parseOsmBuildingHeights({
      building: "house", "building:levels": "2", "roof:height": "250 m"
    }), {
      height: 6, minHeight: 0, heightSource: "levels"
    });
    assert.deepEqual(parseOsmBuildingHeights({
      "building:levels": "100", "roof:height": "30 m"
    }), {
      height: 300, minHeight: 0, heightSource: "levels"
    });
  });

  it("downgrades extreme explicit-height conflicts with floor count but preserves landmark heights", () => {
    assert.deepEqual(parseOsmBuildingHeights({
      building: "apartments", height: "90 m", "building:levels": "3"
    }), {
      height: 9, minHeight: 0, heightSource: "levels"
    });
    assert.deepEqual(parseOsmBuildingHeights({
      building: "church", height: "60 m", "building:levels": "1"
    }), {
      height: 60, minHeight: 0, heightSource: "tag"
    });
    assert.deepEqual(parseOsmBuildingHeights({
      building: "apartments", height: "120 m", "building:levels": "30"
    }), {
      height: 120, minHeight: 0, heightSource: "tag"
    });
  });

  it("preserves sub-half-metre min_height values rather than treating raised structures as ground-level", () => {
    const parsed = parseOsmBuildingHeights({ height: "8 m", min_height: "20 cm" });
    assert.ok(Math.abs(parsed.minHeight - 0.2) < 1e-10);
    assert.equal(parseOsmHeightMeters("0"), null, "ordinary building height keeps its 0.5 m validity floor");
  });

  it("models elevated structures with a base height", () => {
    assert.deepEqual(parseOsmBuildingHeights({ height: "12 m", min_height: "3 m" }), {
      height: 12, minHeight: 3, heightSource: "tag"
    });
    assert.deepEqual(parseOsmBuildingHeights({ "building:levels": "4", "building:min_level": "2" }), {
      height: 12, minHeight: 6, heightSource: "levels"
    });
  });

  it("keeps the shadow height and map reach limits consistent", () => {
    assert.equal(MAX_SHADOW_BUILDING_HEIGHT_METERS, 300);
    assert.equal(MAX_MAP_SHADOW_DISTANCE_METERS, 1800);
    assert.equal(getShadowFetchReachMeters(0), 100);
    assert.equal(getShadowFetchReachMeters(-2), 100);
    assert.equal(getShadowFetchReachMeters(Number.NaN), 100);
    assert.equal(getShadowFetchReachMeters(1), 1800);
    assert.ok(Math.abs(getShadowFetchReachMeters(20) - (300 / Math.tan(20 * Math.PI / 180))) < 1e-9);
    assert.equal(getShadowFetchReachMeters(90), 100);
  });
});
