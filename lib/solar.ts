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
  /** True solar noon for the selected Madrid civil date. */
  solarNoon: Date | null;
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
      solarNoon: null,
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
    solarNoon: times.solarNoon,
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
  /** Warm daylight wash over sunlit surfaces on the map. */
  sunlight: number;
  /** Subtle warm tint near sunrise and sunset. */
  warmth: number;
  /** Sun position on a true-north sky dome, as percentages. */
  sunX: number;
  sunY: number;
  /** Radial distance of the Sun from the zenith, in percent of the sky-dome radius. */
  skyRadius: number;
  visible: boolean;
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Converts solar elevation into an intentionally legible map lighting state:
 * direct daylight gets a restrained warm wash, twilight dims progressively,
 * and astronomical night becomes distinctly dark. Building shadows themselves
 * are drawn from their geographic footprints in the map layer.
 */
export function getSolarVisualState(metrics: SolarMetrics): SolarVisualState {
  const elevation = Number.isFinite(metrics.elevation) ? metrics.elevation : -90;
  const azimuth = Number.isFinite(metrics.azimuth) ? metrics.azimuth : 180;
  const elevationRadians = clamp(elevation, 0, 90) * Math.PI / 180;
  const azimuthRadians = azimuth * Math.PI / 180;

  const intensity = clamp(Math.sin(elevationRadians), 0, 1);
  const darkness = elevation >= 8
    ? 0.015
    : elevation > 0
      ? 0.42 * (1 - elevation / 8)
      : elevation > -6
        ? 0.42 + ((-elevation) / 6) * 0.23
        : elevation > -12
          ? 0.65 + (((-elevation) - 6) / 6) * 0.18
          : 0.83;
  const sunlight = elevation > 0 ? 0.08 + 0.16 * intensity : 0;
  const warmth = elevation > 0 && elevation < 18
    ? 0.16 * (1 - elevation / 18)
    : 0;

  const skyRadius = 39 * Math.cos(elevationRadians);
  const sunX = 50 + skyRadius * Math.sin(azimuthRadians);
  const sunY = 50 - skyRadius * Math.cos(azimuthRadians);

  return {
    intensity,
    darkness,
    sunlight,
    warmth,
    sunX,
    sunY,
    skyRadius,
    visible: elevation > 0
  };
}

/** Ray-casting point-in-ring test for longitude/latitude coordinates. */
function pointInRing(lng: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const crosses = (yi > lat) !== (yj > lat);
    if (crosses) {
      const intersectionLng = ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
      if (lng < intersectionLng) inside = !inside;
    }
  }
  return inside;
}

/**
 * Tests whether a map point falls inside any projected building-shadow
 * polygon. Results inherit the shadow model's limits: OSM footprints,
 * estimated heights and convex-hull geometry.
 */
export function isPointInShadow(
  lng: number,
  lat: number,
  shadows: FeatureCollection
): boolean {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return false;
  return shadows.features.some((feature) => {
    const ring = feature.geometry.coordinates[0];
    return Array.isArray(ring) && ring.length >= 4 && pointInRing(lng, lat, ring);
  });
}

/**
 * Checks whether a selected map coordinate lies inside an OSM building
 * footprint. Such a point is not a ground-level terrace/seat and should not
 * be labelled as sunlit or shaded ground.
 */
export function isPointInsideBuildingFootprint(
  lng: number,
  lat: number,
  buildings: BuildingFeature[]
): boolean {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return false;
  return buildings.some((building) => {
    const ring = building.geometry.coordinates[0];
    return Array.isArray(ring) && ring.length >= 4 && pointInRing(lng, lat, ring);
  });
}

/**
 * Direct-ray visibility test for a ground point against vertical building
 * prisms. The ray is cast from the point towards the Sun in a local east/north
 * metric plane. A building blocks the Sun when the ray reaches its footprint
 * below the building roof height.
 *
 * This avoids the convex-hull overestimate used for the map overlay and works
 * for concave OSM footprints. It still assumes flat ground and vertical walls,
 * and is only as reliable as each footprint and height value.
 */
