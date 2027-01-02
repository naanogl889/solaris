export type PlaceSuggestion = {
  id: string;
  mainText: string;
  secondaryText: string;
  source: "google" | "openstreetmap";
  lat?: number;
  lng?: number;
  distanceMeters?: number;
  /** Solo Google: predicción para resolver coordenadas al elegir. */
  googlePrediction?: unknown;
};

export function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = (v: number) => (v * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function formatDistance(meters: number | undefined): string {
  if (meters === undefined || !Number.isFinite(meters)) return "";
  if (meters < 950) return `${Math.round(meters / 10) * 10} m`;
  return `${(meters / 1000).toFixed(1).replace(".", ",")} km`;
}
