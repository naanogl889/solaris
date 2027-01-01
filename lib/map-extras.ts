import * as turf from "@turf/turf";
import Supercluster from "supercluster";
import { cellToBoundary, latLngToCell } from "h3-js";
import {
  getSolarMetrics,
  isPointInBuildingShadow,
  isPointInsideBuildingFootprint,
  type BuildingFeature
} from "@/lib/solar";

export type SunGridPoint = { lng: number; lat: number; sunHours: number; sunNow: boolean };

/** Turf: superficie real (m²) y centroide de la zona dibujada. */
export function drawnAreaStats(vertices: number[][]): { areaM2: number; centroid: [number, number] } | null {
  if (vertices.length < 3) return null;
  const polygon = turf.polygon([[...vertices, vertices[0]]]);
  const centre = turf.centroid(polygon).geometry.coordinates;
  return { areaM2: turf.area(polygon), centroid: [centre[0], centre[1]] };
}

/** Turf: distancia en metros entre dos puntos [lng, lat]. */
export function distanceMeters(a: number[], b: number[]): number {
  return turf.distance(turf.point(a), turf.point(b), { units: "meters" });
}

/**
 * Rejilla de horas de sol estimadas alrededor de un centro: para cada punto
 * muestrea el día cada hora y comprueba sombra de edificios. Alimenta las
 * columnas de calor deck.gl y los hexágonos H3.
 */
export function computeSunGrid(
  centre: { lng: number; lat: number },
  buildings: BuildingFeature[],
  dayStart: Date,
  now: Date,
  radiusMeters = 420,
  steps = 13
): SunGridPoint[] {
  if (!buildings.length) return [];
  const points: SunGridPoint[] = [];
  const latStep = (radiusMeters * 2) / 110574 / (steps - 1);
  const lngStep = (radiusMeters * 2) / (111320 * Math.cos((centre.lat * Math.PI) / 180)) / (steps - 1);
  const hourly: ReturnType<typeof getSolarMetrics>[] = [];
  for (let h = 5; h <= 22; h += 1) {
    hourly.push(getSolarMetrics(new Date(dayStart.getTime() + h * 3600_000), centre.lat, centre.lng));
  }
  const nowMetrics = getSolarMetrics(now, centre.lat, centre.lng);
  for (let i = 0; i < steps; i += 1) {
    for (let j = 0; j < steps; j += 1) {
      const lng = centre.lng + (i - (steps - 1) / 2) * lngStep;
      const lat = centre.lat + (j - (steps - 1) / 2) * latStep;
      if (isPointInsideBuildingFootprint(lng, lat, buildings)) continue;
      let sunHours = 0;
      for (const metrics of hourly) {
        if (metrics.elevation > 0 && !isPointInBuildingShadow(lng, lat, buildings, metrics)) sunHours += 1;
      }
      points.push({
        lng, lat, sunHours,
        sunNow: nowMetrics.elevation > 0 && !isPointInBuildingShadow(lng, lat, buildings, nowMetrics)
      });
    }
  }
  return points;
}

/** H3: agrega la rejilla en hexágonos (res. 10 ≈ 65 m de arista) coloreables. */
export function sunGridToH3GeoJSON(points: SunGridPoint[]): GeoJSON.FeatureCollection {
  const cells = new Map<string, { total: number; count: number }>();
  for (const point of points) {
    const cell = latLngToCell(point.lat, point.lng, 10);
    const entry = cells.get(cell) ?? { total: 0, count: 0 };
    entry.total += point.sunHours;
    entry.count += 1;
    cells.set(cell, entry);
  }
  return {
    type: "FeatureCollection",
    features: [...cells.entries()].map(([cell, entry]) => ({
      type: "Feature" as const,
      properties: { sunHours: entry.total / entry.count },
      geometry: { type: "Polygon" as const, coordinates: [cellToBoundary(cell, true)] }
    }))
  };
}

type ClusterProps = { name?: string };

/** Supercluster: agrupa centroides de edificios para la capa de puntos. */
export function clusterBuildings(
  buildings: BuildingFeature[],
  bounds: [number, number, number, number],
  zoom: number
): GeoJSON.FeatureCollection {
  const index = new Supercluster<ClusterProps, ClusterProps>({ radius: 56, maxZoom: 17 });
  index.load(
    buildings.flatMap((building) => {
      const ring = building.geometry.coordinates[0];
      if (!Array.isArray(ring) || ring.length < 4) return [];
      const centre = turf.centroid(turf.polygon([ring])).geometry.coordinates;
      return [{
        type: "Feature" as const,
        properties: { name: building.properties.name },
        geometry: { type: "Point" as const, coordinates: [centre[0], centre[1]] }
      }];
    })
  );
  return { type: "FeatureCollection", features: index.getClusters(bounds, Math.floor(zoom)) as never };
}

/** Color de calor (azul→cian→verde→ámbar) según horas de sol, estilo vídeo. */
export function sunHeatColor(sunHours: number, maxHours = 14): [number, number, number, number] {
  const t = Math.max(0, Math.min(1, sunHours / maxHours));
  const stops: Array<[number, number, number]> = [
    [37, 84, 196], [34, 158, 214], [46, 196, 166], [140, 210, 90], [245, 190, 60]
  ];
  const scaled = t * (stops.length - 1);
  const index = Math.min(stops.length - 2, Math.floor(scaled));
  const fraction = scaled - index;
  const [r1, g1, b1] = stops[index];
  const [r2, g2, b2] = stops[index + 1];
  return [
    Math.round(r1 + (r2 - r1) * fraction),
    Math.round(g1 + (g2 - g1) * fraction),
    Math.round(b1 + (b2 - b1) * fraction),
    205
  ];
}
