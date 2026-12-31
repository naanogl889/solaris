export type TerraceExposure = "sun" | "shade" | "mixed" | "unknown";

const OUTDOOR_SEATING_VALUES = new Set([
  "yes", "terrace", "patio", "garden", "street", "sidewalk",
  "pedestrian_zone", "veranda", "parklet", "separate"
]);

/** OpenStreetMap uses outdoor_seating=* to indicate customer seating outside. */
export function hasOutdoorSeating(tags: Record<string, unknown>): boolean {
  const raw = tags.outdoor_seating;
  if (typeof raw !== "string") return false;
  const values = raw.toLowerCase().split(/[;,]/).map((value) => value.trim());
  if (values.includes("no")) return false;
  return values.some((value) => OUTDOOR_SEATING_VALUES.has(value));
}

/** A separately mapped seating polygon or node has a more precise location. */
export function isOutdoorSeatingArea(tags: Record<string, unknown>): boolean {
  return tags.leisure === "outdoor_seating";
}

/**
 * Classify the usable terrace area from the percentage of evaluated ground
 * samples blocked by buildings. Incomplete samples are excluded and reported
 * separately by the caller; a low coverage ratio must remain unknown.
 */
export function classifyTerraceExposure(
  shadedSamples: boolean[],
  totalSamples = shadedSamples.length,
  minimumCoverageRatio = 0.6
): { exposure: TerraceExposure; sunlitPercent: number | null; shadePercent: number | null } {
  if (!shadedSamples.length || !Number.isFinite(totalSamples) || totalSamples < shadedSamples.length ||
      !Number.isFinite(minimumCoverageRatio) || minimumCoverageRatio < 0 || minimumCoverageRatio > 1) {
    return { exposure: "unknown", sunlitPercent: null, shadePercent: null };
  }
  const shadePercent = shadedSamples.filter(Boolean).length / shadedSamples.length * 100;
  const sunlitPercent = 100 - shadePercent;
  if (shadedSamples.length / Math.max(1, totalSamples) < minimumCoverageRatio) {
    return { exposure: "unknown", sunlitPercent: null, shadePercent: null };
  }
  if (sunlitPercent >= 70) return { exposure: "sun", sunlitPercent, shadePercent };
  if (shadePercent >= 70) return { exposure: "shade", sunlitPercent, shadePercent };
  return { exposure: "mixed", sunlitPercent, shadePercent };
}
