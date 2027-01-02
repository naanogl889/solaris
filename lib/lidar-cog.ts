import { fromUrl } from "geotiff";
import type { ElevationGrid } from "@/lib/elevation";
import { findLidarTiles, type LidarBounds, type LidarManifest, type LidarTile } from "@/lib/lidar-coverage";

const RESOLUTION = 0.5;
const NODATA = -9999;
const MAX_RASTER_CELLS = 8_000_000;
const LAYERS = ["dtm", "buildings", "vegetation", "coverage"] as const;
type Layer = typeof LAYERS[number];

export type LidarAreaSurface = {
  dtm: ElevationGrid;
  buildings: ElevationGrid;
  vegetation: ElevationGrid;
  coverage: ElevationGrid;
  tileIds: string[];
  resolutionMeters: number;
};

type Mosaic = {
  grid: ElevationGrid;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
};

function makeMosaic(bounds: LidarBounds): Mosaic {
  const minX = Math.floor(bounds[0] / RESOLUTION) * RESOLUTION;
  const minY = Math.floor(bounds[1] / RESOLUTION) * RESOLUTION;
  const maxX = Math.ceil(bounds[2] / RESOLUTION) * RESOLUTION;
  const maxY = Math.ceil(bounds[3] / RESOLUTION) * RESOLUTION;
  const ncols = Math.round((maxX - minX) / RESOLUTION);
  const nrows = Math.round((maxY - minY) / RESOLUTION);
  const cells = ncols * nrows;
  if (!Number.isSafeInteger(cells) || cells < 4 || cells > MAX_RASTER_CELLS) {
    throw new RangeError("El área LiDAR supera el límite de memoria permitido.");
  }
  const values = new Float32Array(cells);
  values.fill(NODATA);
  return {
    minX, minY, maxX, maxY,
    grid: { ncols, nrows, xllcorner: minX, yllcorner: minY, cellsize: RESOLUTION, nodata: NODATA, values }
  };
}

function resolveCogUrl(
  rawUrl: string,
  manifestUrl: URL,
  allowedHosts: Set<string>
): string {
  const url = new URL(rawUrl, manifestUrl);
  if (url.protocol !== "https:" || !allowedHosts.has(url.hostname.toLowerCase())) {
    throw new Error("URL COG no permitida: debe usar HTTPS y un host LiDAR autorizado.");
  }
  return url.toString();
}

function noDataValue(image: Awaited<ReturnType<Awaited<ReturnType<typeof fromUrl>>["getImage"]>>): number {
  const raw = image.getGDALNoData();
  if (raw === null || raw === undefined) return Number.NaN;
  return Number(raw);
}

