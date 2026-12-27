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
  elevation: number;
  azimuth: number;
  sunrise: Date | null;
  sunset: Date | null;
  shadowBearing: number;
};

export const EMPTY_FEATURES: FeatureCollection = {
  type: "FeatureCollection",
  features: []
};

export function getSolarMetrics(date: Date, latitude: number, longitude: number): SolarMetrics {
  const position = SunCalc.getPosition(date, latitude, longitude);
  const times = SunCalc.getTimes(date, latitude, longitude);
  const elevation = position.altitude * 180 / Math.PI;
  const sunBearing = ((position.azimuth * 180 / Math.PI + 180) % 360 + 360) % 360;

  return {
    elevation,
    azimuth: sunBearing,
    sunrise: times.sunrise,
    sunset: times.sunset,
    shadowBearing: (sunBearing + 180) % 360
  };
}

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
 * Demo-only shadow polygons. They use estimated building heights and a planar
 * displacement; they are not a LiDAR ray-tracing result.
 */
export function makeShadowCollection(
  buildings: BuildingFeature[],
  metrics: SolarMetrics,
  latitude: number
): FeatureCollection {
  if (metrics.elevation <= 3 || !buildings.length) return EMPTY_FEATURES;

  const altitude = metrics.elevation * Math.PI / 180;
  const bearing = metrics.shadowBearing * Math.PI / 180;
  const cosLatitude = Math.max(0.2, Math.cos(latitude * Math.PI / 180));
  const result: BuildingFeature[] = [];

  for (const building of buildings) {
    const ring = building.geometry.coordinates[0];
    if (!ring || ring.length < 4) continue;

    const height = Math.max(3, building.properties.height || 9);
    const length = Math.min(220, height / Math.tan(altitude));
    const east = Math.sin(bearing) * length;
    const north = Math.cos(bearing) * length;
    const deltaLng = east / (111320 * cosLatitude);
    const deltaLat = north / 110540;

    const points = ring.map((point) => [point[0], point[1]]);
    for (const point of ring) points.push([point[0] + deltaLng, point[1] + deltaLat]);

    const hull = convexHull(points);
    if (hull.length < 4) continue;

    result.push({
      type: "Feature",
      id: building.id,
      properties: { height },
      geometry: { type: "Polygon", coordinates: [hull] }
    });
  }

  return { type: "FeatureCollection", features: result };
}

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
