import { NextRequest, NextResponse } from "next/server";
import { lonLatToUtm30, parseArcGrid } from "@/lib/elevation";

export const revalidate = 86400;

function coordinate(value: string | null): number | null {
  if (value === null || value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

async function fetchGrid(
  endpoint: string,
  coverage: string,
  bbox: [number, number, number, number],
  width: number,
  height: number
) {
  const url = new URL(endpoint);
  const params = url.searchParams;
  params.set("SERVICE", "WCS");
  params.set("VERSION", "1.0.0");
  params.set("REQUEST", "GetCoverage");
  params.set("COVERAGE", coverage);
  params.set("CRS", "EPSG:25830");
  params.set("BBOX", bbox.map((value) => value.toFixed(2)).join(","));
  params.set("WIDTH", String(width));
  params.set("HEIGHT", String(height));
  params.set("FORMAT", "application/asc");

  const response = await fetch(url.toString(), {
    headers: { Accept: "application/asc,text/plain,*/*" },
    next: { revalidate: 86400 },
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error("WCS HTTP " + response.status);
  const body = await response.text();
  if (/ServiceException|ExceptionReport|ows:Exception/i.test(body.slice(0, 1800))) {
    throw new Error("WCS devolvió una excepción de cobertura.");
  }
  return parseArcGrid(body);
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const west = coordinate(params.get("west"));
  const south = coordinate(params.get("south"));
  const east = coordinate(params.get("east"));
  const north = coordinate(params.get("north"));
  const buffer = coordinate(params.get("buffer")) ?? 450;

  if ([west, south, east, north].some((value) => value === null)) {
    return NextResponse.json({ error: "Faltan coordenadas del área." }, { status: 400 });
  }
  if (
    // The WCS coverage and forward projection in this route are EPSG:25830.
    // Do not project locations in UTM zones 29/31 with a zone-30 transform.
    (west as number) < -6.1 || (east as number) > 0.1 ||
    (south as number) < 35 || (north as number) > 44.5 ||
    (east as number) <= (west as number) || (north as number) <= (south as number) ||
    (east as number) - (west as number) > 0.02 ||
    (north as number) - (south as number) > 0.02 ||
    buffer < 100 || buffer > 600
  ) {
    return NextResponse.json(
      { error: "La consulta de terreno está limitada a España peninsular y áreas urbanas pequeñas." },
      { status: 400 }
    );
  }

  try {
    const lower = lonLatToUtm30(west as number, south as number);
    const upper = lonLatToUtm30(east as number, north as number);
    const minX = Math.min(lower.x, upper.x) - buffer;
    const maxX = Math.max(lower.x, upper.x) + buffer;
    const minY = Math.min(lower.y, upper.y) - buffer;
    const maxY = Math.max(lower.y, upper.y) + buffer;
    const width = Math.ceil((maxX - minX) / 5);
    const height = Math.ceil((maxY - minY) / 5);

    if (width < 2 || height < 2 || width > 320 || height > 320) {
      return NextResponse.json({ error: "El área supera el tamaño máximo de análisis LiDAR." }, { status: 413 });
    }

    const bbox: [number, number, number, number] = [minX, minY, maxX, maxY];
    const [dtm, dsm] = await Promise.all([
      fetchGrid("https://servicios.idee.es/wcs-inspire/mdt", "Elevacion25830_5", bbox, width, height),
      fetchGrid("https://wcs-mds.idee.es/mds", "mds05", bbox, width, height)
    ]);

    const aligned =
      dtm.ncols === dsm.ncols &&
      dtm.nrows === dsm.nrows &&
      Math.abs(dtm.cellsize - dsm.cellsize) < 0.05 &&
      Math.abs(dtm.xllcorner - dsm.xllcorner) < 0.5 &&
      Math.abs(dtm.yllcorner - dsm.yllcorner) < 0.5;
    if (!aligned || dtm.cellsize > 6 || dsm.cellsize > 6) {
      throw new Error("Las rejillas MDT y MDS no están alineadas o no tienen la resolución esperada.");
    }

    return NextResponse.json(
      { dtm, dsm, resolutionMeters: 5, source: "IGN/CNIG · PNOA-LiDAR primera cobertura" },
      { headers: { "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800" } }
    );
  } catch (error) {
    console.error("SOLARIS elevation WCS error:", error);
    return NextResponse.json(
      { error: "Los servicios oficiales de terreno/LiDAR no están disponibles en este momento." },
      { status: 503, headers: { "Retry-After": "30" } }
    );
  }
}
