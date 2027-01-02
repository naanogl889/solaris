import { distanceMeters, type PlaceSuggestion } from "@/lib/place-search";
import {
  matchGooglePlaceName,
  GOOGLE_NAME_MAX_DISTANCE_METERS,
  type GooglePlaceCandidate
} from "@/lib/place-name-match";

/**
 * Google Places (nuevo Autocomplete Data) como estaba antes: clave pública
 * de navegador leída de variable de entorno, nunca escrita en el código.
 * Sin clave, el buscador sigue con el respaldo gratuito OSM/Photon/Overpass.
 */
export const GOOGLE_MAPS_KEY =
  process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY?.trim() ||
  process.env.NEXT_PUBLIC_GOOGLE_MAPS_DEMO_KEY?.trim() ||
  "";

type GooglePlacePrediction = {
  placeId?: string;
  text?: { text?: string };
  mainText?: { text?: string };
  secondaryText?: { text?: string };
  distanceMeters?: number;
  toPlace: () => {
    fetchFields: (request: { fields: string[] }) => Promise<unknown>;
    displayName?: string;
    formattedAddress?: string;
    location?: { lat: number | (() => number); lng: number | (() => number) };
  };
};

type GoogleNearbyPlace = {
  displayName?: string;
  types?: string[];
  location?: { lat: number | (() => number); lng: number | (() => number) };
};

type PlacesLibrary = {
  Place?: {
    searchNearby: (request: Record<string, unknown>) => Promise<{ places: GoogleNearbyPlace[] }>;
  };
  AutocompleteSuggestion: {
    fetchAutocompleteSuggestions: (request: Record<string, unknown>) => Promise<{
      suggestions: Array<{ placePrediction?: GooglePlacePrediction }>;
    }>;
  };
  AutocompleteSessionToken: new () => unknown;
};

type GoogleWindow = {
  google?: { maps?: { importLibrary?: (library: string) => Promise<unknown> } };
};

let scriptPromise: Promise<void> | null = null;
let placesLibraryPromise: Promise<PlacesLibrary> | null = null;
let sessionToken: unknown = null;

function loadGoogleMapsScript(apiKey: string): Promise<void> {
  const mapsWindow = window as unknown as GoogleWindow;
  if (mapsWindow.google?.maps?.importLibrary) return Promise.resolve();
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.dataset.solarisGoogleMaps = "true";
    script.src =
      "https://maps.googleapis.com/maps/api/js?key=" +
      encodeURIComponent(apiKey) +
      "&v=weekly&libraries=places&loading=async&callback=__solarisGoogleReady";
    script.async = true;
    script.defer = true;
    script.referrerPolicy = "strict-origin-when-cross-origin";
    const timeout = window.setTimeout(() => {
      scriptPromise = null;
      script.remove();
      reject(new Error("Google Maps no respondió en 12 segundos."));
    }, 12000);
    (window as unknown as Record<string, unknown>).__solarisGoogleReady = () => {
      window.clearTimeout(timeout);
      resolve();
    };
    script.onload = () => {
      if ((window as unknown as GoogleWindow).google?.maps?.importLibrary) {
        window.clearTimeout(timeout);
        resolve();
      }
    };
    script.onerror = () => {
      window.clearTimeout(timeout);
      scriptPromise = null;
      reject(new Error("No se pudo cargar Google Maps. Comprueba la clave y el dominio autorizado."));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

async function getPlacesLibrary(): Promise<PlacesLibrary> {
  if (!GOOGLE_MAPS_KEY) throw new Error("Sin clave de Google Maps.");
  if (!placesLibraryPromise) {
    placesLibraryPromise = (async () => {
      await loadGoogleMapsScript(GOOGLE_MAPS_KEY);
      const importLibrary = (window as unknown as GoogleWindow).google?.maps?.importLibrary;
      if (!importLibrary) throw new Error("No está disponible la biblioteca de Google Maps.");
      return (await importLibrary("places")) as PlacesLibrary;
    })().catch((error) => {
      placesLibraryPromise = null;
      throw error;
    });
  }
  return placesLibraryPromise;
}

export async function fetchGoogleSuggestions(
  input: string,
  center: { lat: number; lng: number }
): Promise<PlaceSuggestion[]> {
  const places = await getPlacesLibrary();
  if (!sessionToken) sessionToken = new places.AutocompleteSessionToken();
  const { suggestions } = await places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
    input,
    sessionToken,
    language: "es",
    region: "es",
    origin: center,
    locationBias: {
      center,
      radius: 30000
    }
  });
  return suggestions
    .map((suggestion) => suggestion.placePrediction)
    .filter((prediction): prediction is GooglePlacePrediction => Boolean(prediction))
    .slice(0, 6)
    .map((prediction, index) => ({
      id: prediction.placeId || `google-${index}`,
      mainText: prediction.mainText?.text || prediction.text?.text || "Lugar",
      secondaryText: prediction.secondaryText?.text || "",
      source: "google" as const,
      distanceMeters: prediction.distanceMeters,
      googlePrediction: prediction
    }));
}

