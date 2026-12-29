import { NextRequest, NextResponse } from "next/server";

export const revalidate = 60;

type Place = { lat: string; lon: string; display_name: string; kind?: string };

function normalize(value: string): string {
  return value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/^(el|la|los|las|bar|cafeteria|restaurante)\s+/, "").trim();
}

function score(query: string, place: Place): number {
  const q = normalize(query);
  const name = normalize(place.display_name.split(",")[0] ?? "");
  let value = 0;
  if (name === q) value += 100;
  else if (name.startsWith(q) || q.startsWith(name)) value += 70;
  else if (name.includes(q) || q.includes(name)) value += 50;
  else {
    const words = q.split(/\s+/).filter((w) => w.length > 2);
    value += words.filter((w) => name.includes(w)).length * 15;
  }
  if (place.kind && /bar|pub|cafe|restaurant|amenity|shop|tourism|leisure/.test(place.kind)) value += 20;
  return value;
}

async function searchPhoton(query: string, lat: number | null, lng: number | null): Promise<Place[]> {
  const url = new URL("https://photon.komoot.io/api/");
  url.searchParams.set("q", query);
  url.searchParams.set("limit", "10");
  url.searchParams.set("lang", "es");
  if (lat !== null && lng !== null) {
    url.searchParams.set("lat", String(lat));
    url.searchParams.set("lon", String(lng));
  }
  const response = await fetch(url, {
    headers: { "User-Agent": "SOLARIS/0.3 urban sunlight explorer" },
    next: { revalidate: 60 },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) return [];
  const data = await response.json() as {
    features?: Array<{
      geometry?: { coordinates?: [number, number] };
      properties?: Record<string, string | undefined>;
    }>;
  };
  const places: Place[] = [];
  for (const feature of data.features ?? []) {
    const coords = feature.geometry?.coordinates;
    const props = feature.properties ?? {};
    if (!coords || props.countrycode?.toUpperCase() !== "ES") continue;
    const label = [props.name, props.street, props.city || props.county, props.state]
      .filter(Boolean).join(", ");
    if (!label) continue;
    places.push({
      lat: String(coords[1]),
      lon: String(coords[0]),
      display_name: label,
      kind: [props.osm_key, props.osm_value].filter(Boolean).join(":")
    });
  }
  return places;
}

async function searchNominatim(query: string, lat: number | null, lng: number | null): Promise<Place[]> {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "10");
  url.searchParams.set("accept-language", "es");
  url.searchParams.set("countrycodes", "es");
  if (lat !== null && lng !== null) {
    const d = 0.35;
    url.searchParams.set("viewbox", `${lng - d},${lat + d},${lng + d},${lat - d}`);
    url.searchParams.set("bounded", "0");
  }
  url.searchParams.set("q", query);
  const response = await fetch(url, {
    headers: {
      "User-Agent": "SOLARIS/0.3 urban sunlight explorer",
      "Accept-Language": "es"
    },
    next: { revalidate: 60 },
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) return [];
  const results = await response.json() as Array<{
    lat: string; lon: string; display_name: string; class?: string; type?: string;
  }>;
  return results.map((r) => ({
    lat: r.lat, lon: r.lon, display_name: r.display_name,
    kind: [r.class, r.type].filter(Boolean).join(":")
  }));
}

export async function GET(request: NextRequest) {
  const query = (request.nextUrl.searchParams.get("q") || "").trim();
  if (query.length < 2 || query.length > 120) {
    return NextResponse.json({ error: "Introduce una búsqueda de entre 2 y 120 caracteres." }, { status: 400 });
  }
  const latRaw = Number(request.nextUrl.searchParams.get("lat"));
  const lngRaw = Number(request.nextUrl.searchParams.get("lng"));
  const lat = Number.isFinite(latRaw) && Math.abs(latRaw) <= 90 ? latRaw : null;
  const lng = Number.isFinite(lngRaw) && Math.abs(lngRaw) <= 180 ? lngRaw : null;
  try {
    const [photon, nominatim] = await Promise.all([
      searchPhoton(query, lat, lng).catch(() => [] as Place[]),
      searchNominatim(query, lat, lng).catch(() => [] as Place[])
    ]);
    const seen = new Set<string>();
    const merged = [...photon, ...nominatim].filter((place) => {
      const key = `${Number(place.lat).toFixed(4)},${Number(place.lon).toFixed(4)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    merged.sort((a, b) => score(query, b) - score(query, a));
    return NextResponse.json(merged.slice(0, 6), {
      headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=180" }
    });
  } catch {
    return NextResponse.json({ error: "No se ha podido completar la búsqueda." }, { status: 503 });
  }
}
