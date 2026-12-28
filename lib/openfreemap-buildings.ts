export type OpenFreeMapBuildingMetrics = {
  height: number;
  minHeight: number;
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

  return { height, minHeight };
}
