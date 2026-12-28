export const OPENFREEMAP_STYLE_URL = "https://tiles.openfreemap.org/styles/positron";
export const OPENFREEMAP_VECTOR_SOURCE_ID = "openmaptiles";
export const OPENFREEMAP_2D_BUILDING_LAYER_ID = "building";
export const OPENFREEMAP_2D_BUILDING_MIN_ZOOM = 12;
export const OPENFREEMAP_2D_BUILDING_MAX_ZOOM = 14.5;
export const OPENFREEMAP_3D_BUILDING_MIN_ZOOM = 14.5;
export const OPENFREEMAP_3D_BUILDING_FULL_HEIGHT_ZOOM = 15.5;

export const OPENFREEMAP_BUILDING_LAYER = {
  id: "solaris-buildings-3d-live",
  type: "fill-extrusion",
  source: OPENFREEMAP_VECTOR_SOURCE_ID,
  "source-layer": "building",
  minzoom: OPENFREEMAP_3D_BUILDING_MIN_ZOOM,
  filter: [
    "all",
    ["!=", ["get", "hide_3d"], true],
    ["has", "render_height"],
    ["has", "render_min_height"],
    [">=", ["to-number", ["get", "render_height"]], 2],
    ["<=", ["to-number", ["get", "render_height"]], 300],
    [">=", ["to-number", ["get", "render_min_height"]], 0],
    ["<", ["to-number", ["get", "render_min_height"]], ["to-number", ["get", "render_height"]]]
  ],
  paint: {
    "fill-extrusion-color": ["coalesce", ["get", "colour"], "#d7d4cb"],
    "fill-extrusion-height": [
      "interpolate",
      ["linear"],
      ["zoom"],
      OPENFREEMAP_3D_BUILDING_MIN_ZOOM,
      0,
      OPENFREEMAP_3D_BUILDING_FULL_HEIGHT_ZOOM,
      ["to-number", ["get", "render_height"]]
    ],
    "fill-extrusion-base": [
      "interpolate",
      ["linear"],
      ["zoom"],
      OPENFREEMAP_3D_BUILDING_MIN_ZOOM,
      0,
      OPENFREEMAP_3D_BUILDING_FULL_HEIGHT_ZOOM,
      ["to-number", ["get", "render_min_height"]]
    ],
    "fill-extrusion-opacity": 0.94,
    "fill-extrusion-vertical-gradient": true,
    "fill-extrusion-ambient-occlusion-wall-intensity": 0.24
  }
};

export const DETAILED_OSM_BUILDING_LAYER = {
  id: "solaris-buildings-3d-detail",
  type: "fill-extrusion",
  source: "solaris-buildings",
  minzoom: OPENFREEMAP_3D_BUILDING_MIN_ZOOM,
  layout: {
    visibility: "none"
  },
  paint: {
    "fill-extrusion-color": [
      "match",
      ["get", "heightSource"],
      "tag", "#c5c2b9",
      "levels", "#d0cdc4",
      "#d9d6ce"
    ],
    "fill-extrusion-height": [
      "interpolate",
      ["linear"],
      ["zoom"],
      OPENFREEMAP_3D_BUILDING_MIN_ZOOM,
      ["coalesce", ["to-number", ["get", "minHeight"]], 0],
      OPENFREEMAP_3D_BUILDING_FULL_HEIGHT_ZOOM,
      ["to-number", ["get", "height"]]
    ],
    "fill-extrusion-base": [
      "interpolate",
      ["linear"],
      ["zoom"],
      OPENFREEMAP_3D_BUILDING_MIN_ZOOM,
      0,
      OPENFREEMAP_3D_BUILDING_FULL_HEIGHT_ZOOM,
      ["coalesce", ["to-number", ["get", "minHeight"]], 0]
    ],
    "fill-extrusion-opacity": 0.94,
    "fill-extrusion-vertical-gradient": true,
    "fill-extrusion-ambient-occlusion-wall-intensity": 0.24
  }
};

export type OpenFreeMapBuildingMetrics = {
  height: number;
  minHeight: number;
  heightSource: "vector";
};

function numericAttribute(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return Number.NaN;
}

/**
 * Validates OpenMapTiles/OpenFreeMap building height attributes.
 * Missing, hidden or implausible records are deliberately omitted instead of
 * being turned into arbitrary 9 m extrusions.
 */
export function getOpenFreeMapBuildingMetrics(
  properties: Record<string, unknown>
): OpenFreeMapBuildingMetrics | null {
  if (properties.hide_3d === true) return null;

  const height = numericAttribute(properties.render_height);
  const minHeight = numericAttribute(properties.render_min_height);

  if (
    !Number.isFinite(height) ||
    !Number.isFinite(minHeight) ||
    height < 2 ||
    height > 300 ||
    minHeight < 0 ||
    minHeight >= height
  ) {
    return null;
  }

  return { height, minHeight, heightSource: "vector" };
}
