import { NextRequest, NextResponse } from "next/server";
import { isSurfaceShadowedAtUtm, lonLatToUtm30 } from "@/lib/elevation";
import { loadLidarAreaSurface } from "@/lib/lidar-cog";
import { findLidarTiles, parseLidarManifest, type LidarManifest } from "@/lib/lidar-coverage";
import { parseOsmBuildingHeights } from "@/lib/building-heights";
import {
  getSolarMetrics,
  isPointInBuildingShadow,
  isPointInsideBuildingFootprint,
  type BuildingFeature
} from "@/lib/solar";
import {
  classifyTerraceExposure,
  hasOutdoorSeating,
  isOutdoorSeatingArea,
  type TerraceExposure
} from "@/lib/terrace-search";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_RADIUS_METERS = 2000;
const MAX_TERRACE_RESULTS = 60;
const MAX_BUILDINGS = 9000;
const SHADOW_REACH_METERS = 400;
const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter"
];

type OSMPoint = { longitude: number; latitude: number };
type OSMElement = {
  type: "node" | "way" | string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  geometry?: Array<{ lat?: number; lon?: number }>;
  tags?: Record<string, string>;
};
type TerraceCandidate = {
  id: string;
  osmType: string;
  osmId: number;
  name: string;
  amenity: string;
  category: string;
  longitude: number;
  latitude: number;
  distanceMeters: number;
  samples: OSMPoint[];
  mappedOutdoorArea: boolean;
  locationPrecision: "mapped" | "approximate";
  outdoorSeating: string;
  address: string | null;
  website: string | null;
  openingHours: string | null;
  osmUrl: string;
  tags: Record<string, string>;
};
type SampleEvaluation = {
  point: OSMPoint;
  shadow: boolean | null;
  vegetation: boolean | null;
  source: "lidar" | "osm" | "solar" | "none";
};
type SampleRef = {
  venueIndex: number;
  sampleIndex: number;
  point: OSMPoint;
  utm: { x: number; y: number };
  tileKey: string;
};
type TerraceResult = Omit<TerraceCandidate, "tags" | "samples"> & {
  exposure: TerraceExposure;
  sunlitPercent: number | null;
  shadePercent: number | null;
  vegetationPotentialPercent: number | null;
  lidarCoveragePercent: number;
  evaluatedSamples: number;
  totalSamples: number;
  modelSource: string;
  modelNote: string;
  reason: string | null;
  searchedAt: string;
  sunUntil: string | null;
};

function isFiniteCoordinate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function getElementRing(element: OSMElement): number[][] {
  const ring = Array.isArray(element.geometry)
    ? element.geometry
        .filter((point) => isFiniteCoordinate(point.lon) && isFiniteCoordinate(point.lat))
        .map((point) => [point.lon as number, point.lat as number])
    : [];
  if (ring.length >= 3) {
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) ring.push([...first]);
  }
  return ring;
}

function getElementPoint(element: OSMElement): OSMPoint | null {
  const latitude = isFiniteCoordinate(element.lat) ? element.lat : element.center?.lat;
  const longitude = isFiniteCoordinate(element.lon) ? element.lon : element.center?.lon;
  if (isFiniteCoordinate(latitude) && isFiniteCoordinate(longitude)) {
    return { longitude, latitude };
  }
  const ring = getElementRing(element);
  if (ring.length < 3) return null;
  // Overpass normally includes "center" for ways. This fallback is only used
  // if the centre is absent, and the sample is kept explicitly approximate.
  const open = ring.slice(0, -1);
  return {
    longitude: open.reduce((sum, point) => sum + point[0], 0) / open.length,
    latitude: open.reduce((sum, point) => sum + point[1], 0) / open.length
  };
}

