import * as SunCalc from "suncalc";

export type BuildingFeature = {
  type: "Feature";
  id?: number;
  properties: {
    height: number;
    heightSource?: "tag" | "levels" | "default";
    name?: string;
  };
  geometry: { type: "Polygon"; coordinates: number[][][] };
};

export type FeatureCollection = {
  type: "FeatureCollection";
  features: BuildingFeature[];
};

export type SolarMetrics = {
  /** Apparent solar elevation in degrees above the horizon. */
  elevation: number;
  /** Solar azimuth in degrees clockwise from true north (0=N, 90=E, 180=S, 270=W). */
  azimuth: number;
  sunrise: Date | null;
  sunset: Date | null;
  /** Ground-shadow bearing in degrees clockwise from true north. */
  shadowBearing: number;
  /** Maximum solar elevation at local solar noon for the selected date and location. */
  maximumElevation: number;
};

export const EMPTY_FEATURES: FeatureCollection = {
  type: "FeatureCollection",
  features: []
};

const MADRID_PARTS_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Madrid",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23"
});

function getParts(date: Date): Record<string, string> {
  return Object.fromEntries(
    MADRID_PARTS_FORMATTER.formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value])
  );
}

/** Offset of Europe/Madrid at this exact instant, in minutes east of UTC. */
function getMadridUtcOffsetMinutes(date: Date): number {
  const parts = getParts(date);
  const localClockAsUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute)
  );
  const utcMinute = Math.floor(date.getTime() / 60000) * 60000;
  return Math.round((localClockAsUtc - utcMinute) / 60000);
}

function normalizeBearing(degrees: number): number {
  return ((degrees % 360) + 360) % 360;
}

/**
 * SunCalc v2 returns altitude and azimuth in DEGREES (not radians).
 * Its azimuth is already compass-based: 0° north, 90° east, 180° south.
 */
export function getSolarMetrics(date: Date, latitude: number, longitude: number): SolarMetrics {
  if (
    !Number.isFinite(date.getTime()) ||
    !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
    !Number.isFinite(longitude) || longitude < -180 || longitude > 180
  ) {
    return {
      elevation: Number.NaN,
      azimuth: Number.NaN,
      sunrise: null,
      sunset: null,
      shadowBearing: Number.NaN,
      maximumElevation: Number.NaN
    };
  }

  const position = SunCalc.getPosition(date, latitude, longitude);
  // Pass the observer's actual Madrid UTC offset so sunrise/sunset belong to the
  // selected Madrid calendar day, regardless of the Vercel server timezone.
  const utcOffset = getMadridUtcOffsetMinutes(date);
  const times = SunCalc.getTimes(date, latitude, longitude, 0, utcOffset);

  const elevation = position.altitude;
  const azimuth = normalizeBearing(position.azimuth);
  const maximumElevation = SunCalc.getPosition(times.solarNoon, latitude, longitude).altitude;

  return {
    elevation,
    azimuth,
    sunrise: times.sunrise,
    sunset: times.sunset,
    shadowBearing: normalizeBearing(azimuth + 180),
    maximumElevation
  };
}

export type SolarVisualState = {
  /** Approximate direct-beam vertical intensity, normalized from 0 to 1. */
  intensity: number;
  /** Opacity for the map's dusk/night dimming layer. */
  darkness: number;
  /** Subtle warm tint near sunrise and sunset. */
  warmth: number;
  /** Sun position across the map viewport, as percentages. */
  sunX: number;
  sunY: number;
  /** The top of the date-specific apparent sun arc, as a percentage. */
  arcPeakY: number;
  visible: boolean;
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Converts the astronomical position into presentation values for the map.
 * Brightness uses sin(elevation) as a simple geometric daylight proxy; it does
 * not model cloud cover, terrain occlusion, or local building shadows.
 */
export function getSolarVisualState(metrics: SolarMetrics): SolarVisualState {
  const elevation = Number.isFinite(metrics.elevation) ? metrics.elevation : -90;
  const azimuth = Number.isFinite(metrics.azimuth) ? metrics.azimuth : 180;
  const maximumElevation = Number.isFinite(metrics.maximumElevation)
    ? clamp(metrics.maximumElevation, 8, 90)
    : 45;

  const elevationRadians = Math.max(0, elevation) * Math.PI / 180;
  const intensity = clamp(Math.sin(elevationRadians), 0, 1);
  const arcHeight = 30 + 22 * clamp(maximumElevation / 80, 0, 1);
  const arcPeakY = 77 - arcHeight;
  const elevationRatio = clamp(elevation / maximumElevation, 0, 1);

  return {
    intensity,
    darkness: 0.58 * (1 - intensity),
    warmth: elevation > 0 && elevation < 20 ? 0.18 * (1 - elevation / 20) : 0,
    sunX: 50 + 40 * Math.sin(azimuth * Math.PI / 180),
    sunY: 77 - elevationRatio * arcHeight,
    arcPeakY,
    visible: elevation > 0
  };
}

/** Monotone-chain convex hull in a local metric (metre) coordinate system. */
function convexHull(points: number[][]): number[][] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length <= 1) return sorted;

  const cross = (o: number[], a: number[], b: number[]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower: number[][] = [];
  for (const point of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop();
    lower.push(point);
  }

  const upper: number[][] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const point = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop();
    upper.push(point);
  }

  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);
  if (hull.length) hull.push([...hull[0]]);
  return hull;
}

