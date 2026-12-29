#!/usr/bin/env node
/**
 * Reproducible QA against the deployed SOLARIS Preview.
 * The squares are centred on public map reference points and are deliberately
 * small enough for the API, but large enough to expose local raster gaps.
 */
const baseUrl = (process.env.PREVIEW_BASE_URL ||
  "https://solaris-56ymzqr02-javiers-projects-fe627c7c.vercel.app").replace(/\/$/, "");
const outputPath = process.env.REPORT_PATH || "lidar-preview-validation.json";

const areaCases = [
  { id: "ciudad-aljarafe-blocks", label: "Bloques residenciales de Ciudad Aljarafe", municipality: "Mairena del Aljarafe", lon: -6.04146, lat: 37.34900, type: "residential-blocks" },
  { id: "metromar-residential", label: "Trama residencial / patio candidato de Metromar I", municipality: "Mairena del Aljarafe", lon: -6.06082, lat: 37.34106, type: "residential-courtyard-candidate" },
  { id: "navarro-caro", label: "Calle Navarro Caro, casco de Tomares", municipality: "Tomares", lon: -6.04721, lat: 37.37524, type: "narrow-street" },
  { id: "plaza-constitucion", label: "Plaza de la Constitución", municipality: "Tomares", lon: -6.04656, lat: 37.37482, type: "pedestrian-square" },
  { id: "parque-central", label: "Parque Central", municipality: "Mairena del Aljarafe", lon: -6.0521008, lat: 37.3467540, type: "urban-green-space" },
  { id: "olivar-zaudin", label: "Parque Olivar del Zaudín", municipality: "Tomares", lon: -6.0523377, lat: 37.3672590, type: "olive-grove" }
];

const pointCases = [
  { id: "ciudad-expo-station", label: "Estación Ciudad Expo / espacio público", lon: -6.05169, lat: 37.34926 },
  { id: "plaza-constitucion", label: "Plaza de la Constitución", lon: -6.04656, lat: 37.37482 },
  { id: "parque-central", label: "Parque Central", lon: -6.0521008, lat: 37.3467540 },
  { id: "olivar-zaudin", label: "Olivar del Zaudín", lon: -6.0523377, lat: 37.3672590 }
];

// 10:30 and 15:00 local time (Europe/Madrid, UTC+1 on 29 Dec 2026).
const instants = [
  { id: "morning", localLabel: "10:30 CET", dateTime: "2026-12-29T09:30:00.000Z" },
  { id: "afternoon", localLabel: "15:00 CET", dateTime: "2026-12-29T14:00:00.000Z" }
];

function squareRing(lon, lat, halfWidthMeters = 7.5) {
  const dLat = halfWidthMeters / 110574;
  const dLon = halfWidthMeters / (111320 * Math.cos(lat * Math.PI / 180));
  return [
    [lon - dLon, lat - dLat],
    [lon + dLon, lat - dLat],
    [lon + dLon, lat + dLat],
    [lon - dLon, lat + dLat],
    [lon - dLon, lat - dLat]
  ];
}

