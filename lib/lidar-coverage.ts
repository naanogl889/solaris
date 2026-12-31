export type LidarBounds = [number, number, number, number];

export type LidarCogUrls = {
  dtm: string;
  buildings: string;
  vegetation: string;
  coverage: string;
};

export type LidarTile = {
  id: string;
  bounds: LidarBounds;
  crs: "EPSG:25830";
  resolutionMeters: 0.5;
  classification: "NPC02";
  acquisitionStart?: string;
  acquisitionEnd?: string;
  sourceFile: string;
  sourceSha256: string;
  urls: LidarCogUrls;
};

export type LidarManifest = {
  schemaVersion: 1;
  dataset: "PNOA-LiDAR-3";
  coverageYears: "2022-2025";
  classification: "NPC02";
  crs: "EPSG:25830";
  resolutionMeters: 0.5;
  verticalDatum: "orthometric";
  source: string;
  generatedAt: string;
  tiles: LidarTile[];
};

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

export function parseLidarManifest(value: unknown): LidarManifest {
  if (!value || typeof value !== "object") throw new Error("El manifiesto LiDAR no es un objeto JSON.");
  const data = value as Record<string, unknown>;
  if (
    data.schemaVersion !== 1 ||
    data.dataset !== "PNOA-LiDAR-3" ||
    data.coverageYears !== "2022-2025" ||
    data.classification !== "NPC02" ||
    data.crs !== "EPSG:25830" ||
    data.resolutionMeters !== 0.5 ||
    data.verticalDatum !== "orthometric" ||
    typeof data.source !== "string" ||
    typeof data.generatedAt !== "string" ||
    !Array.isArray(data.tiles)
  ) {
    throw new Error("El manifiesto no describe PNOA LiDAR 3.ª cobertura NPC02 en EPSG:25830 y 0,5 m.");
  }

  const seen = new Set<string>();
  const tiles = data.tiles.map((raw, index) => {
    if (!raw || typeof raw !== "object") throw new Error("Tile LiDAR inválido en posición " + index + ".");
    const tile = raw as Record<string, unknown>;
    const bounds = tile.bounds;
    const urls = tile.urls;
    if (
      typeof tile.id !== "string" || !tile.id.trim() || seen.has(tile.id) ||
      !Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(isFiniteNumber) ||
      !(bounds[0] < bounds[2] && bounds[1] < bounds[3]) ||
      tile.crs !== "EPSG:25830" || tile.resolutionMeters !== 0.5 ||
      tile.classification !== "NPC02" ||
      typeof tile.sourceFile !== "string" ||
      typeof tile.sourceSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(tile.sourceSha256) ||
      !urls || typeof urls !== "object"
    ) {
      throw new Error("Metadatos incompletos o incompatibles en el tile LiDAR " + index + ".");
    }
    const urlSet = urls as Record<string, unknown>;
    if (["dtm", "buildings", "vegetation", "coverage"].some((key) =>
      typeof urlSet[key] !== "string" || !String(urlSet[key]).trim()
    )) {
      throw new Error("Al tile " + tile.id + " le faltan URLs COG.");
    }
    seen.add(tile.id);
    return {
      id: tile.id,
      bounds: bounds as LidarBounds,
      crs: "EPSG:25830" as const,
      resolutionMeters: 0.5 as const,
      classification: "NPC02" as const,
      acquisitionStart: typeof tile.acquisitionStart === "string" ? tile.acquisitionStart : undefined,
      acquisitionEnd: typeof tile.acquisitionEnd === "string" ? tile.acquisitionEnd : undefined,
      sourceFile: tile.sourceFile,
      sourceSha256: tile.sourceSha256,
      urls: {
        dtm: String(urlSet.dtm),
        buildings: String(urlSet.buildings),
        vegetation: String(urlSet.vegetation),
        coverage: String(urlSet.coverage)
      }
    };
  });

  return {
    schemaVersion: 1,
    dataset: "PNOA-LiDAR-3",
    coverageYears: "2022-2025",
    classification: "NPC02",
    crs: "EPSG:25830",
    resolutionMeters: 0.5,
    verticalDatum: "orthometric",
    source: data.source,
    generatedAt: data.generatedAt,
    tiles
  };
}

export function intersectsBounds(a: LidarBounds, b: LidarBounds): boolean {
  return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
}

export function findLidarTiles(manifest: LidarManifest, bounds: LidarBounds): LidarTile[] {
  return manifest.tiles.filter((tile) => intersectsBounds(tile.bounds, bounds));
}