function distanceMeters(a: OSMPoint, b: OSMPoint): number {
  const radians = Math.PI / 180;
  const latitude1 = a.latitude * radians;
  const latitude2 = b.latitude * radians;
  const dLatitude = (b.latitude - a.latitude) * radians;
  const dLongitude = (b.longitude - a.longitude) * radians;
  const h = Math.sin(dLatitude / 2) ** 2 +
    Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(dLongitude / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

function pointInRing(point: OSMPoint, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    if ((yi > point.latitude) !== (yj > point.latitude)) {
      const crossing = ((xj - xi) * (point.latitude - yi)) / (yj - yi) + xi;
      if (point.longitude < crossing) inside = !inside;
    }
  }
  return inside;
}

function toBuildingFeatures(elements: OSMElement[]): BuildingFeature[] {
  const buildings: BuildingFeature[] = [];
  for (const element of elements) {
    const tags = element.tags ?? {};
    if (element.type !== "way" || !tags.building) continue;
    const ring = getElementRing(element);
    if (ring.length < 4) continue;
    const metrics = parseOsmBuildingHeights(tags);
    buildings.push({
      type: "Feature",
      id: Number.isFinite(element.id) ? element.id : undefined,
      properties: {
        ...metrics,
        name: typeof tags.name === "string" ? tags.name : undefined
      },
      geometry: { type: "Polygon", coordinates: [ring] }
    });
    if (buildings.length >= MAX_BUILDINGS) break;
  }
  return buildings;
}

/** Move a venue-centre marker from inside its mapped building to the nearest
 * point just outside the building edge. This remains an approximate terrace
 * location and is labelled as such in the returned result. */
function nearestExteriorPoint(point: OSMPoint, buildings: BuildingFeature[]): OSMPoint | null {
  const containing = buildings.filter((building) =>
    (building.properties.minHeight ?? 0) <= 0.05 &&
    pointInRing(point, building.geometry.coordinates[0])
  );
  if (!containing.length) return point;

  const metresPerDegreeLng = 111320 * Math.max(0.1, Math.cos(point.latitude * Math.PI / 180));
  const metresPerDegreeLat = 110574;

  for (const building of containing) {
    const ring = building.geometry.coordinates[0].slice(0, -1).map((coordinate) => ({
      x: (coordinate[0] - point.longitude) * metresPerDegreeLng,
      y: (coordinate[1] - point.latitude) * metresPerDegreeLat
    }));
    if (ring.length < 3) continue;
    const centre = {
      x: ring.reduce((sum, value) => sum + value.x, 0) / ring.length,
      y: ring.reduce((sum, value) => sum + value.y, 0) / ring.length
    };
    let closest = { x: 0, y: 0 };
    let closestDistance = Infinity;

    for (let i = 0; i < ring.length; i += 1) {
      const first = ring[i];
      const second = ring[(i + 1) % ring.length];
      const dx = second.x - first.x;
      const dy = second.y - first.y;
      const lengthSquared = dx * dx + dy * dy;
      const t = lengthSquared > 0
        ? Math.max(0, Math.min(1, -(first.x * dx + first.y * dy) / lengthSquared))
        : 0;
      const candidate = { x: first.x + t * dx, y: first.y + t * dy };
      const distance = Math.hypot(candidate.x, candidate.y);
      if (distance < closestDistance) {
        closestDistance = distance;
        closest = candidate;
      }
    }

    let outward = { x: closest.x - centre.x, y: closest.y - centre.y };
    let magnitude = Math.hypot(outward.x, outward.y);
    if (magnitude < 0.01) {
      const first = ring[0];
      const second = ring[1];
      outward = { x: second.y - first.y, y: first.x - second.x };
      magnitude = Math.hypot(outward.x, outward.y);
    }
    if (magnitude < 0.01) continue;
    outward.x /= magnitude;
    outward.y /= magnitude;

    for (const offset of [1.5, 3, 5, 8, 12, 16]) {
      const candidate = {
        longitude: point.longitude + (closest.x + outward.x * offset) / metresPerDegreeLng,
        latitude: point.latitude + (closest.y + outward.y * offset) / metresPerDegreeLat
      };
      if (!isPointInsideBuildingFootprint(candidate.longitude, candidate.latitude, buildings)) {
        return candidate;
      }
    }
  }
  return null;
}

function getMappedAreaSamples(area: OSMElement, buildings: BuildingFeature[]): OSMPoint[] {
  const ring = getElementRing(area);
  if (ring.length < 4) {
    const point = getElementPoint(area);
    return point && !isPointInsideBuildingFootprint(point.longitude, point.latitude, buildings)
      ? [point]
      : [];
  }

  const open = ring.slice(0, -1);
  const minLongitude = Math.min(...open.map((point) => point[0]));
  const maxLongitude = Math.max(...open.map((point) => point[0]));
  const minLatitude = Math.min(...open.map((point) => point[1]));
  const maxLatitude = Math.max(...open.map((point) => point[1]));
  const centre = getElementPoint(area);
  const candidates: OSMPoint[] = centre ? [centre] : [];

  // Three spatially separated points are enough for a first estimate while
  // keeping COG range reads bounded for a neighbourhood search.
  for (const [xRatio, yRatio] of [[0.28, 0.28], [0.72, 0.72], [0.28, 0.72], [0.72, 0.28]]) {
    candidates.push({
      longitude: minLongitude + (maxLongitude - minLongitude) * xRatio,
      latitude: minLatitude + (maxLatitude - minLatitude) * yRatio
    });
  }

  const accepted: OSMPoint[] = [];
  for (const candidate of candidates) {
    if (!pointInRing(candidate, ring)) continue;
    if (isPointInsideBuildingFootprint(candidate.longitude, candidate.latitude, buildings)) continue;
    if (accepted.every((existing) => distanceMeters(existing, candidate) >= 1.5)) {
      accepted.push(candidate);
    }
    if (accepted.length >= 3) break;
  }
  return accepted;
}

function categoryLabel(amenity: string): string {
  if (amenity === "bar") return "Bar";
  if (amenity === "pub") return "Pub";
  if (amenity === "cafe") return "Cafetería";
  return "Restaurante";
}

function cleanWebsite(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.startsWith("http://") || value.startsWith("https://")
      ? value : "https://" + value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

const overpassCache = new Map<string, { at: number; elements: OSMElement[] }>();

async function fetchOverpass(query: string): Promise<OSMElement[]> {
  const cached = overpassCache.get(query);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.elements;
  let lastError: unknown = null;
  // Sequential fallback: racing both mirrors doubles their load and the
  // loser keeps running server-side. One at a time is kinder and as fast
  // when the first mirror is healthy.
  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "SOLARIS/0.3 terrace sunlight finder",
          "Accept": "application/json"
        },
        body: "data=" + encodeURIComponent(query),
        signal: AbortSignal.timeout(20000)
      });
      if (!response.ok) throw new Error("Overpass respondió con " + response.status + ".");
      const payload = await response.json() as { elements?: OSMElement[]; remark?: string };
      if (!Array.isArray(payload.elements)) throw new Error("Overpass devolvió una respuesta incompleta.");
      if (payload.remark && /timed out|runtime error/i.test(payload.remark) && !payload.elements.length) {
        throw new Error("Overpass agotó el tiempo de consulta.");
      }
      overpassCache.set(query, { at: Date.now(), elements: payload.elements });
      if (overpassCache.size > 24) {
        const oldest = [...overpassCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (oldest) overpassCache.delete(oldest[0]);
      }
      return payload.elements;
    } catch (error) {
      lastError = error;
    }
  }
  console.error("SOLARIS Overpass unavailable:", lastError);
  throw new Error("El servicio de datos de OpenStreetMap no responde ahora mismo. Inténtalo de nuevo en unos segundos.");
}