async function requestJson(path, payload) {
  const started = Date.now();
  const response = await fetch(baseUrl + path, {
    method: "POST",
    headers: { "content-type": "application/json", "accept": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(60000),
    cache: "no-store"
  });
  const raw = await response.text();
  let body;
  try { body = JSON.parse(raw); } catch { body = { raw: raw.slice(0, 1000) }; }
  return { status: response.status, durationMs: Date.now() - started, body };
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function waitForPreview() {
  let lastStatus = "no response";
  for (let attempt = 0; attempt < 18; attempt++) {
    try {
      const response = await fetch(baseUrl + "/", { signal: AbortSignal.timeout(15000), cache: "no-store" });
      lastStatus = String(response.status);
      if (response.ok) return;
    } catch (error) {
      lastStatus = error instanceof Error ? error.message : String(error);
    }
    await new Promise(resolve => setTimeout(resolve, 10000));
  }
  throw new Error("Preview no disponible en " + baseUrl + " (último estado: " + lastStatus + ")");
}

await waitForPreview();

const areaJobs = areaCases.flatMap(area => instants.map(instant => ({ area, instant })));
const areaResults = await mapLimit(areaJobs, 3, async ({ area, instant }) => {
  const result = await requestJson("/api/lidar/analyse", {
    ring: squareRing(area.lon, area.lat),
    dateTime: instant.dateTime,
    buildings: []
  });
  const r = result.body?.result ?? {};
  return {
    id: area.id, label: area.label, municipality: area.municipality, type: area.type,
    instant: instant.localLabel, status: result.status, durationMs: result.durationMs,
    source: result.body?.source ?? null,
    classification: result.body?.classification ?? null,
    resolutionMeters: result.body?.resolutionMeters ?? null,
    tileCount: result.body?.tileCount ?? null,
    tileIds: result.body?.tileIds ?? [],
    areaM2: r.areaM2 ?? null,
    sunlitNowPercent: r.sunlitNowPercent ?? null,
    averageSunHours: r.averageSunHours ?? null,
    fourPlusHoursPercent: r.fourPlusHoursPercent ?? null,
    groundSampleCount: r.groundSampleCount ?? null,
    groundCoveragePercent: r.groundCoveragePercent ?? null,
    terrainCoveragePercent: r.terrainCoveragePercent ?? null,
    terrainRayCoveragePercent: r.terrainRayCoveragePercent ?? null,
    vegetationShadeNowPercent: r.vegetationShadeNowPercent ?? null,
    error: result.body?.error ?? null
  };
});

const pointResults = await mapLimit(pointCases, 2, async point => {
  const result = await requestJson("/api/lidar/check-point", {
    longitude: point.lon,
    latitude: point.lat
  });
  return {
    id: point.id, label: point.label, status: result.status, durationMs: result.durationMs,
    predictedDirectSun: result.body?.predictedDirectSun ?? null,
    vegetationPotential: result.body?.vegetationPotential ?? null,
    solarElevationDegrees: result.body?.solarElevationDegrees ?? null,
    solarAzimuthDegrees: result.body?.solarAzimuthDegrees ?? null,
    source: result.body?.source ?? null,
    resolutionMeters: result.body?.resolutionMeters ?? null,
    tileIds: result.body?.tileIds ?? [],
    error: result.body?.error ?? result.body?.reason ?? null
  };
});

const checks = [];
for (const item of areaResults) {
  const valid = item.status === 200 &&
    item.classification === "NPC02" &&
    item.resolutionMeters === 0.5 &&
    typeof item.terrainCoveragePercent === "number" &&
    typeof item.terrainRayCoveragePercent === "number";
  checks.push({ id: item.id + "/" + item.instant, passed: valid });
}
for (const item of pointResults) {
  // 409 is a meaningful safe refusal when the point/ray lacks continuous coverage.
  const valid = (item.status === 200 && item.resolutionMeters === 0.5) || item.status === 409;
  checks.push({ id: "point/" + item.id, passed: valid });
}

const report = {
  generatedAt: new Date().toISOString(),
  previewUrl: baseUrl,
  dataset: "PNOA-LiDAR-3 NPC02",
  resolutionMeters: 0.5,
  areaCases: areaResults,
  pointCases: pointResults,
  checks,
  summary: {
    areaRequests: areaResults.length,
    areaHttp200: areaResults.filter(x => x.status === 200).length,
    pointRequests: pointResults.length,
    pointHttp200: pointResults.filter(x => x.status === 200).length,
    pointSafe409: pointResults.filter(x => x.status === 409).length,
    allChecksPassed: checks.every(x => x.passed),
    medianAreaDurationMs: [...areaResults].sort((a,b)=>a.durationMs-b.durationMs)[Math.floor(areaResults.length/2)]?.durationMs ?? null,
    maxAreaDurationMs: Math.max(...areaResults.map(x=>x.durationMs)),
    minTerrainCoveragePercent: Math.min(...areaResults.filter(x=>typeof x.terrainCoveragePercent==="number").map(x=>x.terrainCoveragePercent)),
    minTerrainRayCoveragePercent: Math.min(...areaResults.filter(x=>typeof x.terrainRayCoveragePercent==="number").map(x=>x.terrainRayCoveragePercent))
  }
};

const fs = await import("node:fs/promises");
await fs.writeFile(outputPath, JSON.stringify(report, null, 2) + "\n");

const summaryRows = areaResults.map(x =>
  "| " + x.label + " | " + x.instant + " | " + x.status + " | " +
  (x.durationMs/1000).toFixed(2) + " s | " +
  (x.terrainCoveragePercent == null ? "—" : x.terrainCoveragePercent.toFixed(1)+"%") + " | " +
  (x.terrainRayCoveragePercent == null ? "—" : x.terrainRayCoveragePercent.toFixed(1)+"%") + " | " +
  (x.sunlitNowPercent == null ? "—" : x.sunlitNowPercent.toFixed(1)+"%") + " |"
).join("\n");
console.log("AREA_RESULTS_START");
console.log(summaryRows);
console.log("AREA_RESULTS_END");
console.log("POINT_RESULTS_START");
console.log(JSON.stringify(pointResults, null, 2));
console.log("POINT_RESULTS_END");
console.log("SUMMARY " + JSON.stringify(report.summary));

const warnings = areaResults.filter(x =>
  x.terrainCoveragePercent !== null &&
  (x.terrainCoveragePercent < 85 || x.terrainRayCoveragePercent < 85 || x.durationMs > 10000)
);
if (warnings.length) {
  console.log("WARNINGS " + JSON.stringify(warnings.map(x => ({
    id:x.id, instant:x.instant, terrainCoveragePercent:x.terrainCoveragePercent,
    terrainRayCoveragePercent:x.terrainRayCoveragePercent, durationMs:x.durationMs
  }))));
}
if (!report.summary.allChecksPassed) {
  console.error("One or more Preview validation requests failed.");
  process.exitCode = 1;
}
