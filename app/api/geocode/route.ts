import { NextRequest, NextResponse } from "next/server";

export const revalidate = 60;

type Place = {
  lat: string;
  lon: string;
  display_name: string;
  kind?: string;
  placeId?: string;
  mainText?: string;
  secondaryText?: string;
  source?: "google" | "openstreetmap";
};

function normalize(value: string): string {
  return value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9ñ\s]/g, " ")
    .replace(/^(?:el|la|los|las|bar|pub|cafeteria|restaurante)\s+/, "")
    .replace(/\s+/g, " ").trim();
}

function score(query: string, place: Place, lat: number | null, lng: number | null): number {
  const q = normalize(query);
  const name = normalize(place.mainText || place.display_name.split(",")[0] || "");
  let value = 0;
  if (name === q) value += 140;
  else if (name.startsWith(q)) value += 105;
  else if (name.includes(q) || q.includes(name)) value += 75;
  else {
    const words = q.split(/\s+/).filter((word) => word.length > 2);
    value += words.filter((word) => name.includes(word)).length * 18;
  }
  if (/amenity:(bar|pub|cafe|restaurant|fast_food)|shop:|tourism:|leisure:/.test(place.kind || "")) value += 35;
  if (lat !== null && lng !== null) {
    const distance = distanceMeters(lat, lng, Number(place.lat), Number(place.lon));
    if (Number.isFinite(distance)) value += Math.max(0, 24 - distance / 1400);
  }
  return value;
}

function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const radians = (value: number) => value * Math.PI / 180;
  const dLat = radians(lat2 - lat1);
  const dLon = radians(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function searchGooglePlaces(query: string, lat: number | null, lng: number | null): Promise<Place[]> {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) return [];

  try {
    const body: Record<string, unknown> = {
      input: query,
      languageCode: "es",
      regionCode: "ES"
    };
    if (lat !== null && lng !== null) {
      body.locationBias = {
        circle: { center: { latitude: lat, longitude: lng }, radius: 35000 }
      };
    }

    const response = await fetch("https://places.googleapis.com/v1/places:autocomplete", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": "suggestions.placePrediction.placeId,suggestions.placePrediction.text,suggestions.placePrediction.structuredFormat,suggestions.placePrediction.types"
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(9000),
      cache: "no-store"
    });
    if (!response.ok) return [];

    const data = await response.json() as {
      suggestions?: Array<{
        placePrediction?: {
          placeId?: string;
          text?: { text?: string };
          structuredFormat?: {
            mainText?: { text?: string };
            secondaryText?: { text?: string };
          };
          types?: string[];
        };
      }>;
    };

    return (data.suggestions ?? []).flatMap((suggestion) => {
      const prediction = suggestion.placePrediction;
      if (!prediction?.placeId) return [];
      const mainText = prediction.structuredFormat?.mainText?.text || prediction.text?.text || "Lugar";
      const secondaryText = prediction.structuredFormat?.secondaryText?.text || "";
      return [{
        lat: "",
        lon: "",
        placeId: prediction.placeId,
        mainText,
        secondaryText,
        display_name: [mainText, secondaryText].filter(Boolean).join(", "),
        kind: (prediction.types ?? []).join(":"),
        source: "google" as const
      }];
    }).slice(0, 5);
  } catch {
    return [];
  }
}

