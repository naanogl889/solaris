import { NextRequest, NextResponse } from "next/server";
import { analyseAreaSunExposure } from "@/lib/area-analysis";
import { getAreaBounds } from "@/lib/area-analysis";
import { lonLatToUtm30 } from "@/lib/elevation";
import { loadLidarAreaSurface } from "@/lib/lidar-cog";
import { parseLidarManifest } from "@/lib/lidar-coverage";
import type { BuildingFeature } from "@/lib/solar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BUILDINGS = 12000;
const BUFFER_METERS = 400;

function isBuildingFeature(value: unknown): value is BuildingFeature {
  if (!value || typeof value !== "object") return false;
  const feature = value as Record<string, unknown>;
  if (feature.type !== "Feature" || !feature.properties || !feature.geometry) return false;
  const properties = feature.properties as Record<string, unknown>;
  const geometry = feature.geometry as Record<string, unknown>;
  if (geometry.type !== "Polygon" || !Array.isArray(geometry.coordinates)) return false;
  const rings = geometry.coordinates as unknown[];
  if (!Array.isArray(rings[0]) || rings[0].length < 4) return false;
  const ring = rings[0] as unknown[];
  if (!ring.every((point) =>
    Array.isArray(point) && point.length >= 2 &&
    Number.isFinite(point[0]) && Number.isFinite(point[1])
  )) return false;
  return Number.isFinite(Number(properties.height)) && Number(properties.height) > 0;
}

function allowedManifestUrl(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("PNOA_LIDAR_MANIFEST_URL debe ser una URL HTTPS válida.");
  }
  return url;
}

export async function POST(request: NextRequest) {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "El cuerpo de la solicitud no es JSON válido." }, { status: 400 });
  }
  if (!payload || typeof payload !== "object") {
    return NextResponse.json({ error: "Solicitud LiDAR inválida." }, { status: 400 });
  }

  const body = payload as Record<string, unknown>;
  const ring = body.ring;
  const dateTimeValue = typeof body.dateTime === "string" ? body.dateTime : "";
  const dateTime = new Date(dateTimeValue);
  if (
    !Array.isArray(ring) || ring.length < 3 || ring.length > 100 ||
    ring.some((point) => !Array.isArray(point) || point.length < 2 ||
      !Number.isFinite(point[0]) || !Number.isFinite(point[1]) ||
      Math.abs(point[0]) > 180 || Math.abs(point[1]) > 85) ||
    !Number.isFinite(dateTime.getTime())
  ) {
    return NextResponse.json({ error: "El perímetro o la fecha del análisis no son válidos." }, { status: 400 });
  }

  const rawBuildings = Array.isArray(body.buildings) ? body.buildings : [];
  if (rawBuildings.length > MAX_BUILDINGS) {
    return NextResponse.json({ error: "Demasiados edificios en la solicitud." }, { status: 413 });
  }
  const buildings = rawBuildings.filter(isBuildingFeature);
  if (buildings.length !== rawBuildings.length) {
    return NextResponse.json({ error: "La geometría de edificios contiene elementos no válidos." }, { status: 400 });
  }
  const buildingVertexCount = buildings.reduce(
    (total, building) => total + building.geometry.coordinates[0].length, 0
  );
  if (buildingVertexCount > 300_000) {
    return NextResponse.json({ error: "La geometría de edificios supera el límite de vértices permitido." }, { status: 413 });
  }

  const areaBounds = getAreaBounds(ring as number[][]);
  if (!areaBounds || areaBounds.west < -6.1 || areaBounds.east > 0.1 ||
      areaBounds.south < 35 || areaBounds.north > 44.5) {
    return NextResponse.json({
      error: "La cobertura 50 cm NPC02 está habilitada inicialmente para el área UTM 30N de Andalucía. Esta zona queda fuera del ámbito configurado."
    }, { status: 422 });
  }
  if (
    areaBounds.east - areaBounds.west > 0.02 ||
    areaBounds.north - areaBounds.south > 0.02
  ) {
    return NextResponse.json({ error: "El área supera el tamaño máximo de análisis LiDAR." }, { status: 413 });
  }

  const manifestUrlValue = process.env.PNOA_LIDAR_MANIFEST_URL;
  if (!manifestUrlValue) {
    return NextResponse.json({
      error: "La cobertura NPC02 de 50 cm aún no está publicada para esta instalación. Se puede usar el modelo anterior de 5 m."
    }, { status: 503 });
  }

  try {
    const manifestUrl = allowedManifestUrl(manifestUrlValue);
    const manifestResponse = await fetch(manifestUrl.toString(), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(12000),
      next: { revalidate: 3600 }
    });
    if (!manifestResponse.ok) throw new Error("No se pudo consultar el manifiesto LiDAR (" + manifestResponse.status + ").");
    const manifest = parseLidarManifest(await manifestResponse.json());

    const lower = lonLatToUtm30(areaBounds.west, areaBounds.south);
    const upper = lonLatToUtm30(areaBounds.east, areaBounds.north);
    const lidarBounds: [number, number, number, number] = [
      Math.min(lower.x, upper.x) - BUFFER_METERS,
      Math.min(lower.y, upper.y) - BUFFER_METERS,
      Math.max(lower.x, upper.x) + BUFFER_METERS,
      Math.max(lower.y, upper.y) + BUFFER_METERS
    ];
    const surface = await loadLidarAreaSurface(manifest, manifestUrl, lidarBounds);
    const result = analyseAreaSunExposure(
      ring as number[][],
      buildings,
      dateTime,
      {
        dtm: surface.dtm,
        dsm: surface.buildings,
        dsmVegetation: surface.vegetation,
        coverage: surface.coverage
      }
    );

    if (!result) {
      return NextResponse.json({
        error: "No hay muestras de suelo suficientes dentro de esta zona para calcular la insolación."
      }, { status: 422 });
    }

    return NextResponse.json({
      result,
      source: "PNOA-LiDAR tercera cobertura · clasificación NPC02",
      sourceLabel: "PNOA-LiDAR 3.ª cobertura NPC02 · superficies separadas de edificios y vegetación",
      resolutionMeters: surface.resolutionMeters,
      tileCount: surface.tileIds.length,
      tileIds: surface.tileIds,
      classification: "NPC02",
      verticalDatum: "orthometric"
    }, {
      headers: {
        "Cache-Control": "private, no-store",
        "X-Lidar-Dataset": "PNOA-LiDAR-3",
        "X-Lidar-Classification": "NPC02",
        "X-Lidar-Resolution": "0.5"
      }
    });
  } catch (error) {
    console.error("SOLARIS NPC02 LiDAR analysis error:", error);
    return NextResponse.json({
      error: error instanceof Error ? error.message : "No se pudo completar el análisis PNOA-LiDAR NPC02."
    }, { status: 503, headers: { "Retry-After": "30" } });
  }
}