function makeTerraceCandidates(
  elements: OSMElement[],
  centre: OSMPoint,
  radiusMeters: number
): { candidates: TerraceCandidate[]; buildings: BuildingFeature[] } {
  const buildings = toBuildingFeatures(elements);
  const venues = elements.filter((element) => {
    const tags = element.tags ?? {};
    return ["bar","pub","cafe","restaurant","fast_food","biergarten","ice_cream"].includes(tags.amenity ?? "");
  });
  const seatingAreas = elements.filter((element) => isOutdoorSeatingArea(element.tags ?? {}));
  const attachedAreas = new Map<string, OSMElement>();

  for (const area of seatingAreas) {
    const areaPoint = getElementPoint(area);
    if (!areaPoint) continue;
    const areaOwner = String(area.tags?.operator ?? area.tags?.name ?? "").trim().toLowerCase();
    const matches = venues
      .map((venue) => {
        const venuePoint = getElementPoint(venue);
        if (!venuePoint) return null;
        const venueName = String(venue.tags?.name ?? venue.tags?.brand ?? venue.tags?.operator ?? "")
          .trim().toLowerCase();
        return {
          venue,
          distance: distanceMeters(areaPoint, venuePoint),
          nameMatch: Boolean(areaOwner && venueName && (
            areaOwner === venueName || areaOwner.includes(venueName) || venueName.includes(areaOwner)
          ))
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => Number(b.nameMatch) - Number(a.nameMatch) || a.distance - b.distance);
    const match = matches[0];
    if (match && match.distance <= (match.nameMatch ? 180 : 75)) {
      const key = match.venue.type + "/" + match.venue.id;
      if (!attachedAreas.has(key)) attachedAreas.set(key, area);
    }
  }

  const candidates: TerraceCandidate[] = [];
  for (const venue of venues) {
    const tags = venue.tags ?? {};
    const amenity = tags.amenity ?? "";
    const id = venue.type + "/" + venue.id;
    const area = attachedAreas.get(id) ?? null;
    if (tags.outdoor_seating?.toLowerCase() === "no") continue;
    const confirmedTerrace = hasOutdoorSeating(tags) || Boolean(area);

    const venuePoint = getElementPoint(venue);
    if (!venuePoint) continue;
    const distance = distanceMeters(centre, venuePoint);
    if (distance > radiusMeters) continue;

    const samples = area
      ? getMappedAreaSamples(area, buildings)
      : (() => {
          const approximate = nearestExteriorPoint(venuePoint, buildings);
          return approximate ? [approximate] : [];
        })();

    const outdoorRaw = area
      ? String(area.tags?.name ?? area.tags?.leisure ?? "zona exterior cartografiada")
      : confirmedTerrace
        ? String(tags.outdoor_seating ?? "zona exterior próxima")
        : "sin confirmar";
    const street = tags["addr:street"];
    const houseNumber = tags["addr:housenumber"];
    const address = street
      ? [street, houseNumber].filter(Boolean).join(" ")
      : tags["addr:full"] ?? null;
    const name = tags.name ?? tags.brand ?? tags.operator ?? "Local sin nombre en OpenStreetMap";

    candidates.push({
      id,
      osmType: venue.type,
      osmId: venue.id,
      name,
      amenity,
      category: categoryLabel(amenity),
      longitude: venuePoint.longitude,
      latitude: venuePoint.latitude,
      distanceMeters: distance,
      samples,
      mappedOutdoorArea: Boolean(area),
      locationPrecision: area ? "mapped" : "approximate",
      outdoorSeating: outdoorRaw,
      address,
      website: cleanWebsite(tags.website ?? tags["contact:website"]),
      openingHours: tags.opening_hours ?? null,
      osmUrl: "https://www.openstreetmap.org/" + venue.type + "/" + venue.id,
      tags
    });
  }

  candidates.sort((a, b) =>
    Number(b.mappedOutdoorArea || b.outdoorSeating !== "sin confirmar") -
    Number(a.mappedOutdoorArea || a.outdoorSeating !== "sin confirmar") ||
    a.distanceMeters - b.distanceMeters);
  return { candidates: candidates.slice(0, MAX_TERRACE_RESULTS), buildings };
}

async function getLidarManifest(): Promise<{ manifest: LidarManifest; url: URL } | null> {
  const rawUrl = process.env.PNOA_LIDAR_MANIFEST_URL;
  if (!rawUrl) return null;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const response = await fetch(url.toString(), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(12000),
      next: { revalidate: 3600 }
    });
    if (!response.ok) return null;
    return { manifest: parseLidarManifest(await response.json()), url };
  } catch {
    return null;
  }
}

