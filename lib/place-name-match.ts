import { distanceMeters } from "@/lib/place-search";

/**
 * Emparejado prudente entre un local de OpenStreetMap (nombre a veces
 * desactualizado) y candidatos de Google Places cercanos: solo se acepta
 * el nombre de Google si el candidato está muy cerca y es de hostelería
 * o su nombre se parece al de OSM. Si no, se conserva el nombre OSM.
 */

export type GooglePlaceCandidate = {
  displayName: string;
  lat: number;
  lng: number;
  types: string[];
};

export const GOOGLE_NAME_MAX_DISTANCE_METERS = 60;

const HOSPITALITY_TYPES = new Set([
  "bar", "restaurant", "cafe", "coffee_shop", "bakery", "pub",
  "meal_takeaway", "meal_delivery", "food_court", "fast_food_restaurant",
  "spanish_restaurant", "tapas_restaurant", "wine_bar", "brewery",
  "ice_cream_shop", "dessert_shop", "tea_house", "diner", "bistro",
  "brunch_restaurant", "breakfast_restaurant", "sandwich_shop",
  "pizza_restaurant", "seafood_restaurant", "steak_house"
]);

const STOP_WORDS = new Set([
  "bar", "cafe", "cafeteria", "restaurante", "restaurant", "taberna",
  "meson", "cerveceria", "terraza", "el", "la", "los", "las", "de",
  "del", "y", "e", "the", "casa", "venta"
]);

export function normalizePlaceName(name: string): string[] {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9ñ ]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

/** Similitud 0–1 por tokens significativos compartidos (Jaccard). */
export function placeNameSimilarity(a: string, b: string): number {
  const tokensA = new Set(normalizePlaceName(a));
  const tokensB = new Set(normalizePlaceName(b));
  if (!tokensA.size || !tokensB.size) return 0;
  let shared = 0;
  for (const token of tokensA) if (tokensB.has(token)) shared += 1;
  return shared / (tokensA.size + tokensB.size - shared);
}

export function isHospitalityPlace(types: string[]): boolean {
  return types.some((type) => HOSPITALITY_TYPES.has(type));
}

export type GoogleNameMatch = {
  googleName: string;
  distanceMeters: number;
  nameSimilarity: number;
};

/**
 * Devuelve el mejor candidato fiable o null. Fiable = a ≤60 m y
 * (hostelería o nombre parecido ≥0,5). Entre fiables gana el más cercano;
 * a igualdad práctica de distancia, el de nombre más parecido.
 */
export function matchGooglePlaceName(
  venue: { name: string; lat: number; lng: number },
  candidates: GooglePlaceCandidate[],
  maxDistanceMeters = GOOGLE_NAME_MAX_DISTANCE_METERS
): GoogleNameMatch | null {
  const reliable = candidates
    .map((candidate) => ({
      candidate,
      distance: distanceMeters(venue.lat, venue.lng, candidate.lat, candidate.lng),
      similarity: placeNameSimilarity(venue.name, candidate.displayName)
    }))
    .filter(({ candidate, distance, similarity }) =>
      candidate.displayName.trim().length > 0 &&
      Number.isFinite(distance) &&
      distance <= maxDistanceMeters &&
      (isHospitalityPlace(candidate.types) || similarity >= 0.5)
    )
    .sort((a, b) => {
      if (Math.abs(a.distance - b.distance) > 10) return a.distance - b.distance;
      return b.similarity - a.similarity || a.distance - b.distance;
    });
  const best = reliable[0];
  if (!best) return null;
  return {
    googleName: best.candidate.displayName.trim(),
    distanceMeters: best.distance,
    nameSimilarity: best.similarity
  };
}
