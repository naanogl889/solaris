import { NextRequest, NextResponse } from "next/server";

export const revalidate = 45;

function parseCoordinate(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const south = parseCoordinate(params.get("south"));
  const west = parseCoordinate(params.get("west"));
  const north = parseCoordinate(params.get("north"));
  const east = parseCoordinate(params.get("east"));

  if ([south, west, north, east].some((value) => value === null)) {
    return NextResponse.json({ error: "Faltan coordenadas del área." }, { status: 400 });
  }
  if (
    (south as number) < -90 || (north as number) > 90 ||
    (west as number) < -180 || (east as number) > 180 ||
    (north as number) <= (south as number) || (east as number) <= (west as number) ||
    (north as number) - (south as number) > 0.08 ||
    (east as number) - (west as number) > 0.08
  ) {
    return NextResponse.json({ error: "El área solicitada es demasiado grande o no es válida." }, { status: 400 });
  }

  const query = '[out:json][timeout:25];(way["building"](' +
    south + "," + west + "," + north + "," + east +
    '););out geom tags;';
  const endpoints = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter"
  ];

  for (const endpoint of endpoints) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "SOLARIS/0.1 urban sunlight explorer"
        },
        body: "data=" + encodeURIComponent(query),
        next: { revalidate: 45 },
        signal: AbortSignal.timeout(30000)
      });

      if (!response.ok) continue;
      const data = await response.json();
      return NextResponse.json(data, {
        headers: { "Cache-Control": "public, s-maxage=45, stale-while-revalidate=120" }
      });
    } catch {
      // Try the fallback Overpass instance.
    }
  }

  return NextResponse.json(
    { error: "El servicio de datos urbanos no está disponible temporalmente." },
    { status: 503, headers: { "Retry-After": "30" } }
  );
}