function fallbackOsmShadow(point: OSMPoint, dateTime: Date, buildings: BuildingFeature[]): boolean | null {
  if (!buildings.length) return null;
  const solar = getSolarMetrics(dateTime, point.latitude, point.longitude);
  if (solar.elevation <= 0) return true;
  return isPointInBuildingShadow(
    point.longitude, point.latitude, buildings, solar, SHADOW_REACH_METERS
  );
}

function getBatchBounds(refs: SampleRef[]): [number, number, number, number] {
  return [
    Math.min(...refs.map((ref) => ref.utm.x)) - SHADOW_REACH_METERS,
    Math.min(...refs.map((ref) => ref.utm.y)) - SHADOW_REACH_METERS,
    Math.max(...refs.map((ref) => ref.utm.x)) + SHADOW_REACH_METERS,
    Math.max(...refs.map((ref) => ref.utm.y)) + SHADOW_REACH_METERS
  ];
}

function splitIntoBatches<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

async function evaluateTerraces(
  candidates: TerraceCandidate[],
  buildings: BuildingFeature[],
  dateTime: Date
): Promise<{
  evaluations: SampleEvaluation[][];
  lidarCoveragePercent: number[];
  modelSources: string[];
}> {
  const evaluations: SampleEvaluation[][] = candidates.map((candidate) =>
    candidate.samples.map((point) => ({
      point, shadow: null, vegetation: null, source: "none"
    }))
  );
  const lidarCounts = candidates.map(() => 0);
  const lidarAttempted = candidates.map((candidate) => candidate.samples.length);
  const solarIsDown = candidates.every((candidate) =>
    candidate.samples.every((point) =>
      getSolarMetrics(dateTime, point.latitude, point.longitude).elevation <= 0
    )
  );

  if (solarIsDown) {
    for (const evaluation of evaluations) {
      for (const sample of evaluation) {
        sample.shadow = true;
        sample.source = "solar";
      }
    }
  } else {
    const lidar = await getLidarManifest();
    if (lidar) {
      const groups = new Map<string, SampleRef[]>();
      for (let venueIndex = 0; venueIndex < candidates.length; venueIndex += 1) {
        for (let sampleIndex = 0; sampleIndex < candidates[venueIndex].samples.length; sampleIndex += 1) {
          const point = candidates[venueIndex].samples[sampleIndex];
          const utm = lonLatToUtm30(point.longitude, point.latitude);
          const tiles = findLidarTiles(lidar.manifest, [
            utm.x - SHADOW_REACH_METERS, utm.y - SHADOW_REACH_METERS,
            utm.x + SHADOW_REACH_METERS, utm.y + SHADOW_REACH_METERS
          ]);
          if (!tiles.length) continue;
          const tileKey = tiles.map((tile) => tile.id).sort().join("|");
          const group = groups.get(tileKey) ?? [];
          group.push({ venueIndex, sampleIndex, point, utm, tileKey });
          groups.set(tileKey, group);
        }
      }

      let batchesProcessed = 0;
      for (const group of groups.values()) {
        // Small batches keep 50 cm mosaics bounded. Nearby terrace points
        // normally share the same one-kilometre COG tiles and are read once.
        for (const batch of splitIntoBatches(group, 4)) {
          if (batchesProcessed >= 6) break;
          let bounds = getBatchBounds(batch);
          let tiles = findLidarTiles(lidar.manifest, bounds);
          if (tiles.length > 9 || bounds[2] - bounds[0] > 2200 || bounds[3] - bounds[1] > 2200) {
            if (batch.length > 1) {
              // Split an unusually dispersed group instead of allocating a
              // very large raster; subsequent batches may use OSM fallback.
              const smallerBatches = splitIntoBatches(batch, 1);
              for (const smaller of smallerBatches) {
                if (batchesProcessed >= 6) break;
                bounds = getBatchBounds(smaller);
                tiles = findLidarTiles(lidar.manifest, bounds);
                if (tiles.length > 9) continue;
                try {
                  const surface = await loadLidarAreaSurface(lidar.manifest, lidar.url, bounds);
                  evaluateBatch(smaller, surface, evaluations, lidarCounts, buildings, dateTime);
                  batchesProcessed += 1;
                } catch {
                  // The individual OSM fallback below remains available.
                }
              }
              continue;
            }
            continue;
          }
          try {
            const surface = await loadLidarAreaSurface(lidar.manifest, lidar.url, bounds);
            evaluateBatch(batch, surface, evaluations, lidarCounts, buildings, dateTime);
            batchesProcessed += 1;
          } catch {
            // A missing tile or transient COG failure is handled by OSM below.
          }
        }
        if (batchesProcessed >= 6) break;
      }
    }
  }

  // Any ray not completed by NPC02 gets the same transparent OpenStreetMap
  // building-prism fallback used by the urban shadow viewer.
  for (let venueIndex = 0; venueIndex < candidates.length; venueIndex += 1) {
    for (const sample of evaluations[venueIndex]) {
      if (sample.shadow !== null) continue;
      const shadow = fallbackOsmShadow(sample.point, dateTime, buildings);
      if (shadow !== null) {
        sample.shadow = shadow;
        sample.source = "osm";
      }
    }
  }

  const modelSources = candidates.map((candidate, index) => {
    const sources = new Set(evaluations[index].map((sample) => sample.source));
    if (sources.has("solar") && sources.size === 1) return "Geometría solar (el Sol está bajo el horizonte)";
    if (lidarAttempted[index] > 0 && lidarCounts[index] === lidarAttempted[index]) {
      return "PNOA-LiDAR NPC02 · 50 cm · vuelo 2022–2025";
    }
    if (lidarCounts[index] > 0) return "PNOA-LiDAR NPC02 + respaldo OpenStreetMap";
    if (sources.has("osm")) return "OpenStreetMap · huellas y alturas etiquetadas/estimadas";
    return "Sin cobertura suficiente para una predicción fiable";
  });

  return {
    evaluations,
    lidarCoveragePercent: candidates.map((candidate, index) =>
      lidarAttempted[index] > 0 ? (lidarCounts[index] / lidarAttempted[index]) * 100 : 0
    ),
    modelSources
  };
}

