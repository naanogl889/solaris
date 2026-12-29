import { NextRequest, NextResponse } from "next/server";

export const revalidate = 60;

type Place = {
  lat: string;
  lon: string;
  display_name: string;
  kind?: string;
  mainText?: string;
  secondaryText?: string;
  source?: "openstreetmap";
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

async function searchOverpassNames(query: string, lat: number | null, lng: number | null, radius = 35000): Promise<Place[]> {
  if (lat === null || lng === null) return [];
  const term = normalize(query);
  if (term.length < 3) return [];
  const pattern = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").split(/\s+/).join(".*");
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



type PlaceCategory = {
  key: string;
  tags: Array<{ key: string; value: string }>;
};

const PLACE_CATEGORIES: Array<{ pattern: RegExp; category: PlaceCategory }> = [
  { pattern: /^(?:restaurantes?|restaurants?|sitios para comer|donde comer)$/i, category: { key: "restaurant", tags: [{ key: "amenity", value: "restaurant|fast_food" }] } },
  { pattern: /^(?:cafeter[ií]as?|caf[eé]s?|coffee shops?)$/i, category: { key: "cafe", tags: [{ key: "amenity", value: "cafe" }] } },
  { pattern: /^(?:gimnasios?|gyms?|centros? fitness|fitness)$/i, category: { key: "gym", tags: [{ key: "leisure", value: "fitness_centre|sports_centre" }, { key: "amenity", value: "gym" }] } },
  { pattern: /^(?:bares?|pubs?|cervecer[ií]as?)$/i, category: { key: "bar", tags: [{ key: "amenity", value: "bar|pub" }] } },
  { pattern: /^(?:farmacias?|pharmacies)$/i, category: { key: "pharmacy", tags: [{ key: "amenity", value: "pharmacy" }] } },
  { pattern: /^(?:supermercados?|supermarkets)$/i, category: { key: "supermarket", tags: [{ key: "shop", value: "supermarket" }] } },
  { pattern: /^(?:panader[ií]as?|bakeries)$/i, category: { key: "bakery", tags: [{ key: "shop", value: "bakery" }] } }
];

function splitAreaSuffix(query: string): { term: string; area: string } {
  const match = query.trim().match(/^(.+?)\\s+(?:en|por|cerca de|near)\\s+(.+)$/i);
  return match
    ? { term: match[1].trim(), area: match[2].trim() }
    : { term: query.trim(), area: "" };
}

function findPlaceCategory(term: string): PlaceCategory | null {
  const normalized = normalize(term);
  const match = PLACE_CATEGORIES.find((entry) => entry.pattern.test(normalized));
  return match?.category ?? null;
}

async function resolveAreaCenter(
  area: string,
  fallback: { lat: number; lng: number }
): Promise<{ lat: number; lng: number }> {
  if (!area) return fallback;
  const url = new URL("https://photon.komoot.io/api/");
  url.searchParams.set("q", area + ", Sevilla, España");
  url.searchParams.set("limit", "6");
  url.searchParams.set("lang", "es");
  url.searchParams.set("lat", String(fallback.lat));
  url.searchParams.set("lon", String(fallback.lng));
  const response = await fetch(url, {
    headers: { "User-Agent": "SOLARIS/0.5 place search" },
    next: { revalidate: 300 },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) return fallback;
  const data = await response.json() as {
    features?: Array<{
      geometry?: { coordinates?: [number, number] };
      properties?: Record<string, string | undefined>;
    }>;
  };
  const features = (data.features ?? []).filter((feature) =>
    feature.properties?.countrycode?.toUpperCase() === "ES" &&
    Array.isArray(feature.geometry?.coordinates)
  );
  const preferred = features.find((feature) => {
    const properties = feature.properties ?? {};
    return properties.osm_key === "place" ||
      /^(?:city|town|village|suburb|neighbourhood|hamlet|municipality)$/i.test(properties.type || properties.osm_value || "");
  });
  const selected = preferred ?? features[0];
  const coordinates = selected?.geometry?.coordinates;
  if (!coordinates || !Number.isFinite(coordinates[0]) || !Number.isFinite(coordinates[1])) return fallback;
  return { lng: coordinates[0], lat: coordinates[1] };
}

async function searchOverpassCategory(
  category: PlaceCategory,
  lat: number,
  lng: number,
  area: string
): Promise<Place[]> {
  const radius = /triana|barrio|neighbourhood/i.test(area) ? 3000
    : /mairena|tomares|bormujos|gelves|castilleja/i.test(area) ? 5500
      : 9000;
  const filters = category.tags.map((tag) =>
    'nwr(around:' + radius + ',' + lat + ',' + lng + ')["' + tag.key + '"~"^(' + tag.value + ')$"];'
  ).join("\\n");
  const query = "[out:json][timeout:8];(" + filters + ");out center tags 60;";

  for (const endpoint of [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter"
  ]) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "SOLARIS/0.5 place search"
        },
        body: "data=" + encodeURIComponent(query),
        signal: AbortSignal.timeout(6000)
      });
      if (!response.ok) continue;
      const data = await response.json() as { elements?: Array<Record<string, unknown>> };
      const places: Place[] = [];
      for (const element of data.elements ?? []) {
        const tags = (element.tags ?? {}) as Record<string, string>;
        const point = element.center as { lat?: number; lon?: number } | undefined;
        const elementLat = element.lat ?? point?.lat;
        const elementLng = element.lon ?? point?.lon;
        if (typeof elementLat !== "number" || typeof elementLng !== "number") continue;
        const name = tags.name || tags.brand || tags.operator;
        if (!name) continue;
        const street = [tags["addr:street"], tags["addr:housenumber"]].filter(Boolean).join(" ");
        const locality = tags["addr:suburb"] || tags["addr:city"] || tags["addr:town"] || area;
        const address = [street, locality].filter(Boolean).join(", ");
        const kind = category.tags.map((tag) => tag.key + ":" + (tags[tag.key] || tag.value)).join(" ");
        places.push({
          lat: String(elementLat),
          lon: String(elementLng),
          display_name: [name, address].filter(Boolean).join(", "),
          mainText: name,
          secondaryText: address || category.key,
          kind,
          source: "openstreetmap"
        });
      }
      if (places.length) {
        places.sort((a, b) =>
          distanceMeters(lat, lng, Number(a.lat), Number(a.lon)) -
          distanceMeters(lat, lng, Number(b.lat), Number(b.lon))
        );
        return places.slice(0, 10);
      }
    } catch {
      // Try the next Overpass mirror, then return an empty result.
    }
  }
  return [];
}

