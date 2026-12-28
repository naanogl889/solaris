export type BuildingHeightSource = "tag" | "levels" | "default" | "vector";

export type BuildingHeightMetrics = {
  height: number;
  minHeight: number;
  heightSource: BuildingHeightSource;
};

export const DEFAULT_BUILDING_HEIGHT_METERS = 5;
export const MAX_BUILDING_HEIGHT_METERS = 300;
export const MAX_SHADOW_BUILDING_HEIGHT_METERS = 300;
export const MAX_MAP_SHADOW_DISTANCE_METERS = 1800;

/** Maximum up-sun fetch reach, consistent with the height and geometry caps. */
export function getShadowFetchReachMeters(solarElevationDegrees: number): number {
  if (!Number.isFinite(solarElevationDegrees) || solarElevationDegrees <= 0) return 100;
  const tangent = Math.tan(solarElevationDegrees * Math.PI / 180);
  if (!Number.isFinite(tangent) || tangent <= 0) return 100;
  return Math.min(
    MAX_MAP_SHADOW_DISTANCE_METERS,
    Math.max(100, MAX_SHADOW_BUILDING_HEIGHT_METERS / tangent)
  );
}
const METERS_PER_LEVEL = 3;

/**
 * Parses the OSM height convention (metres by default; ft/feet/inch suffixes
 * are supported). Invalid, compound and implausible values return null.
 */
export function parseOsmHeightMeters(value: unknown, minimumMeters = 0.5): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= minimumMeters && value <= MAX_BUILDING_HEIGHT_METERS
      ? value
      : null;
  }
  if (typeof value !== "string" || !value.trim()) return null;

  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[′’]/g, "'")
    .replace(/[″“”]/g, '"')
    .replace(/,/g, ".");

  // Feet-and-inches notation: 12'6", 12' 6", or 12'.
  const feetInches = normalized.match(/^(\d+(?:\.\d+)?)\s*'\s*(?:(\d+(?:\.\d+)?)\s*(?:"|in(?:ch(?:es)?)?))?$/);
  if (feetInches) {
    const feet = Number(feetInches[1]);
    const inches = feetInches[2] ? Number(feetInches[2]) : 0;
    const meters = feet * 0.3048 + inches * 0.0254;
    return Number.isFinite(meters) && meters >= minimumMeters && meters <= MAX_BUILDING_HEIGHT_METERS
      ? meters
      : null;
  }

  const match = normalized.match(/^([+-]?\d+(?:\.\d+)?)\s*(m|meter|meters|metre|metres|cm|centimeter|centimeters|centimetre|centimetres|mm|millimeter|millimeters|millimetre|millimetres|ft|foot|feet|in|inch|inches)?$/);
  if (!match) return null;

  const magnitude = Number(match[1]);
  const unit = match[2] || "m";
  const meters = unit === "ft" || unit === "foot" || unit === "feet"
    ? magnitude * 0.3048
    : unit === "in" || unit === "inch" || unit === "inches"
      ? magnitude * 0.0254
      : unit === "cm" || unit.startsWith("centimeter") || unit.startsWith("centimetre")
        ? magnitude * 0.01
        : unit === "mm" || unit.startsWith("millimeter") || unit.startsWith("millimetre")
          ? magnitude * 0.001
          : magnitude;

  return Number.isFinite(meters) && meters >= minimumMeters && meters <= MAX_BUILDING_HEIGHT_METERS
    ? meters
    : null;
}

function parseIntegerLevel(value: unknown, maximum: number): number | null {
  const numeric = typeof value === "number"
    ? value
    : typeof value === "string" && /^\d+$/.test(value.trim())
      ? Number(value.trim())
      : Number.NaN;
  return Number.isInteger(numeric) && numeric >= 0 && numeric <= maximum ? numeric : null;
}

/**
 * Resolves OSM building height and raised base consistently for both the
 * visible 3D extrusion and the ground-shadow model. OSM documents 3 m as a
 * typical level estimate; fractional building:levels values are rejected.
 */
export function parseOsmBuildingHeights(tags: Record<string, unknown>): BuildingHeightMetrics {
  const explicitHeight = parseOsmHeightMeters(tags.height);
  const levels = parseIntegerLevel(tags["building:levels"], 100);
  const roofHeight = parseOsmHeightMeters(tags["roof:height"]);
  const roofLevels = parseIntegerLevel(tags["roof:levels"], 10);

  let height: number;
  let heightSource: BuildingHeightSource;
  if (explicitHeight !== null) {
    height = explicitHeight;
    heightSource = "tag";
  } else if (levels !== null && levels > 0) {
    height = levels * METERS_PER_LEVEL +
      (roofHeight ?? (roofLevels ? roofLevels * METERS_PER_LEVEL : 0));
    heightSource = "levels";
  } else {
    height = DEFAULT_BUILDING_HEIGHT_METERS;
    heightSource = "default";
  }

  const explicitMinHeight = parseOsmHeightMeters(tags.min_height, 0);
  const buildingMinLevel = parseIntegerLevel(tags["building:min_level"], 100);
  const minHeight = Math.min(
    height - 0.1,
    Math.max(0, explicitMinHeight ?? (buildingMinLevel !== null ? buildingMinLevel * METERS_PER_LEVEL : 0))
  );

  return { height, minHeight, heightSource };
}
