import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  dateTimeInMadrid,
  formatClock,
  getMadridDateTime,
  getSolarMetrics,
  getSolarVisualState,
  makeShadowSweepCollection,
  isPointInBuildingShadow,
  isPointInsideBuildingFootprint,
  isPointInShadow,
  makeShadowCollection,
  createLocalBuildingShadowIndex,
  isLocalPointInsideBuildingFootprint,
  isLocalPointInBuildingShadow,
  type BuildingFeature,
  type SolarMetrics
} from "../lib/solar";

const SEVILLE = { latitude: 37.3886, longitude: -5.9915 };

const sampleBuilding: BuildingFeature = {
  type: "Feature",
  id: 1,
  properties: { height: 12, heightSource: "tag" },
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

  it("moves a nonexistent spring-forward clock time into the valid hour", () => {
    const shifted = dateTimeInMadrid("2026-03-29", "02:30");
    assert.equal(shifted.toISOString(), "2026-03-29T01:30:00.000Z");
    assert.equal(formatClock(shifted), "03:30");
  });

  it("keeps all solar events on the same Madrid civil day across the spring DST transition", () => {
    const before = getSolarMetrics(dateTimeInMadrid("2026-03-29", "01:00"), SEVILLE.latitude, SEVILLE.longitude);
    const after = getSolarMetrics(dateTimeInMadrid("2026-03-29", "12:00"), SEVILLE.latitude, SEVILLE.longitude);
    assert.equal(before.sunrise?.getTime(), after.sunrise?.getTime());
    assert.equal(before.solarNoon?.getTime(), after.solarNoon?.getTime());
    assert.equal(before.sunset?.getTime(), after.sunset?.getTime());
  });

  it("keeps all solar events on the same Madrid civil day across the autumn DST transition", () => {
    const before = getSolarMetrics(dateTimeInMadrid("2026-10-25", "01:00"), SEVILLE.latitude, SEVILLE.longitude);
    const after = getSolarMetrics(dateTimeInMadrid("2026-10-25", "04:00"), SEVILLE.latitude, SEVILLE.longitude);
    assert.equal(before.sunrise?.getTime(), after.sunrise?.getTime());
    assert.equal(before.solarNoon?.getTime(), after.solarNoon?.getTime());
    assert.equal(before.sunset?.getTime(), after.sunset?.getTime());
  });

  it("chooses the first occurrence of an ambiguous autumn clock time", () => {
    const repeated = dateTimeInMadrid("2026-10-25", "02:30");
    assert.equal(repeated.toISOString(), "2026-10-25T00:30:00.000Z");
    assert.equal(formatClock(repeated), "02:30");
  });

  it("rejects malformed or impossible local date/time values", () => {
    assert.equal(Number.isNaN(dateTimeInMadrid("2026-02-30", "12:00").getTime()), true);
    assert.equal(Number.isNaN(dateTimeInMadrid("2026-07-01", "25:00").getTime()), true);
  });
});