function evaluateBatch(
  batch: SampleRef[],
  surface: Awaited<ReturnType<typeof loadLidarAreaSurface>>,
  evaluations: SampleEvaluation[][],
  lidarCounts: number[],
  buildings: BuildingFeature[],
  dateTime: Date
): void {
  for (const ref of batch) {
    const solar = getSolarMetrics(dateTime, ref.point.latitude, ref.point.longitude);
    if (solar.elevation <= 0) {
      const target = evaluations[ref.venueIndex][ref.sampleIndex];
      target.shadow = true;
      target.source = "solar";
      continue;
    }
    const buildingShadow = isSurfaceShadowedAtUtm(
      ref.utm.x, ref.utm.y, solar.azimuth, solar.elevation,
      surface.dtm, surface.buildings, SHADOW_REACH_METERS, surface.coverage
    );
    const vegetationShadow = isSurfaceShadowedAtUtm(
      ref.utm.x, ref.utm.y, solar.azimuth, solar.elevation,
      surface.dtm, surface.vegetation, SHADOW_REACH_METERS, surface.coverage
    );
    const target = evaluations[ref.venueIndex][ref.sampleIndex];
    if (buildingShadow !== null) {
      target.shadow = buildingShadow;
      target.source = "lidar";
      lidarCounts[ref.venueIndex] += 1;
    } else {
      target.vegetation = null;
    }
    if (vegetationShadow !== null) target.vegetation = vegetationShadow;
    if (buildingShadow === null && buildings.length) {
      const fallback = fallbackOsmShadow(ref.point, dateTime, buildings);
      if (fallback !== null) target.shadow = fallback;
      if (fallback !== null) target.source = "osm";
    }
  }
}

