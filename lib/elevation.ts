export type ElevationGrid = {
  ncols: number;
  nrows: number;
  xllcorner: number;
  yllcorner: number;
  cellsize: number;
  nodata: number;
  /** North-to-south row-major samples; typed arrays avoid large 50 cm heap overhead. */
  values: ArrayLike<number>;
};

/**
 * Parses the first Arc ASCII Grid part of a WCS response. Some IGN services
 * wrap the grid in multipart MIME together with projection/auxiliary files.
 */
export function parseArcGrid(input: string): ElevationGrid {
  const cleanInput = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const lines = cleanInput.split("\n").map((line) => line.endsWith("\r") ? line.slice(0, -1) : line);
  const gridStart = lines.findIndex((line) => line.trim().toLowerCase().startsWith("ncols "));
  if (gridStart < 0) throw new Error("La respuesta WCS no contiene una rejilla Arc ASCII.");

  const gridLines = lines.slice(gridStart);
  const header = new Map<string, number>();
  let dataStart = 0;
  for (let i = 0; i < Math.min(gridLines.length, 12); i += 1) {
    const parts = gridLines[i].trim().replaceAll("=", " ").replaceAll("\t", " ").split(" ").filter(Boolean);
    const key = parts[0]?.toLowerCase();
    const value = Number(parts[parts.length - 1]);
    if (
      key &&
      ["ncols", "nrows", "xllcorner", "xllcenter", "yllcorner", "yllcenter", "cellsize", "dx", "dy", "nodata_value"].includes(key) &&
      Number.isFinite(value)
    ) {
      header.set(key, value);
      dataStart = i + 1;
    } else if (header.has("ncols") && header.has("nrows")) {
      break;
    }
  }

  const ncols = header.get("ncols");
  const nrows = header.get("nrows");
  const cellsize = header.get("cellsize") ?? header.get("dx") ?? header.get("dy");
  let xllcorner = header.get("xllcorner");
  let yllcorner = header.get("yllcorner");
  if (xllcorner === undefined && header.has("xllcenter")) xllcorner = (header.get("xllcenter") as number) - (cellsize || 0) / 2;
  if (yllcorner === undefined && header.has("yllcenter")) yllcorner = (header.get("yllcenter") as number) - (cellsize || 0) / 2;
  const nodata = header.get("nodata_value") ?? -9999;

  if (
    !ncols || !nrows || !cellsize ||
    xllcorner === undefined || yllcorner === undefined ||
    ncols < 2 || nrows < 2 || ncols > 400 || nrows > 400 || cellsize <= 0
  ) {
    throw new Error("La respuesta del servicio de elevación no contiene una cabecera ArcGrid válida.");
  }

  // Read only the raster's ncols*nrows numbers and ignore MIME boundary parts.
  const values: number[] = [];
  for (const line of gridLines.slice(dataStart)) {
    const tokens = line.trim().replaceAll("\t", " ").split(" ").filter(Boolean);
    if (!tokens.length) continue;
    const rowValues: number[] = [];
    for (const token of tokens) {
      const value = Number(token);
      if (!Number.isFinite(value)) break;
      rowValues.push(value);
    }
    if (rowValues.length === 0) break;
    values.push(...rowValues);
    if (values.length >= ncols * nrows) break;
  }

  if (values.length !== ncols * nrows) {
    throw new Error("La malla de elevación está incompleta o contiene valores no numéricos.");
  }

  return { ncols, nrows, xllcorner, yllcorner, cellsize, nodata, values };
}

