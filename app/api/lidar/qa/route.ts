import { NextRequest, NextResponse } from "next/server";
import { analyseAreaSunExposure, getAreaBounds } from "@/lib/area-analysis";
import { parseOsmBuildingHeights } from "@/lib/building-heights";
import { isSurfaceShadowedAtUtm, lonLatToUtm30, sampleElevation } from "@/lib/elevation";
import { loadLidarAreaSurface } from "@/lib/lidar-cog";
import { parseLidarManifest } from "@/lib/lidar-coverage";
import { getSolarMetrics, type BuildingFeature } from "@/lib/solar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CASES = {
  "ciudad-aljarafe-blocks": { label: "Bloques residenciales de Ciudad Aljarafe", municipality: "Mairena del Aljarafe", lon: -6.04146, lat: 37.34900, type: "residential-blocks" },
  "metromar-residential": { label: "Trama residencial / patio candidato de Metromar I", municipality: "Mairena del Aljarafe", lon: -6.06082, lat: 37.34106, type: "residential-courtyard-candidate" },
  "navarro-caro": { label: "Calle Navarro Caro, casco de Tomares", municipality: "Tomares", lon: -6.04721, lat: 37.37524, type: "narrow-street" },
  "plaza-constitucion": { label: "Plaza de la Constitución", municipality: "Tomares", lon: -6.04656, lat: 37.37482, type: "pedestrian-square" },
  "parque-central": { label: "Parque Central (coordenada corregida)", municipality: "Mairena del Aljarafe", lon: -6.05146, lat: 37.34593, type: "urban-green-space" },
  "olivar-zaudin": { label: "Parque Olivar del Zaudín", municipality: "Tomares", lon: -6.0523377, lat: 37.3672590, type: "olive-grove" }
} as const;

const TIMES = {
  morning: { localLabel: "10:30 CET", dateTime: "2026-12-29T09:30:00.000Z" },
  afternoon: { localLabel: "15:00 CET", dateTime: "2026-12-29T14:00:00.000Z" }
} as const;

const osmCache = new Map<string, { expiresAt: number; promise: Promise<BuildingFeature[]> }>();

function sameSecret(actual: string, expected: string): boolean {
  if (!actual || actual.length !== expected.length) return false;
  let mismatch = 0;
  for (let i = 0; i < actual.length; i += 1) mismatch |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return mismatch === 0;
}

function makeSquareRing(lon: number, lat: number, halfWidthMeters = 7.5): number[][] {
  const dLat = halfWidthMeters / 110574;
  const dLon = halfWidthMeters / (111320 * Math.cos(lat * Math.PI / 180));
  return [
    [lon - dLon, lat - dLat],
    [lon + dLon, lat - dLat],
    [lon + dLon, lat + dLat],
    [lon - dLon, lat + dLat],
    [lon - dLon, lat - dLat]
  ];
}

async function loadOsmBuildings(ring: number[][]): Promise<BuildingFeature[]> {
  const bounds = getAreaBounds(ring);
  if (!bounds) throw new Error("Invalid OSM test area.");
  const centreLatitude = (bounds.south + bounds.north) / 2;
  const latitudePadding = 450 / 110574;
  const longitudePadding = 450 / (111320 * Math.max(0.15, Math.cos(centreLatitude * Math.PI / 180)));
  const south = bounds.south - latitudePadding;
  const west = bounds.west - longitudePadding;
  const north = bounds.north + latitudePadding;
  const east = bounds.east + longitudePadding;
  const key = [south, west, north, east].map(v => v.toFixed(5)).join(":");
  const cached = osmCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.promise;

  const query = '[out:json][timeout:25];(way["building"](' +
    south + "," + west + "," + north + "," + east +
    '););out geom tags;';
  const endpoints = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter"
  ];
  const promise = Promise.any(endpoints.map(async endpoint => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "SOLARIS/0.2 urban sunlight explorer"
      },
      body: "data=" + encodeURIComponent(query),
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) throw new Error("OSM Overpass HTTP " + response.status);
    const data = await response.json() as { elements?: Array<Record<string, unknown>> };
    const features: BuildingFeature[] = [];
    for (const element of data.elements ?? []) {
      if (element.type !== "way" || !Array.isArray(element.geometry)) continue;
      const tags = element.tags && typeof element.tags === "object"
        ? element.tags as Record<string, unknown>
        : {};
      if (!tags.building) continue;
      const coordinates = (element.geometry as Array<{lon?:number;lat?:number}>)
        .filter(point => Number.isFinite(point.lon) && Number.isFinite(point.lat))
        .map(point => [point.lon as number, point.lat as number]);
      if (coordinates.length < 4) continue;
      const first = coordinates[0], last = coordinates[coordinates.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) coordinates.push([...first]);
      features.push({
        type: "Feature",
        id: typeof element.id === "number" ? element.id : undefined,
        properties: { ...parseOsmBuildingHeights(tags), name: typeof tags.name === "string" ? tags.name : undefined },
        geometry: { type: "Polygon", coordinates: [coordinates] }
      });
    }
    return features;
  }));
  osmCache.set(key, { expiresAt: Date.now() + 15 * 60 * 1000, promise });
  try {
    return await promise;
  } catch (error) {
    osmCache.delete(key);
    throw error;
  }
}