async function searchPhoton(query: string, lat: number | null, lng: number | null): Promise<Place[]> {
  const url = new URL("https://photon.komoot.io/api/");
  url.searchParams.set("q", normalize(query) || query);
  url.searchParams.set("limit", "12");
  url.searchParams.set("lang", "es");
  if (lat !== null && lng !== null) {
    url.searchParams.set("lat", String(lat));
    url.searchParams.set("lon", String(lng));
  }
  const response = await fetch(url, {
    headers: { "User-Agent": "SOLARIS/0.4 place search" },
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
    const label = [props.name, props.street, props.housenumber, props.city || props.county, props.state]
      .filter(Boolean).join(", ");
    if (!label) continue;
    places.push({
      lat: String(coords[1]),
      lon: String(coords[0]),
      display_name: label,
      mainText: props.name || label,
      secondaryText: [props.street, props.city || props.county].filter(Boolean).join(", "),
      kind: [props.osm_key, props.osm_value].filter(Boolean).join(":"),
      source: "openstreetmap"
    });
  }
  return places;
}

async function searchNominatim(query: string, lat: number | null, lng: number | null): Promise<Place[]> {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "12");
  url.searchParams.set("accept-language", "es");
  url.searchParams.set("countrycodes", "es");
  if (lat !== null && lng !== null) {
    const d = 0.45;
    url.searchParams.set("viewbox", `${lng - d},${lat + d},${lng + d},${lat - d}`);
    url.searchParams.set("bounded", "0");
  }
  url.searchParams.set("q", normalize(query) || query);
  const response = await fetch(url, {
    headers: {
      "User-Agent": "SOLARIS/0.4 place search",
      "Accept-Language": "es"
    },
    next: { revalidate: 60 },
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) return [];
  const results = await response.json() as Array<{
    lat: string; lon: string; display_name: string; class?: string; type?: string;
    name?: string; address?: Record<string, string>;
  }>;
  return results.map((result) => ({
    lat: result.lat,
    lon: result.lon,
    display_name: result.display_name,
    mainText: result.name || result.display_name.split(",")[0],
    secondaryText: result.display_name.split(",").slice(1, 3).join(",").trim(),
    kind: [result.class, result.type].filter(Boolean).join(":"),
    source: "openstreetmap"
  }));
}

async function searchOverpassNames(query: string, lat: number | null, lng: number | null): Promise<Place[]> {
  if (lat === null || lng === null) return [];
  const term = normalize(query);
  if (term.length < 3) return [];
  const pattern = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").split(/\s+/).join(".*");
  const radius = 35000;
  const filters = ["name", "brand", "alt_name", "official_name"]
    .map((key) => `nwr(around:${radius},${lat},${lng})["${key}"~"${pattern}",i];`)
    .join("\n");
  const overpassQuery = `[out:json][timeout:18];(${filters});out center tags;`;

  for (const endpoint of [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter"
  ]) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "SOLARIS/0.4 place search"
        },
        body: "data=" + encodeURIComponent(overpassQuery),
        signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) continue;
      const data = await response.json() as { elements?: Array<Record<string, unknown>> };
      const places: Place[] = [];
      for (const element of data.elements ?? []) {
        const tags = (element.tags ?? {}) as Record<string, string>;
        const elementLat = element.lat ?? (element.center as { lat?: number } | undefined)?.lat;
        const elementLng = element.lon ?? (element.center as { lon?: number } | undefined)?.lon;
        const name = tags.name || tags.brand || tags.alt_name || tags.official_name;
        if (!name || typeof elementLat !== "number" || typeof elementLng !== "number") continue;
        const city = tags["addr:city"] || tags["addr:town"] || tags["addr:suburb"] || tags["addr:municipality"] || "";
        const street = [tags["addr:street"], tags["addr:housenumber"]].filter(Boolean).join(" ");
        const address = [street, tags["addr:postcode"], city].filter(Boolean).join(", ");
        const displayName = [name, address].filter(Boolean).join(", ");
        const kind = [
          tags.amenity && `amenity:${tags.amenity}`,
          tags.shop && `shop:${tags.shop}`,
          tags.tourism && `tourism:${tags.tourism}`,
          tags.leisure && `leisure:${tags.leisure}`
        ].filter(Boolean).join(" ");
        places.push({
          lat: String(elementLat),
          lon: String(elementLng),
          display_name: displayName,
          mainText: name,
          secondaryText: address,
          kind,
          source: "openstreetmap"
        });
      }
      if (places.length) return places;
    } catch {
      // Continue with the next Overpass mirror.
    }
  }
  return [];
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
    const google = await searchGooglePlaces(query, lat, lng);
    if (google.length) {
      return NextResponse.json(google, {
        headers: { "Cache-Control": "private, no-store" }
      });
    }

    const [photon, nominatim, overpass] = await Promise.all([
      searchPhoton(query, lat, lng).catch(() => [] as Place[]),
      searchNominatim(query, lat, lng).catch(() => [] as Place[]),
      searchOverpassNames(query, lat, lng).catch(() => [] as Place[])
    ]);

    const seen = new Set<string>();
    const merged = [...overpass, ...photon, ...nominatim].filter((place) => {
      const coordKey = Number.isFinite(Number(place.lat)) && Number.isFinite(Number(place.lon))
        ? `${Number(place.lat).toFixed(4)},${Number(place.lon).toFixed(4)}`
        : normalize(place.display_name);
      if (seen.has(coordKey)) return false;
      seen.add(coordKey);
      return true;
    });

    merged.sort((a, b) => score(query, b, lat, lng) - score(query, a, lat, lng));
    return NextResponse.json(merged.slice(0, 6), {
      headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=180" }
    });
  } catch {
    return NextResponse.json({ error: "No se ha podido completar la búsqueda." }, { status: 503 });
  }
}