const JARAMILLO_LISTINGS = [
  {
    name: "Cervecería-Cafetería Jaramillo",
    address: "Rotonda de Santa Eufemia, 71, 41940 Tomares, Sevilla, España",
    searchTerms: ["Cervecería-Cafetería Jaramillo, Tomares, Sevilla", "Rotonda de Santa Eufemia, 71, Tomares, Sevilla"]
  },
  {
    name: "Restaurante Jaramillo",
    address: "Rotonda de la Era, 1, 41940 Tomares, Sevilla, España",
    searchTerms: ["Restaurante Jaramillo, Tomares, Sevilla", "Rotonda de la Era, 1, Tomares, Sevilla"]
  }
];

async function searchKnownJaramilloListings(query: string, lat: number | null, lng: number | null): Promise<Place[]> {
  if (!normalize(query).includes("jaramillo") || lat === null || lng === null) return [];
  // Only surface these Tomares businesses when the map is nearby.
  if (distanceMeters(lat, lng, 37.374, -6.045) > 40000) return [];

  const results = await Promise.all(JARAMILLO_LISTINGS.map(async (listing) => {
    let candidate: Place | undefined;
    for (const searchTerm of listing.searchTerms) {
      const photon = await searchPhoton(searchTerm, lat, lng).catch(() => [] as Place[]);
      candidate = photon.find((place) => /tomares/i.test(place.display_name));
      if (candidate) break;
    }
    if (!candidate) return null;
    return {
      ...candidate,
      display_name: `${listing.name}, ${listing.address}`,
      mainText: listing.name,
      secondaryText: listing.address,
      kind: "amenity:restaurant",
      source: "openstreetmap" as const
    };
  }));

  return results.filter((place) => place !== null) as Place[];
}

export async function GET(request: NextRequest) {
  const query = (request.nextUrl.searchParams.get("q") || "").trim();
  if (query.length < 3 || query.length > 120) {
    return NextResponse.json({ error: "Introduce una búsqueda de entre 3 y 120 caracteres." }, { status: 400 });
  }

  const latRaw = Number(request.nextUrl.searchParams.get("lat"));
  const lngRaw = Number(request.nextUrl.searchParams.get("lng"));
  const lat = Number.isFinite(latRaw) && Math.abs(latRaw) <= 90 ? latRaw : null;
  const lng = Number.isFinite(lngRaw) && Math.abs(lngRaw) <= 180 ? lngRaw : null;

  try {
    const { term, area } = splitAreaSuffix(query);
    const fallbackCenter = lat !== null && lng !== null ? { lat, lng } : { lat: 37.3886, lng: -5.9915 };
    const center = area ? await resolveAreaCenter(area, fallbackCenter).catch(() => fallbackCenter) : fallbackCenter;

    // Category search: use OSM amenity/shop tags instead of treating "cafés en Triana"
    // as a literal business name. This keeps the free fallback useful for discovery.
    const category = findPlaceCategory(term);
    if (category) {
      const results = await searchOverpassCategory(category, center.lat, center.lng, area)
        .catch(() => [] as Place[]);
      return NextResponse.json(results, {
        headers: { "Cache-Control": "public, s-maxage=120, stale-while-revalidate=300" }
      });
    }

    // Named-place search: Photon provides quick type-ahead; Overpass fills brand/name gaps.
    const searchTerm = term || query;
    const photon = await searchPhoton(searchTerm, center.lat, center.lng).catch(() => [] as Place[]);
    const knownJaramillo = await searchKnownJaramilloListings(searchTerm, center.lat, center.lng).catch(() => [] as Place[]);
    const primaryResults = [...knownJaramillo, ...photon];
    const overpassRadius = area ? (/triana|barrio/i.test(area) ? 5000 : 12000) : 35000;
    const overpass = searchTerm.length >= 4 && primaryResults.length < 5
      ? await searchOverpassNames(searchTerm, center.lat, center.lng, overpassRadius).catch(() => [] as Place[])
      : [];

    const seen = new Set<string>();
    const merged = [...knownJaramillo, ...overpass, ...photon].filter((place) => {
      const coordinates = Number.isFinite(Number(place.lat)) && Number.isFinite(Number(place.lon))
        ? `${Number(place.lat).toFixed(4)},${Number(place.lon).toFixed(4)}`
        : "no-coordinates";
      const coordKey = coordinates + ":" + normalize(place.mainText || place.display_name);
      if (seen.has(coordKey)) return false;
      seen.add(coordKey);
      return true;
    });

    merged.sort((a, b) => score(searchTerm, b, center.lat, center.lng) - score(searchTerm, a, center.lat, center.lng));
    return NextResponse.json(merged.slice(0, 8), {
      headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=180" }
    });
  } catch {
    return NextResponse.json({ error: "No se ha podido completar la búsqueda." }, { status: 503 });
  }
}