/** Convert WGS84 lon/lat into ETRS89 / UTM zone 30N (EPSG:25830). */
export function lonLatToUtm30(longitude: number, latitude: number): { x: number; y: number } {
  if (
    !Number.isFinite(longitude) || !Number.isFinite(latitude) ||
    longitude < -180 || longitude > 180 || latitude < -80 || latitude > 84
  ) throw new RangeError("Coordenadas fuera del ámbito UTM.");

  const a = 6378137;
  const eccentricitySquared = 0.00669438002290;
  const secondEccentricitySquared = eccentricitySquared / (1 - eccentricitySquared);
  const scale = 0.9996;
  const lat = latitude * Math.PI / 180;
  const lon = longitude * Math.PI / 180;
  const centralMeridian = -3 * Math.PI / 180;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const tanLat = Math.tan(lat);
  const n = a / Math.sqrt(1 - eccentricitySquared * sinLat * sinLat);
  const t = tanLat * tanLat;
  const c = secondEccentricitySquared * cosLat * cosLat;
  const aa = cosLat * (lon - centralMeridian);
  const e4 = eccentricitySquared * eccentricitySquared;
  const e6 = e4 * eccentricitySquared;
  const meridianArc = a * (
    (1 - eccentricitySquared / 4 - 3 * e4 / 64 - 5 * e6 / 256) * lat -
    (3 * eccentricitySquared / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * lat) +
    (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * lat) -
    (35 * e6 / 3072) * Math.sin(6 * lat)
  );

  const x = 500000 + scale * n * (
    aa + (1 - t + c) * aa ** 3 / 6 +
    (5 - 18 * t + t * t + 72 * c - 58 * secondEccentricitySquared) * aa ** 5 / 120
  );
  const y = scale * (
    meridianArc + n * tanLat * (
      aa * aa / 2 +
      (5 - t + 9 * c + 4 * c * c) * aa ** 4 / 24 +
      (61 - 58 * t + t * t + 600 * c - 330 * secondEccentricitySquared) * aa ** 6 / 720
    )
  );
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

/** Tests surface obstruction; null means that no raster sample is available. */
export function isSurfaceShadowedAtUtm(
  x: number,
  y: number,
  azimuthDegrees: number,
  elevationDegrees: number,
  dtm: ElevationGrid,
  dsm: ElevationGrid,
  maxDistanceMeters = 400,
  coverage?: ElevationGrid
): boolean | null {
  if (!Number.isFinite(elevationDegrees) || elevationDegrees <= 0) return false;
  const ground = sampleElevation(dtm, x, y);
  const localSurface = sampleElevation(dsm, x, y);
  const localCoverage = coverage ? sampleElevation(coverage, x, y) : null;
  if (ground === null || (coverage && localCoverage === null)) return null;
  if (localSurface === null && (!coverage || (localCoverage ?? 0) <= 0)) return null;
  // Do not infer a ground shadow merely because the cell contains an object
  // above the sample (for example a bridge deck). The ray must intersect the
  // surface at a positive distance along its path towards the Sun.

  const azimuth = azimuthDegrees * Math.PI / 180;
  const east = Math.sin(azimuth);
  const north = Math.cos(azimuth);
  const tangent = Math.tan(elevationDegrees * Math.PI / 180);
  // Use native 50 cm cells for the third-coverage product and retain the
  // conservative 5 m step for the legacy first-coverage raster.
  const step = Math.max(0.5, Math.min(5, dsm.cellsize));
  const verticalTolerance = Math.max(0.25, Math.min(1.1, dsm.cellsize * 0.35));

  let incompleteCoverage = false;
  for (let distance = step; distance <= maxDistanceMeters; distance += step) {
    const sampleX = x + east * distance;
    const sampleY = y + north * distance;
    const surface = sampleElevation(dsm, sampleX, sampleY);
    if (surface === null) {
      if (coverage) {
        const observed = sampleElevation(coverage, sampleX, sampleY);
        if (observed !== null && observed > 0) continue;
      }
      incompleteCoverage = true;
      continue;
    }
    if (surface > ground + distance * tangent + verticalTolerance) return true;
  }
  // Missing cells must not be interpreted as clear sky. The caller then
  // falls back to the OSM building ray test for that sample.
  return incompleteCoverage ? null : false;
}
