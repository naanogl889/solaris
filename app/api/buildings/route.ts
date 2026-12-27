import { NextRequest, NextResponse } from "next/server";

export const revalidate = 1800;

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

  // Race both public Overpass instances. The first successful response wins,
  // so a slow primary server no longer delays trying the fallback for 30 s.
  const requests = endpoints.map(async (endpoint) => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "SOLARIS/0.2 urban sunlight explorer"
      },
      body: "data=" + encodeURIComponent(query),
      next: { revalidate: 1800 },
      signal: AbortSignal.timeout(12000)
    });

    if (!response.ok) {
      throw new Error("Overpass endpoint returned " + response.status);
    }
    return response.json();
  });

  try {
    const data = await Promise.any(requests);
    return NextResponse.json(data, {
      headers: { "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=86400" }
    });
  } catch {
    return NextResponse.json(
      { error: "El servicio de datos urbanos no está disponible temporalmente." },
      { status: 503, headers: { "Retry-After": "15" } }
    );
  }
}