export async function resolveGoogleSuggestion(
  suggestion: PlaceSuggestion,
  center: { lat: number; lng: number }
): Promise<{ lat: number; lng: number; name: string; address: string }> {
  const prediction = suggestion.googlePrediction as GooglePlacePrediction | undefined;
  if (!prediction) throw new Error("Sugerencia de Google no válida.");
  const place = prediction.toPlace();
  await place.fetchFields({ fields: ["displayName", "formattedAddress", "location"] });
  // La sesión de autocompletado termina al elegir: token nuevo para la próxima.
  sessionToken = null;
  const location = place.location;
  if (!location) throw new Error("Google no ha devuelto la ubicación de ese lugar.");
  const lat = typeof location.lat === "function" ? location.lat() : location.lat;
  const lng = typeof location.lng === "function" ? location.lng() : location.lng;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new Error("Coordenadas de Google no válidas.");
  void distanceMeters(center.lat, center.lng, lat, lng);
  return { lat, lng, name: place.displayName || suggestion.mainText, address: place.formattedAddress || suggestion.secondaryText || "" };
}

/**
 * Nombre actual en Google de un local OSM (los nombres OSM a veces son
 * antiguos). Una llamada Places Nearby por local, con caché en memoria y
 * sessionStorage (incluidos los «sin coincidencia») para no gastar cuota
 * repitiendo. Sin clave o ante cualquier fallo devuelve null y se queda
 * el nombre OSM. La coincidencia exige ≤60 m y hostelería o nombre
 * parecido (ver lib/place-name-match.ts).
 */
const googleNameCache = new Map<string, string | null>();
const GOOGLE_NAME_CACHE_PREFIX = "solaris-google-name:v1:";

function googleNameCacheKey(venue: { id: string; lat: number; lng: number }): string {
  return GOOGLE_NAME_CACHE_PREFIX + venue.id + ":" + venue.lat.toFixed(5) + "," + venue.lng.toFixed(5);
}

function readCachedGoogleName(key: string): string | null | undefined {
  if (googleNameCache.has(key)) return googleNameCache.get(key);
  try {
    const raw = window.sessionStorage.getItem(key);
    if (raw !== null) {
      const value = raw === "" ? null : raw;
      googleNameCache.set(key, value);
      return value;
    }
  } catch { /* sessionStorage no disponible: solo memoria */ }
  return undefined;
}

function writeCachedGoogleName(key: string, value: string | null): void {
  googleNameCache.set(key, value);
  try {
    window.sessionStorage.setItem(key, value ?? "");
  } catch { /* sin persistencia de sesión, no pasa nada */ }
}

export function hasGoogleMapsKey(): boolean {
  return GOOGLE_MAPS_KEY.length > 0;
}

export async function fetchGooglePlaceName(venue: {
  id: string;
  name: string;
  lat: number;
  lng: number;
}): Promise<string | null> {
  if (!GOOGLE_MAPS_KEY) return null;
  const key = googleNameCacheKey(venue);
  const cached = readCachedGoogleName(key);
  if (cached !== undefined) return cached;
  const places = await getPlacesLibrary();
  if (!places.Place?.searchNearby) return null;
  const { places: found } = await places.Place.searchNearby({
    fields: ["displayName", "location", "types"],
    locationRestriction: {
      center: { lat: venue.lat, lng: venue.lng },
      radius: GOOGLE_NAME_MAX_DISTANCE_METERS
    },
    includedTypes: ["restaurant", "bar", "cafe", "bakery"],
    maxResultCount: 5,
    rankPreference: "DISTANCE",
    language: "es",
    region: "es"
  });
  const candidates: GooglePlaceCandidate[] = (found ?? [])
    .map((place) => {
      const location = place.location;
      if (!location || !place.displayName) return null;
      const lat = typeof location.lat === "function" ? location.lat() : location.lat;
      const lng = typeof location.lng === "function" ? location.lng() : location.lng;
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      return { displayName: place.displayName, lat, lng, types: place.types ?? [] };
    })
    .filter((candidate): candidate is GooglePlaceCandidate => Boolean(candidate));
  const match = matchGooglePlaceName(venue, candidates);
  const googleName = match?.googleName ?? null;
  writeCachedGoogleName(key, googleName);
  return googleName;
}
