import { NextRequest, NextResponse } from "next/server";
import { analyseAreaSunExposure, getAreaBounds } from "@/lib/area-analysis";
import { isSurfaceShadowedAtUtm, lonLatToUtm30, sampleElevation } from "@/lib/elevation";
import { loadLidarAreaSurface } from "@/lib/lidar-cog";
import { parseLidarManifest } from "@/lib/lidar-coverage";
import { getSolarMetrics } from "@/lib/solar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CASES = {
  "ciudad-aljarafe-blocks": { label: "Bloques residenciales de Ciudad Aljarafe", municipality: "Mairena del Aljarafe", lon: -6.04146, lat: 37.34900, type: "residential-blocks" },
  "metromar-residential": { label: "Trama residencial / patio candidato de Metromar I", municipality: "Mairena del Aljarafe", lon: -6.06082, lat: 37.34106, type: "residential-courtyard-candidate" },
  "navarro-caro": { label: "Calle Navarro Caro, casco de Tomares", municipality: "Tomares", lon: -6.04721, lat: 37.37524, type: "narrow-street" },
  "plaza-constitucion": { label: "Plaza de la Constitución", municipality: "Tomares", lon: -6.04656, lat: 37.37482, type: "pedestrian-square" },
  "parque-central": { label: "Parque Central", municipality: "Mairena del Aljarafe", lon: -6.0521008, lat: 37.3467540, type: "urban-green-space" },
  "olivar-zaudin": { label: "Parque Olivar del Zaudín", municipality: "Tomares", lon: -6.0523377, lat: 37.3672590, type: "olive-grove" }
} as const;

const TIMES = {
  morning: { localLabel: "10:30 CET", dateTime: "2026-12-29T09:30:00.000Z" },
  afternoon: { localLabel: "15:00 CET", dateTime: "2026-12-29T14:00:00.000Z" }
} as const;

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
      cache: "no-store"
    });
    if (!manifestResponse.ok) throw new Error("Manifest request failed: HTTP " + manifestResponse.status);
    const manifest = parseLidarManifest(await manifestResponse.json());
    const manifestMs = Date.now() - manifestStarted;

    const ring = makeSquareRing(areaCase.lon, areaCase.lat);
    const areaBounds = getAreaBounds(ring);
    if (!areaBounds) throw new Error("Could not calculate test area bounds.");
    const lower = lonLatToUtm30(areaBounds.west, areaBounds.south);
    const upper = lonLatToUtm30(areaBounds.east, areaBounds.north);
    const lidarBounds: [number, number, number, number] = [
      Math.min(lower.x, upper.x) - 400,
      Math.min(lower.y, upper.y) - 400,
      Math.max(lower.x, upper.x) + 400,
      Math.max(lower.y, upper.y) + 400
    ];

    const surfaceStarted = Date.now();
    const surface = await loadLidarAreaSurface(manifest, manifestUrl, lidarBounds);
    const surfaceLoadMs = Date.now() - surfaceStarted;

    const analysisStarted = Date.now();
    // Empty OSM input deliberately isolates the classified NPC02 raster ray model.
    // The production UI supplies its own OSM building features in normal area requests.
    const areaResult = analyseAreaSunExposure(ring, [], new Date(instant.dateTime), {
      dtm: surface.dtm,
      dsm: surface.buildings,
      dsmVegetation: surface.vegetation,
      coverage: surface.coverage
    });
    const analysisMs = Date.now() - analysisStarted;
    if (!areaResult) throw new Error("Area analysis returned no result.");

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
      area: areaResult,
      point: pointResult,
      timingsMs: {
        manifest: manifestMs,
        surfaceLoad: surfaceLoadMs,
        areaAnalysis: analysisMs,
        pointCheck: pointMs,
        total: Date.now() - totalStarted
      },
      caveats: [
        "QA isolates NPC02 raster surfaces with an empty OSM building-feature list; production area requests may additionally use OSM building prisms where LiDAR rays are incomplete.",
        "The point result is a model prediction at server time, not an observed field label.",
        "An insufficient point status means the system refused to guess where coverage is incomplete."
      ]
    }, { headers: { "Cache-Control": "private, no-store", "X-Lidar-Dataset": "PNOA-LiDAR-3", "X-Lidar-Classification": "NPC02" } });
  } catch (error) {
    return NextResponse.json({
      caseId,
      error: error instanceof Error ? error.message : "Unknown QA error.",
      elapsedMs: Date.now() - totalStarted
    }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
  }
}
