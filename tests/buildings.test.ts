import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getOpenFreeMapBuildingMetrics,
  DETAILED_OSM_BUILDING_LAYER,
  OPENFREEMAP_BUILDING_LAYER,
  OPENFREEMAP_STYLE_URL,
  OPENFREEMAP_VECTOR_SOURCE_ID,
  OPENFREEMAP_2D_BUILDING_LAYER_ID,
  OPENFREEMAP_2D_BUILDING_MIN_ZOOM,
  OPENFREEMAP_2D_BUILDING_MAX_ZOOM,
  OPENFREEMAP_3D_BUILDING_MIN_ZOOM,
  OPENFREEMAP_3D_BUILDING_FULL_HEIGHT_ZOOM
} from "../lib/openfreemap-buildings";

describe("OpenFreeMap vector layer configuration", () => {
  it("uses the official OpenFreeMap Positron style", () => {
    assert.equal(OPENFREEMAP_STYLE_URL, "https://tiles.openfreemap.org/styles/positron");
  });

  it("hands off cleanly from Positron 2D buildings to 3D extrusions", () => {
    assert.equal(OPENFREEMAP_2D_BUILDING_LAYER_ID, "building");
    assert.equal(OPENFREEMAP_2D_BUILDING_MIN_ZOOM, 12);
    assert.equal(OPENFREEMAP_2D_BUILDING_MAX_ZOOM, 14.5);
    assert.equal(OPENFREEMAP_3D_BUILDING_MIN_ZOOM, 14.5);
    assert.equal(OPENFREEMAP_3D_BUILDING_FULL_HEIGHT_ZOOM, 15.5);
    assert.equal(OPENFREEMAP_BUILDING_LAYER.minzoom, OPENFREEMAP_2D_BUILDING_MAX_ZOOM);

    const height = OPENFREEMAP_BUILDING_LAYER.paint["fill-extrusion-height"];
    const base = OPENFREEMAP_BUILDING_LAYER.paint["fill-extrusion-base"];
    assert.equal(height[3], 14.5);
    assert.equal(height[4], 0);
    assert.equal(height[5], 15.5);
    assert.equal(base[3], 14.5);
    assert.equal(base[4], 0);
    assert.equal(base[5], 15.5);
  });

  it("keeps detailed OSM geometry hidden until it replaces the vector preview", () => {
    assert.equal(DETAILED_OSM_BUILDING_LAYER.id, "solaris-buildings-3d-detail");
    assert.equal(DETAILED_OSM_BUILDING_LAYER.type, "fill-extrusion");
    assert.equal(DETAILED_OSM_BUILDING_LAYER.source, "solaris-buildings");
    assert.equal(DETAILED_OSM_BUILDING_LAYER.layout.visibility, "none");
    assert.equal(DETAILED_OSM_BUILDING_LAYER.minzoom, OPENFREEMAP_3D_BUILDING_MIN_ZOOM);
  });

  it("ramps detailed OSM buildings from their raised base to their measured roof", () => {
    const height = DETAILED_OSM_BUILDING_LAYER.paint["fill-extrusion-height"];
    const base = DETAILED_OSM_BUILDING_LAYER.paint["fill-extrusion-base"];
    assert.equal(height[3], OPENFREEMAP_3D_BUILDING_MIN_ZOOM);
    assert.deepEqual(height[4], ["coalesce", ["to-number", ["get", "minHeight"]], 0]);
    assert.equal(height[5], OPENFREEMAP_3D_BUILDING_FULL_HEIGHT_ZOOM);
    assert.deepEqual(height[6], ["to-number", ["get", "height"]]);
    assert.equal(base[3], OPENFREEMAP_3D_BUILDING_MIN_ZOOM);
    assert.equal(base[4], 0);
    assert.equal(base[5], OPENFREEMAP_3D_BUILDING_FULL_HEIGHT_ZOOM);
    assert.deepEqual(base[6], ["coalesce", ["to-number", ["get", "minHeight"]], 0]);
  });

  it("uses the same OpenMapTiles source as the Positron basemap", () => {
    assert.equal(OPENFREEMAP_VECTOR_SOURCE_ID, "openmaptiles");
    assert.equal(OPENFREEMAP_BUILDING_LAYER.source, "openmaptiles");
    assert.equal(OPENFREEMAP_BUILDING_LAYER["source-layer"], "building");
    assert.equal(OPENFREEMAP_BUILDING_LAYER.type, "fill-extrusion");
  });

  it("filters hidden outlines and requires valid building height attributes", () => {
    const filter = JSON.stringify(OPENFREEMAP_BUILDING_LAYER.filter);
    assert.match(filter, /hide_3d/);
    assert.match(filter, /render_height/);
    assert.match(filter, /render_min_height/);
    assert.match(filter, /300/);
    assert.doesNotMatch(filter, /9/);
  });

  it("ramps extrusions from zero at zoom 14.5 to source height at zoom 15.5", () => {
    const height = JSON.stringify(OPENFREEMAP_BUILDING_LAYER.paint["fill-extrusion-height"]);
    const base = JSON.stringify(OPENFREEMAP_BUILDING_LAYER.paint["fill-extrusion-base"]);

    assert.match(height, /interpolate/);
    assert.match(height, /14\.5,0,15\.5/);
    assert.match(height, /render_height/);
    assert.match(base, /interpolate/);
    assert.match(base, /14\.5,0,15\.5/);
    assert.match(base, /render_min_height/);
  });

  it("uses a neutral base colour, vertical gradient and restrained ambient occlusion", () => {
    const paint = OPENFREEMAP_BUILDING_LAYER.paint;
    assert.equal(paint["fill-extrusion-opacity"], 1);
    assert.equal(paint["fill-extrusion-vertical-gradient"], true);
    assert.equal(paint["fill-extrusion-ambient-occlusion-wall-intensity"], 0.35);
    assert.equal(paint["fill-extrusion-color"][0], "coalesce");
    assert.equal(paint["fill-extrusion-roof-color"][0], "coalesce");
  });
});

describe("OpenFreeMap 3D building attributes", () => {
  it("accepts valid render heights and minimum heights", () => {
    assert.deepEqual(
      getOpenFreeMapBuildingMetrics({
        render_height: 18,
        render_min_height: 3,
        hide_3d: false
      }),
      { height: 18, minHeight: 3, heightSource: "vector" }
    );
  });

  it("accepts numeric strings without inventing fallback values", () => {
    assert.deepEqual(
      getOpenFreeMapBuildingMetrics({
        render_height: "12",
        render_min_height: "0"
      }),
      { height: 12, minHeight: 0, heightSource: "vector" }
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
