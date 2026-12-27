import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  dateTimeInMadrid,
  getMadridDateTime,
  getSolarMetrics,
  makeShadowCollection,
  type BuildingFeature
} from "../lib/solar";

describe("Europe/Madrid time handling", () => {
  it("uses summer time (UTC+2) when converting a wall-clock time", () => {
    assert.equal(dateTimeInMadrid("2026-07-01", "12:00").toISOString(), "2026-07-01T10:00:00.000Z");
  });

  it("uses winter time (UTC+1) when converting a wall-clock time", () => {
    assert.equal(dateTimeInMadrid("2026-12-01", "12:00").toISOString(), "2026-12-01T11:00:00.000Z");
  });

  it("formats the current instant in Madrid, not the machine timezone", () => {
    assert.deepEqual(getMadridDateTime(new Date("2026-07-01T10:00:00.000Z")), {
      date: "2026-07-01",
      time: "12:00"
    });
  });

  it("rejects malformed or impossible local date/time values", () => {
    assert.equal(Number.isNaN(dateTimeInMadrid("2026-02-30", "12:00").getTime()), true);
    assert.equal(Number.isNaN(dateTimeInMadrid("2026-07-01", "25:00").getTime()), true);
  });
});

describe("solar position and demo shadow model", () => {
  it("returns a daytime sun position for central Seville in summer", () => {
    const instant = dateTimeInMadrid("2026-06-21", "14:00");
    const result = getSolarMetrics(instant, 37.3886, -5.9915);
    assert.ok(result.elevation > 0);
    assert.ok(result.azimuth >= 0 && result.azimuth < 360);
    assert.ok(result.shadowBearing >= 0 && result.shadowBearing < 360);
  });

  it("returns no shadow features when the sun is below the horizon", () => {
    const instant = dateTimeInMadrid("2026-12-21", "23:00");
    const metrics = getSolarMetrics(instant, 37.3886, -5.9915);
    const shadows = makeShadowCollection([], metrics, 37.3886);
    assert.equal(shadows.features.length, 0);
  });

  it("creates an approximate shadow polygon for a daytime building", () => {
    const building: BuildingFeature = {
      type: "Feature",
      id: 1,
      properties: { height: 12 },
      geometry: {
        type: "Polygon",
        coordinates: [[
          [-5.9920, 37.3880],
          [-5.9919, 37.3880],
          [-5.9919, 37.3881],
          [-5.9920, 37.3881],
          [-5.9920, 37.3880]
        ]]
      }
    };
    const metrics = getSolarMetrics(dateTimeInMadrid("2026-06-21", "14:00"), 37.3886, -5.9915);
    const shadows = makeShadowCollection([building], metrics, 37.3886);
    assert.equal(shadows.features.length, 1);
    assert.equal(shadows.features[0].geometry.type, "Polygon");
    assert.ok(shadows.features[0].geometry.coordinates[0].length >= 4);
  });
});
