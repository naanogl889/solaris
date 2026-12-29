import { NextRequest, NextResponse } from "next/server";
import { isSurfaceShadowedAtUtm, lonLatToUtm30, sampleElevation } from "@/lib/elevation";
import { loadLidarAreaSurface } from "@/lib/lidar-cog";
import { parseLidarManifest } from "@/lib/lidar-coverage";
import { getSolarMetrics } from "@/lib/solar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "El cuerpo de la solicitud no es JSON válido." }, { status: 400 });
  }
  if (!payload || typeof payload !== "object") {
    return NextResponse.json({ error: "Coordenadas no válidas." }, { status: 400 });
  }
  const body = payload as Record<string, unknown>;
  const longitude = Number(body.longitude);
  const latitude = Number(body.latitude);
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude) ||
      longitude < -6.1 || longitude > 0.1 || latitude < 35 || latitude > 44.5) {
    return NextResponse.json({ error: "El punto queda fuera de la cobertura NPC02 configurada." }, { status: 422 });
  }
  const manifestUrlValue = process.env.PNOA_LIDAR_MANIFEST_URL;
  if (!manifestUrlValue) {
    return NextResponse.json({ error: "La cobertura NPC02 de 50 cm aún no está publicada para esta instalación." }, { status: 503 });
  }

  try {
    const manifestUrl = new URL(manifestUrlValue);
    if (manifestUrl.protocol !== "https:" || manifestUrl.username || manifestUrl.password) {
      throw new Error("PNOA_LIDAR_MANIFEST_URL debe ser HTTPS.");
    }
    const manifestResponse = await fetch(manifestUrl.toString(), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(12000),
      next: { revalidate: 3600 }
    });
    if (!manifestResponse.ok) throw new Error("No se pudo consultar el manifiesto NPC02.");
    const manifest = parseLidarManifest(await manifestResponse.json());

    const projected = lonLatToUtm30(longitude, latitude);
    const surface = await loadLidarAreaSurface(manifest, manifestUrl, [
      projected.x - 400, projected.y - 400, projected.x + 400, projected.y + 400
    ]);
    const now = new Date();
    const solar = getSolarMetrics(now, latitude, longitude);
    if (solar.elevation <= 0) {
      return NextResponse.json({
        predictedDirectSun: false,
        reason: "El Sol está bajo el horizonte.",
        observedAt: now.toISOString(),
        solarElevationDegrees: solar.elevation,
        source: "PNOA-LiDAR NPC02 · 50 cm",
        resolutionMeters: 0.5
      });
    }
    if (sampleElevation(surface.dtm, projected.x, projected.y) === null) {
      return NextResponse.json({ error: "No hay una celda de terreno LiDAR válida bajo este punto." }, { status: 409 });
    }
    const buildingShadow = isSurfaceShadowedAtUtm(
      projected.x, projected.y, solar.azimuth, solar.elevation,
      surface.dtm, surface.buildings, 400, surface.coverage
    );
    if (buildingShadow === null) {
      return NextResponse.json({
        error: "La cobertura LiDAR no es continua en la dirección del Sol; no se puede emitir una predicción de campo fiable."
      }, { status: 409 });
    }
    const vegetationShadow = isSurfaceShadowedAtUtm(
      projected.x, projected.y, solar.azimuth, solar.elevation,
      surface.dtm, surface.vegetation, 400, surface.coverage
    );

    return NextResponse.json({
      predictedDirectSun: !buildingShadow,
      vegetationPotential: vegetationShadow === true,
      observedAt: now.toISOString(),
      solarElevationDegrees: solar.elevation,
      solarAzimuthDegrees: solar.azimuth,
      source: "PNOA-LiDAR tercera cobertura NPC02 · 50 cm",
      resolutionMeters: 0.5,
      tileIds: surface.tileIds
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("SOLARIS LiDAR point validation error:", error);
    return NextResponse.json({
      error: error instanceof Error ? error.message : "No se pudo validar el punto con LiDAR NPC02."
    }, { status: 503 });
  }
}