export async function GET(request: NextRequest) {
  const expected = process.env.PNOA_LIDAR_QA_TOKEN ?? "";
  const supplied = request.nextUrl.searchParams.get("token") ?? "";
  if (!expected || !sameSecret(supplied, expected)) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }

  const caseId = request.nextUrl.searchParams.get("case") ?? "";
  const timeId = request.nextUrl.searchParams.get("time") ?? "";
  const areaCase = CASES[caseId as keyof typeof CASES];
  const instant = TIMES[timeId as keyof typeof TIMES];
  if (!areaCase || !instant) {
    return NextResponse.json({ error: "Unknown QA case or time." }, { status: 400 });
  }

  const totalStarted = Date.now();
  let phase = "manifest";
  try {
    const manifestUrlValue = process.env.PNOA_LIDAR_MANIFEST_URL;
    if (!manifestUrlValue) throw new Error("PNOA_LIDAR_MANIFEST_URL is not configured.");
    const manifestUrl = new URL(manifestUrlValue);
    if (manifestUrl.protocol !== "https:" || manifestUrl.username || manifestUrl.password) {
      throw new Error("Manifest URL must use HTTPS.");
    }

    const manifestStarted = Date.now();
    const manifestResponse = await fetch(manifestUrl.toString(), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(12000),
      next: { revalidate: 3600 }
    });
    if (!manifestResponse.ok) throw new Error("Manifest request failed: HTTP " + manifestResponse.status);
    const manifest = parseLidarManifest(await manifestResponse.json());
    const manifestMs = Date.now() - manifestStarted;

    const ring = makeSquareRing(areaCase.lon, areaCase.lat);
    const areaBounds = getAreaBounds(ring);
    if (!areaBounds) throw new Error("Could not calculate test area bounds.");

    phase = "osm-buildings";
    const osmStarted = Date.now();
    const buildings = await loadOsmBuildings(ring);
    const osmMs = Date.now() - osmStarted;

    const lower = lonLatToUtm30(areaBounds.west, areaBounds.south);
    const upper = lonLatToUtm30(areaBounds.east, areaBounds.north);
    const lidarBounds: [number, number, number, number] = [
      Math.min(lower.x, upper.x) - 400,
      Math.min(lower.y, upper.y) - 400,
      Math.max(lower.x, upper.x) + 400,
      Math.max(lower.y, upper.y) + 400
    ];

    phase = "lidar-cog-loading";
    const surfaceStarted = Date.now();
    const surface = await loadLidarAreaSurface(manifest, manifestUrl, lidarBounds);
    const surfaceLoadMs = Date.now() - surfaceStarted;

    phase = "area-analysis";
    const analysisStarted = Date.now();
    const areaResult = analyseAreaSunExposure(ring, buildings, new Date(instant.dateTime), {
      dtm: surface.dtm,
      dsm: surface.buildings,
      dsmVegetation: surface.vegetation,
      coverage: surface.coverage
    });
    const analysisMs = Date.now() - analysisStarted;
    if (!areaResult) throw new Error("Area analysis returned no result.");

    phase = "point-check";
    const pointStarted = Date.now();
    const projected = lonLatToUtm30(areaCase.lon, areaCase.lat);
    const now = new Date();
    const solar = getSolarMetrics(now, areaCase.lat, areaCase.lon);
    let pointResult: Record<string, unknown>;
    if (solar.elevation <= 0) {
      pointResult = { status: "sun-below-horizon", predictedDirectSun: false, observedAt: now.toISOString(), solarElevationDegrees: solar.elevation };
    } else if (sampleElevation(surface.dtm, projected.x, projected.y) === null) {
      pointResult = { status: "insufficient-ground-cell", predictedDirectSun: null };
    } else {
      const obstruction = isSurfaceShadowedAtUtm(
        projected.x, projected.y, solar.azimuth, solar.elevation,
        surface.dtm, surface.buildings, 400, surface.coverage
      );
      const vegetation = isSurfaceShadowedAtUtm(
        projected.x, projected.y, solar.azimuth, solar.elevation,
        surface.dtm, surface.vegetation, 400, surface.coverage
      );
      pointResult = obstruction === null
        ? { status: "insufficient-ray-coverage", predictedDirectSun: null }
        : {
            status: "predicted",
            predictedDirectSun: !obstruction,
            vegetationPotential: vegetation === true,
            observedAt: now.toISOString(),
            solarElevationDegrees: solar.elevation,
            solarAzimuthDegrees: solar.azimuth
          };
    }
    const pointMs = Date.now() - pointStarted;

    return NextResponse.json({
      caseId,
      label: areaCase.label,
      municipality: areaCase.municipality,
      typology: areaCase.type,
      testArea: { ring, areaM2: areaResult.areaM2, halfWidthMeters: 7.5 },
      instant: instant.localLabel,
      classification: manifest.classification,
      resolutionMeters: surface.resolutionMeters,
      tileCount: surface.tileIds.length,
      tileIds: surface.tileIds,
      osmBuildingCount: buildings.length,
      osmLoadMs: osmMs,
      osmAvailable: buildings.length > 0,
      area: areaResult,
      point: pointResult,
      timingsMs: {
        manifest: manifestMs,
        osm: osmMs,
        surfaceLoad: surfaceLoadMs,
        areaAnalysis: analysisMs,
        pointCheck: pointMs,
        total: Date.now() - totalStarted
      },
      caveats: [
        "Area samples are excluded when they fall inside known OSM building footprints, matching the production area workflow.",
        "Where LiDAR line-of-sight is incomplete, the area model may use OSM building prisms; terrainRayCoveragePercent reports NPC02-complete rays separately.",
        "Point result is a model prediction at server time, not an observed field label.",
        "Vegetation output is potential canopy occlusion, not a measured opaque shadow."
      ]
    }, { headers: { "Cache-Control": "private, no-store", "X-Lidar-Dataset": "PNOA-LiDAR-3", "X-Lidar-Classification": "NPC02" } });
  } catch (error) {
    return NextResponse.json({
      caseId,
      phase,
      error: error instanceof Error ? error.message : "Unknown QA error.",
      elapsedMs: Date.now() - totalStarted
    }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
  }
}