/**
 * Approximate ground shadow for vertical buildings with flat roofs.
 * The footprint is swept away from the Sun by height / tan(solar elevation).
 * Coordinates are projected to local metres before constructing the hull;
 * the convex hull is conservative for concave footprints.
 */
export function makeShadowCollection(
  buildings: BuildingFeature[],
  metrics: SolarMetrics
): FeatureCollection {
  // Near/below the horizon, shadow lengths become unbounded and are not useful
  // at neighbourhood scale. Avoid drawing fictitious, enormous polygons.
  if (!Number.isFinite(metrics.elevation) || metrics.elevation <= 2 || !buildings.length) {
    return EMPTY_FEATURES;
  }

  const altitudeRad = metrics.elevation * Math.PI / 180;
  const bearingRad = metrics.shadowBearing * Math.PI / 180;
  const tangent = Math.tan(altitudeRad);
  if (!Number.isFinite(tangent) || tangent <= 0) return EMPTY_FEATURES;

  const result: BuildingFeature[] = [];

  for (const building of buildings) {
    const ring = building.geometry.coordinates[0];
    if (!ring || ring.length < 4) continue;

    const openRing = ring.slice(0, -1);
    if (openRing.length < 3 || openRing.some((point) =>
      !Number.isFinite(point[0]) || !Number.isFinite(point[1])
    )) continue;

    const originLng = openRing.reduce((sum, point) => sum + point[0], 0) / openRing.length;
    const originLat = openRing.reduce((sum, point) => sum + point[1], 0) / openRing.length;
    const metresPerDegreeLng = 111320 * Math.max(0.01, Math.cos(originLat * Math.PI / 180));
    const metresPerDegreeLat = 110574;

    const rawHeight = Number(building.properties.height);
    const height = Number.isFinite(rawHeight) && rawHeight > 0
      ? Math.min(rawHeight, 120)
      : 9;
    const shadowLength = Math.min(250, height / tangent);
    const east = Math.sin(bearingRad) * shadowLength;
    const north = Math.cos(bearingRad) * shadowLength;

    const footprintMeters = openRing.map((point) => [
      (point[0] - originLng) * metresPerDegreeLng,
      (point[1] - originLat) * metresPerDegreeLat
    ]);
    const sweptPoints = footprintMeters.concat(
      footprintMeters.map((point) => [point[0] + east, point[1] + north])
    );
    const hullMeters = convexHull(sweptPoints);
    if (hullMeters.length < 4) continue;

    const hullLngLat = hullMeters.map((point) => [
      originLng + point[0] / metresPerDegreeLng,
      originLat + point[1] / metresPerDegreeLat
    ]);

    result.push({
      type: "Feature",
      id: building.id,
      properties: { height, heightSource: building.properties.heightSource, name: building.properties.name },
      geometry: { type: "Polygon", coordinates: [hullLngLat] }
    });
  }

  return { type: "FeatureCollection", features: result };
}

export function getMadridDateTime(date: Date = new Date()): { date: string; time: string } {
  const parts = getParts(date);
  return {
    date: parts.year + "-" + parts.month + "-" + parts.day,
    time: parts.hour + ":" + parts.minute
  };
}

/**
 * Converts a wall-clock date/time in Europe/Madrid into a real UTC Date.
 * SOLARIS uses Europe/Madrid independently of the visitor's device timezone.
 * The selectable daylight window (06:00–22:00) avoids DST transition gaps.
 */
export function dateTimeInMadrid(dateValue: string, timeValue: string): Date {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateValue);
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(timeValue);
  if (!dateMatch || !timeMatch) return new Date(Number.NaN);

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const wallClockAsUtc = Date.UTC(year, month - 1, day, hour, minute);

  const check = new Date(wallClockAsUtc);
  if (
    check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day || hour > 23 || minute > 59
  ) return new Date(Number.NaN);

  const parts = getParts(new Date(wallClockAsUtc));
  const representedAsUtc = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour), Number(parts.minute)
  );
  const madridOffsetMs = representedAsUtc - wallClockAsUtc;
  return new Date(wallClockAsUtc - madridOffsetMs);
}

export function formatClock(date: Date | null): string {
  if (!date || !Number.isFinite(date.getTime())) return "—";
  return new Intl.DateTimeFormat("es-ES", {
    timeZone: "Europe/Madrid",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(date);
}
