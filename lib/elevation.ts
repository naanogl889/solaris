export type ElevationGrid = {
  ncols: number;
  nrows: number;
  xllcorner: number;
  yllcorner: number;
  cellsize: number;
  nodata: number;
  values: number[];
};

/** Parse the six-line ESRI ASCII Grid header and its row-major values. */
export function parseArcGrid(input: string): ElevationGrid {
  const lines = input.replace(/^\\uFEFF/, "").trim().split(/\\r?\\n/);
  const header = new Map<string, number>();
  let dataStart = 0;
  for (let i = 0; i < Math.min(lines.length, 12); i += 1) {
    const parts = lines[i].trim().split(/[\\s=]+/);
    const key = parts[0]?.toLowerCase();
    const value = Number(parts[parts.length - 1]);
    if (key && ["ncols", "nrows", "xllcorner", "xllcenter", "yllcorner", "yllcenter", "cellsize", "nodata_value"].includes(key) && Number.isFinite(value)) {
      header.set(key, value);
      dataStart = i + 1;
    } else if (header.has("ncols") && header.has("nrows")) break;
  }
  const ncols = header.get("ncols");
  const nrows = header.get("nrows");
  const cellsize = header.get("cellsize");
  let xllcorner = header.get("xllcorner");
  let yllcorner = header.get("yllcorner");
  if (xllcorner === undefined && header.has("xllcenter")) xllcorner = (header.get("xllcenter") as number) - (cellsize || 0) / 2;
  if (yllcorner === undefined && header.has("yllcenter")) yllcorner = (header.get("yllcenter") as number) - (cellsize || 0) / 2;
  const nodata = header.get("nodata_value") ?? -9999;
  if (!ncols || !nrows || !cellsize || xllcorner === undefined || yllcorner === undefined || ncols < 2 || nrows < 2 || ncols > 400 || nrows > 400 || cellsize <= 0) {
    throw new Error("La respuesta del servicio de elevación no contiene una cabecera ArcGrid válida.");
  }
  const values = lines.slice(dataStart).flatMap((line) => line.trim().split(/[\\s,]+/)).filter(Boolean).map(Number);
  if (values.length !== ncols * nrows || values.some((value) => !Number.isFinite(value))) {
    throw new Error("La malla de elevación está incompleta o contiene valores no numéricos.");
  }
  return { ncols, nrows, xllcorner, yllcorner, cellsize, nodata, values };
}

/** Convert WGS84 lon/lat into ETRS89 / UTM zone 30N (EPSG:25830). */
export function lonLatToUtm30(longitude: number, latitude: number): { x: number; y: number } {
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || longitude < -180 || longitude > 180 || latitude < -80 || latitude > 84) {
    throw new RangeError("Coordenadas fuera del ámbito UTM.");
  }
  const a = 6378137;
  const e2 = 0.00669438002290;
  const ep2 = e2 / (1 - e2);
  const k0 = 0.9996;
  const lat = latitude * Math.PI / 180;
  const lon = longitude * Math.PI / 180;
  const lon0 = -3 * Math.PI / 180;
  const sin = Math.sin(lat), cos = Math.cos(lat), tan = Math.tan(lat);
  const n = a / Math.sqrt(1 - e2 * sin * sin);
  const t = tan * tan, c = ep2 * cos * cos, aa = cos * (lon - lon0);
  const e4 = e2 * e2, e6 = e4 * e2;
  const m = a * ((1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * lat - (3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * lat) + (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * lat) - (35 * e6 / 3072) * Math.sin(6 * lat));
  const x = 500000 + k0 * n * (aa + (1 - t + c) * aa ** 3 / 6 + (5 - 18 * t + t * t + 72 * c - 58 * ep2) * aa ** 5 / 120);
  const y = k0 * (m + n * tan * (aa * aa / 2 + (5 - t + 9 * c + 4 * c * c) * aa ** 4 / 24 + (61 - 58 * t + t * t + 600 * c - 330 * ep2) * aa ** 6 / 720));
  return { x, y };
}

/** Nearest-cell lookup; ESRI ASCII Grid rows arrive from north to south. */
export function sampleElevation(grid: ElevationGrid, x: number, y: number): number | null {
  const col = Math.floor((x - grid.xllcorner) / grid.cellsize);
  const rowFromSouth = Math.floor((y - grid.yllcorner) / grid.cellsize);
  const row = grid.nrows - 1 - rowFromSouth;
  if (col < 0 || col >= grid.ncols || row < 0 || row >= grid.nrows) return null;
  const value = grid.values[row * grid.ncols + col];
  return !Number.isFinite(value) || value === grid.nodata ? null : value;
}

/** Surface ray test; null means that no raster sample is available. */
export function isSurfaceShadowedAtUtm(x: number, y: number, azimuthDegrees: number, elevationDegrees: number, dtm: ElevationGrid, dsm: ElevationGrid, maxDistanceMeters = 400): boolean | null {
  if (!Number.isFinite(elevationDegrees) || elevationDegrees <= 0) return false;
  const ground = sampleElevation(dtm, x, y);
  const localSurface = sampleElevation(dsm, x, y);
  if (ground === null || localSurface === null) return null;
  if (localSurface - ground > 2.2) return true;
  const azimuth = azimuthDegrees * Math.PI / 180;
  const east = Math.sin(azimuth), north = Math.cos(azimuth);
  const tangent = Math.tan(elevationDegrees * Math.PI / 180);
  const step = Math.max(dsm.cellsize, 5);
  for (let distance = step; distance <= maxDistanceMeters; distance += step) {
    const surface = sampleElevation(dsm, x + east * distance, y + north * distance);
    if (surface === null) continue;
    if (surface > ground + distance * tangent + 1.1) return true;
  }
  return false;
}