async function addCogToMosaic(
  tile: LidarTile,
  layer: Layer,
  mosaic: Mosaic,
  manifestUrl: URL,
  allowedHosts: Set<string>
): Promise<void> {
  const url = resolveCogUrl(tile.urls[layer], manifestUrl, allowedHosts);
  const tiff = await fromUrl(url);
  const image = await tiff.getImage();
  const keys = image.getGeoKeys();
  if (!keys || keys.ProjectedCSTypeGeoKey !== 25830) {
    throw new Error("El COG " + tile.id + "/" + layer + " no declara EPSG:25830.");
  }
  const resolution = image.getResolution();
  const xResolution = Math.abs(resolution[0]);
  const yResolution = Math.abs(resolution[1]);
  if (
    Math.abs(xResolution - RESOLUTION) > 0.001 ||
    Math.abs(yResolution - RESOLUTION) > 0.001 ||
    image.getSamplesPerPixel() < 1
  ) {
    throw new Error("El COG " + tile.id + "/" + layer + " no tiene resolución de 0,5 m.");
  }

  const imageBounds = image.getBoundingBox();
  const [tileMinX, tileMinY, tileMaxX, tileMaxY] = imageBounds;
  if (
    tileMaxX <= mosaic.minX || tileMinX >= mosaic.maxX ||
    tileMaxY <= mosaic.minY || tileMinY >= mosaic.maxY
  ) return;

  // A common half-metre grid is required to mosaic without resampling or
  // creating a false positional precision between adjacent 1 km tiles.
  const alignment = (value: number) => Math.abs(value / RESOLUTION - Math.round(value / RESOLUTION));
  const origin = image.getOrigin();
  if (
    alignment(origin[0]) > 0.002 ||
    alignment(origin[1]) > 0.002 ||
    Math.abs(imageBounds[0] - tile.bounds[0]) > 1 ||
    Math.abs(imageBounds[1] - tile.bounds[1]) > 1 ||
    Math.abs(imageBounds[2] - tile.bounds[2]) > 1 ||
    Math.abs(imageBounds[3] - tile.bounds[3]) > 1
  ) {
    throw new Error("El COG " + tile.id + "/" + layer + " no coincide con la cuadrícula declarada en el manifiesto.");
  }

  const left = Math.max(0, Math.floor((mosaic.minX - tileMinX) / xResolution));
  const right = Math.min(image.getWidth(), Math.ceil((mosaic.maxX - tileMinX) / xResolution));
  const top = Math.max(0, Math.floor((tileMaxY - mosaic.maxY) / yResolution));
  const bottom = Math.min(image.getHeight(), Math.ceil((tileMaxY - mosaic.minY) / yResolution));
  if (right <= left || bottom <= top) return;

  const read = await image.readRasters({ window: [left, top, right, bottom], samples: [0] });
  const bands = read as unknown as ArrayLike<number>[];
  const pixels = (bands[0] ?? read) as unknown as ArrayLike<number>;
  const width = right - left;
  const height = bottom - top;
  if (pixels.length !== width * height) {
    throw new Error("El COG " + tile.id + "/" + layer + " devolvió una ventana incompleta.");
  }

  const target = mosaic.grid.values as Float32Array;
  const targetColumn = Math.round((tileMinX + left * xResolution - mosaic.minX) / RESOLUTION);
  const targetRow = Math.round((mosaic.maxY - (tileMaxY - top * yResolution)) / RESOLUTION);
  const noData = noDataValue(image);

  for (let row = 0; row < height; row += 1) {
    const targetOffset = (targetRow + row) * mosaic.grid.ncols + targetColumn;
    const sourceOffset = row * width;
    for (let column = 0; column < width; column += 1) {
      const value = Number(pixels[sourceOffset + column]);
      if (!Number.isFinite(value) || (Number.isFinite(noData) && value === noData)) continue;
      const index = targetOffset + column;
      // Preserve the first valid cell when adjacent tiles overlap at an edge.
      if (target[index] === NODATA) target[index] = value;
    }
  }
}

export function getAllowedLidarHosts(manifestUrl: URL): Set<string> {
  const configured = (process.env.PNOA_LIDAR_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  return new Set(configured.length ? configured : [manifestUrl.hostname.toLowerCase()]);
}

export async function loadLidarAreaSurface(
  manifest: LidarManifest,
  manifestUrl: URL,
  bounds: LidarBounds
): Promise<LidarAreaSurface> {
  const tiles = findLidarTiles(manifest, bounds);
  if (!tiles.length) throw new Error("No hay tiles NPC02 publicados que cubran esta zona.");
  const mosaics = Object.fromEntries(
    LAYERS.map((layer) => [layer, makeMosaic(bounds)])
  ) as Record<Layer, Mosaic>;
  const allowedHosts = getAllowedLidarHosts(manifestUrl);

  // Read two tiles at a time (four layers per tile). This overlaps CDN
  // range requests without opening an unbounded burst of 16+ requests.
  const tileConcurrency = 2;
  for (let offset = 0; offset < tiles.length; offset += tileConcurrency) {
    const batch = tiles.slice(offset, offset + tileConcurrency);
    await Promise.all(batch.flatMap((tile) =>
      LAYERS.map((layer) => addCogToMosaic(tile, layer, mosaics[layer], manifestUrl, allowedHosts))
    ));
  }

  return {
    dtm: mosaics.dtm.grid,
    buildings: mosaics.buildings.grid,
    vegetation: mosaics.vegetation.grid,
    coverage: mosaics.coverage.grid,
    tileIds: tiles.map((tile) => tile.id),
    resolutionMeters: RESOLUTION
  };
}