export function isPointInBuildingShadow(
  lng: number,
  lat: number,
  buildings: BuildingFeature[],
  metrics: SolarMetrics,
  maxDistanceMeters = 5000
): boolean {
  if (
    !Number.isFinite(lng) || !Number.isFinite(lat) ||
    !Number.isFinite(metrics.elevation) || metrics.elevation <= 0 ||
    !Number.isFinite(metrics.azimuth) || !buildings.length
  ) return false;

  const latitudeRadians = lat * Math.PI / 180;
  const metresPerDegreeLng = 111320 * Math.max(0.01, Math.cos(latitudeRadians));
  const metresPerDegreeLat = 110574;
  const azimuthRadians = metrics.azimuth * Math.PI / 180;
  const directionEast = Math.sin(azimuthRadians);
  const directionNorth = Math.cos(azimuthRadians);
  const tangent = Math.tan(metrics.elevation * Math.PI / 180);
  if (!Number.isFinite(tangent) || tangent <= 0) return false;

  const cross = (ax: number, ay: number, bx: number, by: number) => ax * by - ay * bx;

  for (const building of buildings) {
    const ring = building.geometry.coordinates[0];
    if (!ring || ring.length < 4) continue;

    if (pointInRing(lng, lat, ring)) return true;

    const rawHeight = Number(building.properties.height);
    const height = Number.isFinite(rawHeight) && rawHeight > 0
      ? Math.min(rawHeight, 120)
      : 9;

    for (let i = 0; i < ring.length - 1; i++) {
      const firstLng = ring[i][0];
      const firstLat = ring[i][1];
      const secondLng = ring[i + 1][0];
      const secondLat = ring[i + 1][1];

      // Work in a local tangent plane centred on the queried point.
      const ax = (firstLng - lng) * metresPerDegreeLng;
      const ay = (firstLat - lat) * metresPerDegreeLat;
      const bx = (secondLng - firstLng) * metresPerDegreeLng;
      const by = (secondLat - firstLat) * metresPerDegreeLat;

      const denominator = cross(directionEast, directionNorth, bx, by);
      if (Math.abs(denominator) < 1e-9) continue;

      const distance = cross(ax, ay, bx, by) / denominator;
      const segmentRatio = cross(ax, ay, directionEast, directionNorth) / denominator;
      if (
        distance <= 0.05 || distance > maxDistanceMeters ||
        segmentRatio < -1e-8 || segmentRatio > 1 + 1e-8
      ) continue;

      const rayHeightAtBuilding = distance * tangent;
      if (height + 0.15 >= rayHeightAtBuilding) return true;
    }
  }

  return false;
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
/**
 * Returns a closed GeoJSON exterior ring in the right-hand-rule orientation.
 * Separate swept shadow components must all keep the same winding; otherwise
 * vector-tile polygon classification can mistake some components for holes.
 */
function closeCounterClockwiseRing(points: number[][]): number[][] {
  const ring = points.map((point) => [...point]);
  if (
    ring.length > 1 &&
    ring[0][0] === ring[ring.length - 1][0] &&
    ring[0][1] === ring[ring.length - 1][1]
  ) {
    ring.pop();
  }
  if (ring.length < 3) return [];

  let twiceArea = 0;
  for (let i = 0; i < ring.length; i++) {
    const next = (i + 1) % ring.length;
    twiceArea += ring[i][0] * ring[next][1] - ring[next][0] * ring[i][1];
  }
  if (Math.abs(twiceArea) < 1e-18) return [];
  if (twiceArea < 0) ring.reverse();

  ring.push([...ring[0]]);
  return ring;
}

/**
 * Builds a concavity-preserving swept shadow mask. Each polygon is one
 * component of the Minkowski sum of a building footprint and the horizontal
 * shadow segment: the original cap, translated cap, and one swept quad for
 * every footprint edge. Consumers should composite these opaque components
 * as a union (for example, into a raster mask) rather than alpha-stacking them.
 */
export function makeShadowSweepCollection(
  buildings: BuildingFeature[],
  metrics: SolarMetrics,
  maxShadowLength = 5000
): FeatureCollection {
  if (!Number.isFinite(metrics.elevation) || metrics.elevation <= 0 || !buildings.length) {
    return EMPTY_FEATURES;
  }

  const altitude = metrics.elevation * Math.PI / 180;
  const tangent = Math.tan(altitude);
  if (!Number.isFinite(tangent) || tangent <= 0) return EMPTY_FEATURES;

  const bearing = metrics.shadowBearing * Math.PI / 180;
  const result: BuildingFeature[] = [];

  for (const building of buildings) {
    const ring = building.geometry.coordinates[0];
    if (!ring || ring.length < 4) continue;

    const footprint = ring.slice(0, -1);
    if (footprint.length < 3 || footprint.some((point) =>
      !Number.isFinite(point[0]) || !Number.isFinite(point[1])
    )) continue;

    const originLng = footprint.reduce((sum, point) => sum + point[0], 0) / footprint.length;
    const originLat = footprint.reduce((sum, point) => sum + point[1], 0) / footprint.length;
    const metresPerDegreeLng = 111320 * Math.max(0.01, Math.cos(originLat * Math.PI / 180));
    const metresPerDegreeLat = 110574;

    const rawHeight = Number(building.properties.height);
    const buildingHeight = Number.isFinite(rawHeight) && rawHeight > 0
      ? Math.min(rawHeight, 120)
      : 9;
    const shadowLength = Math.min(Math.max(100, maxShadowLength), buildingHeight / tangent);
    const east = Math.sin(bearing) * shadowLength;
    const north = Math.cos(bearing) * shadowLength;
    const deltaLng = east / metresPerDegreeLng;
    const deltaLat = north / metresPerDegreeLat;

    const shifted = footprint.map((point) => [point[0] + deltaLng, point[1] + deltaLat]);
    const polygons: number[][][] = [
      footprint.map((point) => [...point]),
      shifted.map((point) => [...point])
    ];

    for (let i = 0; i < footprint.length; i++) {
      const next = (i + 1) % footprint.length;
      polygons.push([
        [...footprint[i]],
        [...footprint[next]],
        [...shifted[next]],
        [...shifted[i]]
      ]);
    }

    for (const polygon of polygons) {
      if (polygon.length < 3) continue;
      const closed = closeCounterClockwiseRing(polygon);
      if (closed.length < 4) continue;
      result.push({
        type: "Feature",
        properties: {
          height: buildingHeight,
          heightSource: building.properties.heightSource,
          name: building.properties.name
        },
        geometry: { type: "Polygon", coordinates: [closed] }
      });
    }
  }

  return result.length ? { type: "FeatureCollection", features: result } : EMPTY_FEATURES;
}

export function makeShadowCollection(
  buildings: BuildingFeature[],
  metrics: SolarMetrics,
  maxShadowLength = 5000
): FeatureCollection {
  // Near/below the horizon, shadow lengths become unbounded and are not useful
  // at neighbourhood scale. Avoid drawing fictitious, enormous polygons.
  if (!Number.isFinite(metrics.elevation) || metrics.elevation <= 0 || !buildings.length) {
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
    // Do not truncate ordinary low-angle shadows at 250 m. A 5 km
    // safety limit only protects against malformed heights or near-horizon
    // numerical extremes; the map viewport clips the rendered geometry.
    const shadowLength = Math.min(Math.max(100, maxShadowLength), height / tangent);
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