describe("solar position and shadow geometry", () => {
  it("returns degree-based solar coordinates in the correct compass quadrants", () => {
    const morning = getSolarMetrics(
      dateTimeInMadrid("2026-06-21", "10:00"),
      SEVILLE.latitude,
      SEVILLE.longitude
    );
    const afternoon = getSolarMetrics(
      dateTimeInMadrid("2026-06-21", "18:00"),
      SEVILLE.latitude,
      SEVILLE.longitude
    );
    const solarNoon = getSolarMetrics(
      dateTimeInMadrid("2026-06-21", "14:20"),
      SEVILLE.latitude,
      SEVILLE.longitude
    );

    for (const result of [morning, afternoon, solarNoon]) {
      assert.ok(result.elevation > -10 && result.elevation <= 90, "elevation must be degrees, not converted radians");
      assert.ok(result.azimuth >= 0 && result.azimuth < 360);
      assert.ok(result.shadowBearing >= 0 && result.shadowBearing < 360);
    }

    assert.ok(morning.azimuth > 60 && morning.azimuth < 180, "summer morning sun should be in the eastern half of the sky");
    assert.ok(afternoon.azimuth > 180 && afternoon.azimuth < 300, "summer afternoon sun should be in the western half of the sky");
    assert.ok(solarNoon.elevation > 70 && solarNoon.elevation < 80, "Seville's summer-solstice midday elevation should be about 76°");
    assert.ok(Math.min(solarNoon.shadowBearing, 360 - solarNoon.shadowBearing) < 15, "near solar noon, shadows should point approximately north");
  });

  it("matches expected solar-noon elevations at the summer solstice, equinox and winter solstice", () => {
    const cases = [
      { date: "2026-06-21", expectedElevation: 76.05 },
      { date: "2026-03-20", expectedElevation: 52.61 },
      { date: "2026-12-21", expectedElevation: 29.17 }
    ];
    for (const testCase of cases) {
      const noon = getSolarMetrics(
        dateTimeInMadrid(testCase.date, "12:00"),
        SEVILLE.latitude,
        SEVILLE.longitude
      );
      assert.ok(noon.solarNoon);
      const maximum = getSolarMetrics(noon.solarNoon, SEVILLE.latitude, SEVILLE.longitude);
      assert.ok(Math.abs(maximum.elevation - testCase.expectedElevation) < 0.5);
      assert.ok(Math.abs(maximum.azimuth - 180) < 1.5, "the Sun should transit due south at true solar noon in Seville");
    }
  });

  it("returns Madrid civil-day sunrise and sunset in both winter and summer", () => {
    const winter = getSolarMetrics(
      dateTimeInMadrid("2026-12-21", "12:00"),
      SEVILLE.latitude,
      SEVILLE.longitude
    );
    const summer = getSolarMetrics(
      dateTimeInMadrid("2026-06-21", "12:00"),
      SEVILLE.latitude,
      SEVILLE.longitude
    );

    assert.ok(winter.sunrise && winter.solarNoon && winter.sunset);
    assert.ok(summer.sunrise && summer.solarNoon && summer.sunset);
    assert.match(formatClock(winter.solarNoon), /^13:/, "winter solar noon belongs to Madrid civil time");
    assert.match(formatClock(summer.solarNoon), /^14:/, "summer solar noon includes daylight saving time");
    assert.match(formatClock(winter.sunrise), /^08:/);
    assert.match(formatClock(winter.sunset), /^(17|18):/);
    assert.match(formatClock(summer.sunrise), /^(06|07):/);
    assert.match(formatClock(summer.sunset), /^(21|22):/);
  });

  it("points the shadow exactly opposite the sun", () => {
    const metrics = getSolarMetrics(
      dateTimeInMadrid("2026-06-21", "10:00"),
      SEVILLE.latitude,
      SEVILLE.longitude
    );
    assert.ok(Math.abs(((metrics.shadowBearing - metrics.azimuth + 360) % 360) - 180) < 1e-9);
  });

  it("projects a 12 m eastward shadow eastwards by 12 m, not in an arbitrary direction", () => {
    const metrics: SolarMetrics = {
      elevation: 45,
      azimuth: 270,
      sunrise: null,
      solarNoon: null,
      sunset: null,
      shadowBearing: 90,
      maximumElevation: 76
    };
    const shadows = makeShadowCollection([sampleBuilding], metrics);
    assert.equal(shadows.features.length, 1);

    const shadowRing = shadows.features[0].geometry.coordinates[0];
    const latitude = 37.38805;
    const metresPerDegreeLng = 111320 * Math.cos(latitude * Math.PI / 180);
    const localX = (longitude: number) => (longitude + 5.9920) * metresPerDegreeLng;
    const shadowMinX = Math.min(...shadowRing.map((point) => localX(point[0])));
    const shadowMaxX = Math.max(...shadowRing.map((point) => localX(point[0])));
    const buildingMaxX = ( -5.9919 + 5.9920) * metresPerDegreeLng;

    assert.ok(Math.abs(shadowMinX) < 0.05, "shadow must start at the building's west edge");
    assert.ok(Math.abs((shadowMaxX - buildingMaxX) - 12) < 0.1, "45° elevation and 12 m height produce a 12 m shadow");
  });

  it("starts a raised building shadow at min_height rather than its ground footprint", () => {
    const raised: BuildingFeature = {
      ...sampleBuilding,
      properties: { height: 12, minHeight: 3, heightSource: "tag" }
    };
    const metrics: SolarMetrics = {
      elevation: 45, azimuth: 270, sunrise: null, solarNoon: null, sunset: null,
      shadowBearing: 90, maximumElevation: 76
    };
    const swept = makeShadowSweepCollection([raised], metrics);
    const points = swept.features.flatMap((feature) => feature.geometry.coordinates[0]);
    const latitude = 37.38805;
    const metresPerDegreeLng = 111320 * Math.cos(latitude * Math.PI / 180);
    const x = (longitude: number) => (longitude + 5.9920) * metresPerDegreeLng;
    const minX = Math.min(...points.map((point) => x(point[0])));
    const maxX = Math.max(...points.map((point) => x(point[0])));
    const buildingMinX = x(-5.9920);
    const buildingMaxX = x(-5.9919);
    assert.ok(Math.abs((minX - buildingMinX) - 3) < 0.1);
    assert.ok(Math.abs((maxX - buildingMaxX) - 12) < 0.1);
    assert.equal(swept.features[0].properties.minHeight, 3);
  });

  it("projects shadows in all four cardinal bearings without swapping east and north", () => {
    const latitude = 37.38805;
    const metresPerDegreeLng = 111320 * Math.cos(latitude * Math.PI / 180);
    const metresPerDegreeLat = 110574;
    const toLocal = (point: number[]) => [
      (point[0] + 5.9920) * metresPerDegreeLng,
      (point[1] - 37.3880) * metresPerDegreeLat
    ];

    const cases = [
      { bearing: 0, expected: "north" },
      { bearing: 90, expected: "east" },
      { bearing: 180, expected: "south" },
      { bearing: 270, expected: "west" }
    ] as const;

    for (const testCase of cases) {
      const metrics: SolarMetrics = {
        elevation: 45,
        azimuth: (testCase.bearing + 180) % 360,
        sunrise: null,
      solarNoon: null,
        sunset: null,
        shadowBearing: testCase.bearing,
        maximumElevation: 76
      };
      const shadows = makeShadowCollection([sampleBuilding], metrics);
      const points = shadows.features[0].geometry.coordinates[0].map(toLocal);
      const minX = Math.min(...points.map((point) => point[0]));
      const maxX = Math.max(...points.map((point) => point[0]));
      const minY = Math.min(...points.map((point) => point[1]));
      const maxY = Math.max(...points.map((point) => point[1]));
      const baseWidth = 0.0001 * metresPerDegreeLng;
      const baseHeight = 0.0001 * metresPerDegreeLat;

      if (testCase.expected === "north") {
        assert.ok(Math.abs(minY) < 0.1);
        assert.ok(Math.abs((maxY - baseHeight) - 12) < 0.1);
      } else if (testCase.expected === "east") {
        assert.ok(Math.abs(minX) < 0.1);
        assert.ok(Math.abs((maxX - baseWidth) - 12) < 0.1);
      } else if (testCase.expected === "south") {
        assert.ok(Math.abs(maxY - baseHeight) < 0.1);
        assert.ok(Math.abs(minY + 12) < 0.1);
      } else {
        assert.ok(Math.abs(maxX - baseWidth) < 0.1);
        assert.ok(Math.abs(minX + 12) < 0.1);
      }
    }
  });

  it("projects long low-angle shadows instead of clipping them at 250 metres", () => {
    const lowAngle: SolarMetrics = {
      elevation: 2.5,
      azimuth: 270,
      sunrise: null,
      solarNoon: null,
      sunset: null,
      shadowBearing: 90,
      maximumElevation: 76
    };
    const shadows = makeShadowCollection([sampleBuilding], lowAngle);
    assert.equal(shadows.features.length, 1);

    const ring = shadows.features[0].geometry.coordinates[0];
    const latitude = 37.38805;
    const metresPerDegreeLng = 111320 * Math.cos(latitude * Math.PI / 180);
    const maxX = Math.max(...ring.map((point) => (point[0] + 5.9920) * metresPerDegreeLng));
    const baseWidth = 0.0001 * metresPerDegreeLng;
    const expectedLength = 12 / Math.tan(2.5 * Math.PI / 180);

    assert.ok(maxX - baseWidth > 250, "the projected shadow must exceed the old 250 m hard cap");
    assert.ok(Math.abs((maxX - baseWidth) - expectedLength) < 1.5);
  });

  it("keeps night shadow-free but projects capped, long shadows while the Sun is just above the horizon", () => {
    const night = getSolarMetrics(
      dateTimeInMadrid("2026-12-21", "23:00"),
      SEVILLE.latitude,
      SEVILLE.longitude
    );
    assert.ok(night.elevation < 0);
    assert.equal(makeShadowCollection([sampleBuilding], night).features.length, 0);
    assert.equal(makeShadowSweepCollection([sampleBuilding], night).features.length, 0);

    const lowSun: SolarMetrics = {
      elevation: 1,
      azimuth: 90,
      sunrise: null,
      solarNoon: null,
      sunset: null,
      shadowBearing: 270,
      maximumElevation: 76
    };
    const lowSunShadows = makeShadowCollection([sampleBuilding], lowSun);
    const lowSunSweep = makeShadowSweepCollection([sampleBuilding], lowSun);
    assert.equal(lowSunShadows.features.length, 1);
    assert.ok(lowSunSweep.features.length > 0);

    const ring = lowSunShadows.features[0].geometry.coordinates[0];
    const latitude = 37.38805;
    const metresPerDegreeLng = 111320 * Math.cos(latitude * Math.PI / 180);
    const buildingRing = sampleBuilding.geometry.coordinates[0];
    const buildingMinX = Math.min(...buildingRing.map((point) => point[0]));
    const buildingMaxX = Math.max(...buildingRing.map((point) => point[0]));
    const shadowMinX = Math.min(...ring.map((point) => point[0]));
    const shadowMaxX = Math.max(...ring.map((point) => point[0]));
    const projectedDistance = lowSun.shadowBearing === 270
      ? buildingMinX - shadowMinX
      : shadowMaxX - buildingMaxX;
    assert.ok(projectedDistance * metresPerDegreeLng > 600, "a 12 m building at 1° should cast a shadow over 600 m");
    assert.ok(projectedDistance * metresPerDegreeLng <= 1800, "near-horizon shadows must respect the 1.8 km map safety limit");
  });

  it("places the Sun correctly on a true-north sky dome", () => {
    const east = getSolarVisualState({
      elevation: 0,
      azimuth: 90,
      sunrise: null,
      solarNoon: null,
      sunset: null,
      shadowBearing: 270,
      maximumElevation: 76
    });
    const west = getSolarVisualState({
      elevation: 0,
      azimuth: 270,
      sunrise: null,
      solarNoon: null,
      sunset: null,
      shadowBearing: 90,
      maximumElevation: 76
    });
    const zenith = getSolarVisualState({
      elevation: 90,
      azimuth: 180,
      sunrise: null,
      solarNoon: null,
      sunset: null,
      shadowBearing: 0,
      maximumElevation: 90
    });

    assert.ok(east.sunX > 80 && Math.abs(east.sunY - 50) < 1e-9, "east must be on the right horizon");
    assert.ok(west.sunX < 20 && Math.abs(west.sunY - 50) < 1e-9, "west must be on the left horizon");
    assert.ok(Math.abs(zenith.sunX - 50) < 1e-9 && Math.abs(zenith.sunY - 50) < 1e-9, "zenith must be at the centre");
    assert.equal(east.visible, false);
    assert.equal(zenith.visible, true);
  });

  it("increases daylight intensity with solar elevation and darkens at night", () => {
    const low = getSolarVisualState({
      elevation: 3,
      azimuth: 100,
      sunrise: null,
      solarNoon: null,
      sunset: null,
      shadowBearing: 280,
      maximumElevation: 70
    });
    const high = getSolarVisualState({
      elevation: 70,
      azimuth: 180,
      sunrise: null,
      solarNoon: null,
      sunset: null,
      shadowBearing: 0,
      maximumElevation: 70
    });
    const night = getSolarVisualState({
      elevation: -12,
      azimuth: 270,
      sunrise: null,
      solarNoon: null,
      sunset: null,
      shadowBearing: 90,
      maximumElevation: 30
    });

    const twilight = getSolarVisualState({
      elevation: -3,
      azimuth: 270,
      sunrise: null,
      solarNoon: null,
      sunset: null,
      shadowBearing: 90,
      maximumElevation: 30
    });

    assert.ok(high.intensity > low.intensity);
    assert.ok(high.darkness < low.darkness);
    assert.ok(high.sunlight > low.sunlight && low.sunlight > 0);
    assert.equal(night.intensity, 0);
    assert.equal(night.sunlight, 0);
    assert.ok(night.darkness >= 0.8, "astronomical night should be visibly dark");
    assert.equal(night.visible, false);
    assert.ok(twilight.darkness > 0.4 && twilight.darkness < night.darkness);
    assert.equal(twilight.sunlight, 0, "twilight below the horizon has no direct daylight wash");
  });

  it("keeps the summer noon Sun closer to zenith than the winter noon Sun", () => {
    const summerNoon = getSolarVisualState(getSolarMetrics(
      dateTimeInMadrid("2026-06-21", "14:20"),
      SEVILLE.latitude,
      SEVILLE.longitude
    ));
    const winterNoon = getSolarVisualState(getSolarMetrics(
      dateTimeInMadrid("2026-12-21", "13:20"),
      SEVILLE.latitude,
      SEVILLE.longitude
    ));

    assert.ok(summerNoon.skyRadius < winterNoon.skyRadius);
  });

  it("identifies clicks on building roofs instead of reporting ground sunlight", () => {
    assert.equal(isPointInsideBuildingFootprint(-5.99195, 37.38805, [sampleBuilding]), true);
    assert.equal(isPointInsideBuildingFootprint(-5.99400, 37.38805, [sampleBuilding]), false);
    assert.equal(isPointInsideBuildingFootprint(Number.NaN, 37.38805, [sampleBuilding]), false);
  });

  it("does not cast ground shadows from a raised structure when the ray passes underneath it", () => {
    const raisedBuilding: BuildingFeature = {
      type: "Feature",
      properties: { height: 8, minHeight: 3, heightSource: "tag" },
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
    const point = { lng: -5.99195, lat: 37.38805 };
    const lowSun: SolarMetrics = {
      elevation: 10, azimuth: 90, sunrise: null, solarNoon: null, sunset: null,
      shadowBearing: 270, maximumElevation: 76
    };
    const highSun: SolarMetrics = { ...lowSun, elevation: 45 };
    assert.equal(isPointInsideBuildingFootprint(point.lng, point.lat, [raisedBuilding]), false);
    assert.equal(isPointInBuildingShadow(point.lng, point.lat, [raisedBuilding], lowSun), false);
    assert.equal(isPointInBuildingShadow(point.lng, point.lat, [raisedBuilding], highSun), true);
  });

  it("uses the same 1.8 km safety cap for very low solar elevations", () => {
    const veryLowSun: SolarMetrics = {
      elevation: 0.1, azimuth: 90, sunrise: null, solarNoon: null, sunset: null,
      shadowBearing: 270, maximumElevation: 76
    };
    const tallBuilding: BuildingFeature = {
      ...sampleBuilding,
      properties: { height: 120, heightSource: "tag" }
    };
    const capped = makeShadowCollection([tallBuilding], veryLowSun);
    const ring = capped.features[0].geometry.coordinates[0];
    const latitude = 37.38805;
    const metresPerDegreeLng = 111320 * Math.cos(latitude * Math.PI / 180);
    const minX = Math.min(...ring.map((point) => point[0]));
    const maxX = Math.max(...ring.map((point) => point[0]));
    const buildingMinX = Math.min(...sampleBuilding.geometry.coordinates[0].map((point) => point[0]));
    const buildingMaxX = Math.max(...sampleBuilding.geometry.coordinates[0].map((point) => point[0]));
    const length = Math.max(
      (buildingMinX - minX) * metresPerDegreeLng,
      (maxX - buildingMaxX) * metresPerDegreeLng
    );
    assert.ok(length <= 1800.1);
  });

  it("applies the same 1.8 km cap to the swept shadow layer used by the map", () => {
    const tallBuilding: BuildingFeature = {
      ...sampleBuilding,
      properties: { height: 300, heightSource: "tag" }
    };
    const veryLowSun: SolarMetrics = {
      elevation: 0.1, azimuth: 90, sunrise: null, solarNoon: null, sunset: null,
      shadowBearing: 270, maximumElevation: 76
    };
    const swept = makeShadowSweepCollection([tallBuilding], veryLowSun);
    const points = swept.features.flatMap((feature) => feature.geometry.coordinates[0]);
    const metresPerDegreeLng = 111320 * Math.cos(37.38805 * Math.PI / 180);
    const buildingMinX = Math.min(...tallBuilding.geometry.coordinates[0].map((point) => point[0]));
    const shadowMinX = Math.min(...points.map((point) => point[0]));
    assert.ok((buildingMinX - shadowMinX) * metresPerDegreeLng <= 1800.1);
  });

  it("preprojects area buildings and ray-casts against the real vertical interval", () => {
    const originLng = -5.9920;
    const originLat = 37.3880;
    const metresPerDegreeLng = 111320 * Math.cos(originLat * Math.PI / 180);
    const metresPerDegreeLat = 110574;
    const local = (lng: number, lat: number) => [
      (lng - originLng) * metresPerDegreeLng,
      (lat - originLat) * metresPerDegreeLat
    ];
    const raised: BuildingFeature = {
      type: "Feature",
      properties: { height: 8, minHeight: 3, heightSource: "tag" },
      geometry: {
        type: "Polygon",
        coordinates: [[
          [-5.9920, 37.3880], [-5.9919, 37.3880], [-5.9919, 37.3881],
          [-5.9920, 37.3881], [-5.9920, 37.3880]
        ]]
      }
    };
    const index = createLocalBuildingShadowIndex([raised], originLng, originLat);
    const sample = local(-5.99195, 37.38805);
    const lowSun: SolarMetrics = {
      elevation: 10, azimuth: 90, sunrise: null, solarNoon: null, sunset: null,
      shadowBearing: 270, maximumElevation: 76
    };
    const highSun: SolarMetrics = { ...lowSun, elevation: 45 };
    assert.equal(isLocalPointInsideBuildingFootprint(sample[0], sample[1], index), false);
    assert.equal(isLocalPointInBuildingShadow(sample[0], sample[1], index, lowSun), false);
    assert.equal(isLocalPointInBuildingShadow(sample[0], sample[1], index, highSun), true);
  });

  it("ray-casts from a selected point towards the Sun and checks building height", () => {
    const morningSun: SolarMetrics = {
      elevation: 30,
      azimuth: 90,
      sunrise: null,
      solarNoon: null,
      sunset: null,
      shadowBearing: 270,
      maximumElevation: 76
    };

    // The sample building is about 9 m east of its western edge.
    // A point 18 m west is shaded by a 12 m building at 30° elevation;
    // a point 36 m west is beyond the building's shadow.
    assert.equal(isPointInBuildingShadow(-5.99220, 37.38805, [sampleBuilding], morningSun), true);
    assert.equal(isPointInBuildingShadow(-5.99240, 37.38805, [sampleBuilding], morningSun), false);

    const lowSun: SolarMetrics = { ...morningSun, elevation: 10 };
    assert.equal(isPointInBuildingShadow(-5.99240, 37.38805, [sampleBuilding], lowSun), true);
  });

  it("normalizes every swept shadow component to a valid GeoJSON exterior-ring winding", () => {
    const metrics: SolarMetrics = {
      elevation: 45,
      azimuth: 270,
      sunrise: null,
      solarNoon: null,
      sunset: null,
      shadowBearing: 90,
      maximumElevation: 76
    };
    const swept = makeShadowSweepCollection([sampleBuilding], metrics);

    assert.ok(swept.features.length >= 4, "a building should produce footprint, shifted cap and swept edges");
    for (const feature of swept.features) {
      const ring = feature.geometry.coordinates[0];
      assert.deepEqual(ring[0], ring[ring.length - 1], "every polygon ring must be closed");
      let twiceArea = 0;
      for (let i = 0; i < ring.length - 1; i++) {
        const next = i + 1;
        twiceArea += ring[i][0] * ring[next][1] - ring[next][0] * ring[i][1];
      }
      assert.ok(twiceArea > 1e-18, "degenerate rings must be skipped and every remaining exterior ring must be counter-clockwise");
    }
  });

  it("keeps concave courtyards open in the swept shadow mask", () => {
    const originLng = -5.9920;
    const originLat = 37.3880;
    const metresPerDegreeLng = 111320 * Math.cos(originLat * Math.PI / 180);
    const metresPerDegreeLat = 110574;
    const toLngLat = (east: number, north: number) => [
      originLng + east / metresPerDegreeLng,
      originLat + north / metresPerDegreeLat
    ];

    const concaveBuilding: BuildingFeature = {
      type: "Feature",
      id: 3,
      properties: { height: 15, heightSource: "tag" },
      geometry: {
        type: "Polygon",
        coordinates: [[
          toLngLat(0, 0),
          toLngLat(20, 0),
          toLngLat(20, 20),
          toLngLat(10, 20),
          toLngLat(10, 10),
          toLngLat(0, 10),
          toLngLat(0, 0)
        ]]
      }
    };
    const southShadow: SolarMetrics = {
      elevation: 35,
      azimuth: 0,
      sunrise: null,
      solarNoon: null,
      sunset: null,
      shadowBearing: 180,
      maximumElevation: 76
    };
    const mask = makeShadowSweepCollection([concaveBuilding], southShadow);
    const courtyard = toLngLat(5, 15);
    const sweptGround = toLngLat(5, -3);

    assert.equal(isPointInShadow(courtyard[0], courtyard[1], mask), false);
    assert.equal(isPointInShadow(sweptGround[0], sweptGround[1], mask), true);
  });

  it("does not cast a false shadow through a concave building notch", () => {
    const originLng = -5.9920;
    const originLat = 37.3880;
    const metresPerDegreeLng = 111320 * Math.cos(originLat * Math.PI / 180);
    const metresPerDegreeLat = 110574;
    const toLngLat = (east: number, north: number) => [
      originLng + east / metresPerDegreeLng,
      originLat + north / metresPerDegreeLat
    ];

    const concaveBuilding: BuildingFeature = {
      type: "Feature",
      id: 2,
      properties: { height: 15, heightSource: "tag" },
      geometry: {
        type: "Polygon",
        coordinates: [[
          toLngLat(0, 0),
          toLngLat(20, 0),
          toLngLat(20, 20),
          toLngLat(10, 20),
          toLngLat(10, 10),
          toLngLat(0, 10),
          toLngLat(0, 0)
        ]]
      }
    };
    const northSun: SolarMetrics = {
      elevation: 35,
      azimuth: 0,
      sunrise: null,
      solarNoon: null,
      sunset: null,
      shadowBearing: 180,
      maximumElevation: 76
    };

    // The point is inside the convex hull, but its northbound solar ray
    // passes through the real concave notch instead of a building footprint.
    const pointInNotch = toLngLat(5, 15);
    assert.equal(isPointInBuildingShadow(pointInNotch[0], pointInNotch[1], [concaveBuilding], northSun), false);
  });

  it("identifies a clicked map point inside and outside estimated shadows", () => {
    const metrics: SolarMetrics = {
      elevation: 45,
      azimuth: 270,
      sunrise: null,
      solarNoon: null,
      sunset: null,
      shadowBearing: 90,
      maximumElevation: 76
    };
    const shadows = makeShadowCollection([sampleBuilding], metrics);

    assert.equal(isPointInShadow(-5.99180, 37.38805, shadows), true, "point in the eastward shadow should be shaded");
    assert.equal(isPointInShadow(-5.99400, 37.38805, shadows), false, "point away from the building should remain sunlit");
    assert.equal(isPointInShadow(Number.NaN, 37.38805, shadows), false);
  });

  it("keeps local projected shadow coordinates valid and closed", () => {
    const metrics: SolarMetrics = {
      elevation: 35,
      azimuth: 210,
      sunrise: null,
      solarNoon: null,
      sunset: null,
      shadowBearing: 30,
      maximumElevation: 76
    };
    const shadows = makeShadowCollection([sampleBuilding], metrics);
    assert.equal(shadows.features.length, 1);

    const ring = shadows.features[0].geometry.coordinates[0];
    assert.deepEqual(ring[0], ring[ring.length - 1]);
    assert.ok(ring.every(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat)));
  });
});