export async function POST(request: NextRequest) {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "El cuerpo de la solicitud no es JSON válido." }, { status: 400 });
  }
  if (!payload || typeof payload !== "object") {
    return NextResponse.json({ error: "La búsqueda de terrazas no es válida." }, { status: 400 });
  }

  const body = payload as Record<string, unknown>;
  const longitude = Number(body.longitude);
  const latitude = Number(body.latitude);
  const radiusMeters = Number(body.radiusMeters ?? 1000);
  const dateTimeValue = typeof body.dateTime === "string" ? body.dateTime : "";
  const dateTime = dateTimeValue ? new Date(dateTimeValue) : new Date();

  if (
    !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
    !Number.isFinite(latitude) || latitude < -80 || latitude > 84 ||
    !Number.isFinite(radiusMeters) || radiusMeters < 300 || radiusMeters > MAX_RADIUS_METERS ||
    !Number.isFinite(dateTime.getTime()) ||
    dateTime.getUTCFullYear() < 2000 || dateTime.getUTCFullYear() > 2100
  ) {
    return NextResponse.json({ error: "El punto, el radio o la fecha/hora de búsqueda no son válidos." }, { status: 400 });
  }

  const centre = { longitude, latitude };
  const overpassRadius = Math.ceil(radiusMeters + SHADOW_REACH_METERS);
  const query = '[out:json][timeout:25];(' +
    'nwr(around:' + Math.ceil(radiusMeters) + ',' + latitude + ',' + longitude + ')["amenity"~"^(bar|pub|cafe|restaurant|fast_food|biergarten|ice_cream)$"];' +
    'nwr(around:' + Math.ceil(radiusMeters) + ',' + latitude + ',' + longitude + ')["leisure"="outdoor_seating"];' +
    'way(around:' + overpassRadius + ',' + latitude + ',' + longitude + ')["building"];' +
    ');out center tags geom;';

  try {
    const elements = await fetchOverpass(query);
    const { candidates, buildings } = makeTerraceCandidates(elements, centre, radiusMeters);
    if (!candidates.length) {
      return NextResponse.json({
        searchedAt: dateTime.toISOString(),
        results: [],
        message: "No hay establecimientos con terraza registrados en OpenStreetMap dentro de este radio. Puede haber terrazas que todavía no estén cartografiadas."
      }, { headers: { "Cache-Control": "private, no-store" } });
    }

    const { evaluations, lidarCoveragePercent, modelSources } = await evaluateTerraces(
      candidates, buildings, dateTime
    );
    const results: TerraceResult[] = candidates.map((candidate, index) => {
      const samples = evaluations[index];
      const valid = samples.filter((sample) => sample.shadow !== null);
      const shaded = valid.map((sample) => sample.shadow as boolean);
      const classified = classifyTerraceExposure(shaded, samples.length, 0.6);
      const vegetation = samples.filter((sample) => sample.vegetation !== null);
      const vegetationPotentialPercent = vegetation.length
        ? vegetation.filter((sample) => sample.vegetation === true).length / vegetation.length * 100
        : null;
      const source = modelSources[index];
      const reason = !samples.length
        ? "La terraza está registrada, pero su punto o superficie exterior coincide con una huella de edificio; no se puede evaluar como suelo."
        : classified.exposure === "unknown"
          ? "Cobertura insuficiente en el punto o en la dirección del rayo solar."
          : null;
      const { tags: _tags, samples: _samples, ...publicCandidate } = candidate;
      // Estimate when direct sun leaves: step 30 min with OSM buildings.
      let sunUntil: string | null = null;
      if (classified.exposure === "sun" || classified.exposure === "mixed") {
        const probe = candidate.samples[0] ?? { longitude: candidate.longitude, latitude: candidate.latitude };
        for (let step = 1; step <= 20; step += 1) {
          const t = new Date(dateTime.getTime() + step * 30 * 60000);
          if (fallbackOsmShadow(probe, t, buildings) === true) { sunUntil = t.toISOString(); break; }
        }
      }
      return {
        ...publicCandidate,
        exposure: classified.exposure,
        sunlitPercent: classified.sunlitPercent,
        shadePercent: classified.shadePercent,
        vegetationPotentialPercent,
        lidarCoveragePercent: lidarCoveragePercent[index],
        evaluatedSamples: valid.length,
        totalSamples: samples.length,
        modelSource: source,
        modelNote: candidate.mappedOutdoorArea
          ? "Zona exterior dibujada por OpenStreetMap."
          : candidate.outdoorSeating === "sin confirmar"
            ? "Local sin terraza confirmada en OpenStreetMap; se analiza el exterior junto al local por si tiene mesas."
            : "OpenStreetMap indica mesas exteriores, pero no dibuja su ubicación exacta; se analiza un punto aproximado junto al local.",
        reason,
        searchedAt: dateTime.toISOString(),
        sunUntil
      };
    });

    return NextResponse.json({
      searchedAt: dateTime.toISOString(),
      searchCentre: centre,
      radiusMeters,
      resultCount: results.length,
      results,
      attribution: "Datos de establecimientos y terrazas: © OpenStreetMap contributors (ODbL)."
    }, {
      headers: { "Cache-Control": "private, no-store" }
    });
  } catch (error) {
    console.error("SOLARIS terrace search error:", error);
    return NextResponse.json({
      error: error instanceof Error ? error.message : "No se pudo completar la búsqueda de terrazas."
    }, { status: 503, headers: { "Retry-After": "15" } });
  }
}
