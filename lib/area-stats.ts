import area from "@turf/area";
import centroid from "@turf/centroid";
import { polygon } from "@turf/helpers";

/** Turf: superficie real (m²) y centroide de la zona dibujada. */
export function drawnAreaStats(vertices: number[][]): { areaM2: number; centroid: [number, number] } | null {
  if (vertices.length < 3) return null;
  const shape = polygon([[...vertices, vertices[0]]]);
  const centre = centroid(shape).geometry.coordinates;
  return { areaM2: area(shape), centroid: [centre[0], centre[1]] };
}
