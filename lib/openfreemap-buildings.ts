export type OpenFreeMapBuildingMetrics = {
  height: number;
  minHeight: number;
};

/**
 * Validates OpenMapTiles/OpenFreeMap building height attributes.
 * Missing, hidden or implausible records are deliberately omitted instead of
 * being turned into arbitrary 9 m extrusions.
 */
export function getOpenFreeMapBuildingMetrics(
  properties: Record<string, unknown>
): OpenFreeMapBuildingMetrics | null {
  if (properties.hide_3d === true) return null;

  const height = Number(properties.render_height);
  const minHeight = Number(properties.render_min_height);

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
