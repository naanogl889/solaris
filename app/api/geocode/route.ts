import { NextRequest, NextResponse } from "next/server";

export const revalidate = 60;

export async function GET(request: NextRequest) {
  const query = (request.nextUrl.searchParams.get("q") || "").trim();
  if (query.length < 3 || query.length > 120) {
    return NextResponse.json({ error: "Introduce una búsqueda de entre 3 y 120 caracteres." }, { status: 400 });
  }

  try {
    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("limit", "1");
    url.searchParams.set("accept-language", "es");
    url.searchParams.set("countrycodes", "es");
    // Do not bias every search towards the initial demo city: SOLARIS covers Spain.
    url.searchParams.set("q", query);

    const response = await fetch(url, {
      headers: {
        "User-Agent": "SOLARIS/0.1 urban sunlight explorer",
        "Accept-Language": "es"
      },
      next: { revalidate: 60 },
      signal: AbortSignal.timeout(12000)
    });

    if (!response.ok) {
      return NextResponse.json({ error: "El buscador de direcciones no responde." }, { status: 503 });
    }

    const results = await response.json() as Array<{ lat: string; lon: string; display_name: string }>;
    return NextResponse.json(
      results.slice(0, 1),
      { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=180" } }
    );
  } catch {
    return NextResponse.json({ error: "No se ha podido completar la búsqueda." }, { status: 503 });
  }
}
