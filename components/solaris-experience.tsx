"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import "maplibre-gl/dist/maplibre-gl.css";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import {
  OPENFREEMAP_BUILDING_LAYER,
  DETAILED_OSM_BUILDING_LAYER,
  OPENFREEMAP_STYLE_URL,
  OPENFREEMAP_VECTOR_SOURCE_ID,
  OPENFREEMAP_2D_BUILDING_LAYER_ID,
  OPENFREEMAP_2D_BUILDING_MIN_ZOOM,
  OPENFREEMAP_2D_BUILDING_MAX_ZOOM,
  getOpenFreeMapBuildingMetrics
} from "@/lib/openfreemap-buildings";
import { analyseAreaSunExposure, getAreaBounds, type AreaExposureSurface } from "@/lib/area-analysis";
import type { ElevationGrid } from "@/lib/elevation";
import { getShadowFetchReachMeters, MAX_MAP_SHADOW_DISTANCE_METERS, parseOsmBuildingHeights } from "@/lib/building-heights";
import {
  EMPTY_FEATURES,
  formatClock,
  getSolarMetrics,
  getSolarVisualState,
  isPointInBuildingShadow,
  isPointInsideBuildingFootprint,
  dateTimeInMadrid,
  getMadridDateTime,
  makeShadowSweepCollection,
  type BuildingFeature,
  type FeatureCollection
} from "@/lib/solar";
import { drawnAreaStats } from "@/lib/area-stats";

const SEVILLE = { lng: -5.9915, lat: 37.3886 };
const EMPTY_GEOJSON: FeatureCollection = EMPTY_FEATURES;

function minutesFromClock(value: string): number {
  const parts = value.split(":").map(Number);
  return (parts[0] || 0) * 60 + (parts[1] || 0);
}

function clockFromMinutes(value: number): string {
  const clamped = Math.max(0, Math.min(1435, value));
  const hours = Math.floor(clamped / 60);
  const minutes = clamped % 60;
  return String(hours).padStart(2, "0") + ":" + String(minutes).padStart(2, "0");
}

function applySolarLighting(
  map: MapLibreMap,
  solar: ReturnType<typeof getSolarMetrics>
): void {
  const elevation = Number.isFinite(solar.elevation)
    ? Math.max(0, Math.min(90, solar.elevation))
    : 0;
  const azimuth = Number.isFinite(solar.azimuth) ? solar.azimuth : 180;
  const directIntensity = solar.elevation > 0
    ? 0.55 + 0.35 * Math.sin(elevation * Math.PI / 180)
    : 0.16;

  // MapLibre's global light shades extrusion faces only; the ground shadow
  // itself is rendered separately as projected GeoJSON geometry.
  map.setLight({
    anchor: "map",
    color: "#fff7e8",
    intensity: directIntensity,
    position: [1.15, azimuth, 90 - elevation]
  });
}

type DayNightPalette = { sky: string; horizon: string; fog: string; background: string; water: string; park: string; road: string; roadGlow: string; building: string; label: string; labelHalo: string };
function paletteForElevation(elevation: number): DayNightPalette {
  if (elevation > 18) return { sky: "#7db8e8", horizon: "#dceefb", fog: "#e8f2f8", background: "#eef0e9", water: "#8fc3e8", park: "#cfe3c2", road: "#ffffff", roadGlow: "#ffffff", building: "#e3ded2", label: "#3c4a44", labelHalo: "#ffffff" };
  if (elevation > 4) return { sky: "#8fb6dd", horizon: "#f6ddba", fog: "#f2e3cb", background: "#f0ead9", water: "#7fb0d8", park: "#c2d8ae", road: "#fffaf0", roadGlow: "#ffe9c4", building: "#e8d9c2", label: "#4a4238", labelHalo: "#fff6e6" };
  if (elevation > -2) return { sky: "#5a6fb8", horizon: "#f59a5c", fog: "#c97e63", background: "#8d7a72", water: "#5d7fb8", park: "#7d8f6d", road: "#f7d9b0", roadGlow: "#ffb35c", building: "#c9a184", label: "#fff1dd", labelHalo: "#5a4636" };
  if (elevation > -8) return { sky: "#2c3566", horizon: "#b85c7a", fog: "#4a4066", background: "#33395c", water: "#2e4a7d", park: "#33473c", road: "#8d94b8", roadGlow: "#ffb35c", building: "#5c5f7d", label: "#e8e4f5", labelHalo: "#232848" };
  return { sky: "#0b1230", horizon: "#1d2a52", fog: "#141d3d", background: "#131a33", water: "#16305c", park: "#16281f", road: "#4a5578", roadGlow: "#ffc46b", building: "#2c3352", label: "#cfd6f2", labelHalo: "#0b1230" };
}

/** Cielo y paleta día→atardecer→noche estilo vídeo, según elevación solar.
 *  Solo recolorea cuando cambia la banda de elevación: arrastrar la línea
 *  temporal no debe recorrer todas las capas del estilo en cada tick. */
const paletteBandByMap = new WeakMap<MapLibreMap, string>();
function applyDayNight(map: MapLibreMap, solar: ReturnType<typeof getSolarMetrics>, force = false): void {
  const elevation = Number.isFinite(solar.elevation) ? solar.elevation : 30;
  const band = elevation > 18 ? "dia" : elevation > 4 ? "tarde" : elevation > -2 ? "atardecer" : elevation > -8 ? "anochecer" : "noche";
  if (!force && paletteBandByMap.get(map) === band) return;
  paletteBandByMap.set(map, band);
  const palette = paletteForElevation(elevation);
  const night = elevation <= -2;
  try {
    (map as unknown as { setSky?: (sky: Record<string, unknown>) => void }).setSky?.({
      "sky-color": palette.sky, "horizon-color": palette.horizon, "fog-color": palette.fog,
      "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.6, "fog-ground-blend": 0.5, "atmosphere-blend": 0.7
    });
  } catch { /* versiones sin cielo */ }
  for (const layer of map.getStyle().layers ?? []) {
    const id = layer.id.toLowerCase();
    try {
      if (layer.type === "background") map.setPaintProperty(layer.id, "background-color", palette.background);
      else if (id.includes("water")) { if (layer.type === "fill") map.setPaintProperty(layer.id, "fill-color", palette.water); }
      else if (id.includes("park") || id.includes("grass") || id.includes("wood") || id.includes("landcover")) { if (layer.type === "fill") map.setPaintProperty(layer.id, "fill-color", palette.park); }
      else if (layer.type === "line" && (id.includes("road") || id.includes("street") || id.includes("highway") || id.includes("path") || id.includes("bridge") || id.includes("tunnel"))) {
        map.setPaintProperty(layer.id, "line-color", night && (id.includes("major") || id.includes("primary") || id.includes("trunk") || id.includes("motorway")) ? palette.roadGlow : palette.road);
        if (night) map.setPaintProperty(layer.id, "line-blur", 0.6);
      }
      else if (layer.type === "symbol") {
        map.setPaintProperty(layer.id, "text-color", palette.label);
        map.setPaintProperty(layer.id, "text-halo-color", palette.labelHalo);
      }
    } catch { /* capa sin esa propiedad */ }
  }
  for (const id of ["solaris-buildings-3d-live", "solaris-buildings-3d-detail"]) {
    if (map.getLayer(id)) {
      try { map.setPaintProperty(id, "fill-extrusion-color", palette.building); } catch { /* noop */ }
    }
  }
  if (map.getLayer("solaris-night-lights")) {
    map.setLayoutProperty("solaris-night-lights", "visibility", night ? "visible" : "none");
  }
}

function osmWaysToGeoJSON(elements: Array<Record<string, unknown>>): FeatureCollection {
  const features: BuildingFeature[] = [];

  for (const element of elements) {
    if (element.type !== "way" || !Array.isArray(element.geometry)) continue;
    const tags = (element.tags && typeof element.tags === "object" ? element.tags : {}) as Record<string, string>;
    if (!tags.building) continue;

    const coordinates = (element.geometry as Array<{ lon?: number; lat?: number }>)
      .filter((point) => Number.isFinite(point.lon) && Number.isFinite(point.lat))
      .map((point) => [point.lon as number, point.lat as number]);

    if (coordinates.length < 4) continue;
    const first = coordinates[0];
    const last = coordinates[coordinates.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) coordinates.push([...first]);

    features.push({
      type: "Feature",
      id: typeof element.id === "number" ? element.id : undefined,
      properties: {
        ...parseOsmBuildingHeights(tags),
        name: typeof tags.name === "string" ? tags.name : undefined
      },
      geometry: { type: "Polygon", coordinates: [coordinates] }
    });
  }

  return { type: "FeatureCollection", features };
}

type VectorBuildingFeature = {
  id?: number | string;
  properties?: Record<string, unknown> | null;
  geometry?: {
    type?: string;
    coordinates?: unknown;
  } | null;
};

/**
 * Fallback shadow casters from the same OpenMapTiles building source used by
 * the visible 3D preview. This keeps shadows available when Overpass is slow
 * or unavailable; querySourceFeatures only sees tiles already loaded by map.
 */
function vectorTileBuildingsToGeoJSON(features: VectorBuildingFeature[]): FeatureCollection {
  const result: BuildingFeature[] = [];

  for (const feature of features) {
    const properties = feature.properties || {};
    const metrics = getOpenFreeMapBuildingMetrics(properties);
    if (!metrics || !feature.geometry) continue;

    const geometry = feature.geometry;
    const polygons = geometry.type === "Polygon"
      ? [geometry.coordinates]
      : geometry.type === "MultiPolygon" && Array.isArray(geometry.coordinates)
        ? geometry.coordinates
        : [];

    for (const polygonValue of polygons) {
      if (!Array.isArray(polygonValue) || !Array.isArray(polygonValue[0])) continue;
      const ring = (polygonValue[0] as unknown[])
        .filter((point): point is number[] =>
          Array.isArray(point) && point.length >= 2 &&
          typeof point[0] === "number" && Number.isFinite(point[0]) &&
          typeof point[1] === "number" && Number.isFinite(point[1])
        )
        .map((point) => [point[0], point[1]]);

      if (ring.length < 4) continue;
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) ring.push([...first]);

      result.push({
        type: "Feature",
        properties: {
          height: metrics.height,
          minHeight: metrics.minHeight,
          heightSource: "vector",
          name: typeof properties.name === "string" ? properties.name : undefined
        },
        geometry: { type: "Polygon", coordinates: [ring] }
      });
    }
  }

  return { type: "FeatureCollection", features: result };
}

function getVisibleVectorTileBuildings(map: MapLibreMap): FeatureCollection {
  try {
    const features = map.querySourceFeatures(OPENFREEMAP_VECTOR_SOURCE_ID, {
      sourceLayer: "building"
    }) as unknown as VectorBuildingFeature[];
    return vectorTileBuildingsToGeoJSON(features);
  } catch {
    return EMPTY_GEOJSON;
  }
}

export default function SolarisExperience() {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const solarRef = useRef<ReturnType<typeof getSolarMetrics> | null>(null);
  const buildingsRef = useRef<BuildingFeature[]>([]);
  const loadBuildingsRef = useRef<((force: boolean) => void) | null>(null);
  const redrawShadowRasterRef = useRef<(() => void) | null>(null);
  const buildingDisplayModeRef = useRef<((mode: "preview" | "detail") => void) | null>(null);
  const buildingModeRef = useRef<"preview" | "detail">("preview");
  const [mounted, setMounted] = useState(false);
  const [initialSelection] = useState(() => {
    const now = getMadridDateTime();
    return {
      date: now.date,
      time: clockFromMinutes(Math.round(minutesFromClock(now.time) / 5) * 5)
    };
  });
  const [date, setDate] = useState(initialSelection.date);
  const [time, setTime] = useState(initialSelection.time);
  const [playing, setPlaying] = useState(false);
  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);
  const [buildings, setBuildings] = useState<BuildingFeature[]>([]);
  const [loadingBuildings, setLoadingBuildings] = useState(false);
  const [canRetryBuildings, setCanRetryBuildings] = useState(false);
  const [mapMessage, setMapMessage] = useState("Preparando el mapa de Sevilla…");
  const [placeName, setPlaceName] = useState("Sevilla, España");
  const [selectedLocation, setSelectedLocation] = useState(SEVILLE);
  const [dataUpdated, setDataUpdated] = useState(false);
  const [shadowComponentCount, setShadowComponentCount] = useState(0);
  const [selectedPoint, setSelectedPoint] = useState<{ lng: number; lat: number } | null>(null);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [drawingArea, setDrawingArea] = useState(false);
  const drawingAreaRef = useRef(false);
  const [areaVertices, setAreaVertices] = useState<number[][]>([]);
  const areaVerticesRef = useRef<number[][]>([]);
  areaVerticesRef.current = areaVertices;
  const [areaReport, setAreaReport] = useState<ReturnType<typeof analyseAreaSunExposure> | null>(null);
  const [areaStatus, setAreaStatus] = useState("");
  const [areaSourceLabel, setAreaSourceLabel] = useState("");
  const [analysingArea, setAnalysingArea] = useState(false);
  const areaAnalysisRevisionRef = useRef(0);
  const [terrainOverlay, setTerrainOverlay] = useState(false);
  const [lidarOverlay, setLidarOverlay] = useState(false);
  const deckOverlayRef = useRef<{ setProps: (props: Record<string, unknown>) => void } | null>(null);
  const terraDrawRef = useRef<{ stop: () => void; setMode: (mode: string) => void } | null>(null);
  const [showHeat, setShowHeat] = useState(false);
  const [showHex, setShowHex] = useState(false);
  const [showClusters, setShowClusters] = useState(false);
  const [showShadows, setShowShadows] = useState(true);
  const [showBuildings, setShowBuildings] = useState(true);
  const showBuildingsRef = useRef(true);
  showBuildingsRef.current = showBuildings;
  const [layersOpen, setLayersOpen] = useState(false);
  const pointCardRef = useRef<HTMLDivElement | null>(null);
  const areaCardRef = useRef<HTMLDivElement | null>(null);
  const sheetTouchYRef = useRef<number | null>(null);
  const circleCustomRef = useRef(false);
  const [circleMode, setCircleMode] = useState(false);
  const [mapReady, setMapReady] = useState(0);
  const [userLocation, setUserLocation] = useState<{ lng: number; lat: number; accuracy: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [locateRequest, setLocateRequest] = useState(0);
  const autoLocateDoneRef = useRef(false);
  const layerStateRef = useRef({ heat: false, hex: false, clusters: false });
  layerStateRef.current = { heat: showHeat, hex: showHex, clusters: showClusters };
  const terrainOverlayRef = useRef(false);
  const lidarOverlayRef = useRef(false);
  drawingAreaRef.current = drawingArea;
  terrainOverlayRef.current = terrainOverlay;
  lidarOverlayRef.current = lidarOverlay;

  const heightQuality = useMemo(
    () => buildings.reduce(
      (counts, building) => {
        const source = building.properties.heightSource || "default";
        counts[source] += 1;
        return counts;
      },
      { tag: 0, levels: 0, vector: 0, default: 0 }
    ),
    [buildings]
  );

  const selectedDateTime = useMemo(() => dateTimeInMadrid(date, time), [date, time]);
  const solar = useMemo(
    () => getSolarMetrics(selectedDateTime, selectedLocation.lat, selectedLocation.lng),
    [selectedDateTime, selectedLocation]
  );
  const daylight = solar.elevation > 0;
  const solarPhase = solar.elevation <= -6 ? "night" : solar.elevation <= 0 ? "twilight" : "day";
  const solarPhaseLabel = solarPhase === "night" ? "NOCHE" : solarPhase === "twilight" ? "CREPÚSCULO" : "DÍA";
  solarRef.current = solar;
  const solarVisual = useMemo(() => getSolarVisualState(solar), [solar]);
  const lightPercent = Math.round(solarVisual.intensity * 100);
  const selectedPointShade = useMemo(() => {
    if (!selectedPoint) return null;
    if (solar.elevation <= -6) return { title: "Noche", detail: "El Sol está bajo el horizonte y no hay luz solar directa." };
    if (solar.elevation <= 0) return { title: "Crepúsculo", detail: "El Sol está justo bajo el horizonte; ya no hay luz solar directa." };
    if (solar.elevation <= 2) return { title: "Sol rasante", detail: "Las sombras se limitan a 1,8 km para mantener el análisis dentro de una escala urbana útil." };
    if (loadingBuildings) return { title: "Actualizando datos", detail: "Estamos cargando los edificios que pueden proyectar sombra sobre esta vista." };
    if (!dataUpdated || !buildings.length) return { title: "Sin datos suficientes", detail: "Todavía no hay edificios cargados para esta zona." };
    if (isPointInsideBuildingFootprint(selectedPoint.lng, selectedPoint.lat, buildings)) {
      return { title: "Dentro de un edificio", detail: "Este punto no representa una zona de suelo o una mesa; selecciona una ubicación libre." };
    }
    return isPointInBuildingShadow(selectedPoint.lng, selectedPoint.lat, buildings, solar)
      ? { title: "Sombra estimada", detail: "El rayo solar hacia este punto intersecta la huella de un edificio por debajo de su altura." }
      : { title: "Sol directo estimado", detail: "No se detecta un edificio que bloquee el rayo solar hacia este punto." };
  }, [selectedPoint, solar, loadingBuildings, dataUpdated, buildings]);
  const solarFetchBucket = `${Math.round(solar.azimuth / 10)}:${Math.round(solar.elevation * 2)}`;
  const sliderMinutes = minutesFromClock(time);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    areaAnalysisRevisionRef.current += 1;
    if (areaVerticesRef.current.length >= 3) {
      setAreaReport(null);
      setAreaSourceLabel("");
      setAreaStatus("Has cambiado la fecha o la hora. Vuelve a analizar esta zona para actualizar la estimación.");
    }
  }, [date, time]);

  useEffect(() => {
    if (!playing) return;
    const interval = window.setInterval(() => {
      setTime((current) => {
        const next = minutesFromClock(current) + 15;
        if (next > 1435) {
          setPlaying(false);
          return "23:55";
        }
        return clockFromMinutes(next);
      });
    }, 850);
    return () => window.clearInterval(interval);
  }, [playing]);

  useEffect(() => {
    let disposed = false;
    let activeMap: MapLibreMap | null = null;
    let lastFetchCenter: { lng: number; lat: number } | null = null;
    let lastFetchSunAzimuth: number | null = null;
    let lastFetchShadowReach: number | null = null;
    let lastFetchZoom: number | null = null;
    let requestSequence = 0;
    let resizeObserver: ResizeObserver | null = null;

    async function initialiseMap() {
      if (!mapContainerRef.current) return;
      try {
        const maplibre = await import("maplibre-gl");
        if (disposed || !mapContainerRef.current) return;

        maplibre.setWorkerUrl(
          new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).toString()
        );

        const map = new maplibre.Map({
          container: mapContainerRef.current,
          // Use the same OpenFreeMap/OpenMapTiles data source for the
          // Positron basemap and the 3D building layer. Mixing independent
          // CARTO and OpenFreeMap footprints caused doubled/misaligned edges.
          style: OPENFREEMAP_STYLE_URL,
          center: [SEVILLE.lng, SEVILLE.lat],
          zoom: 16.2,
          pitch: 45,
          bearing: 0,
          maxPitch: 60,
          minZoom: 13.5,
          // En móvil, limitar el pixelRatio evita renderizar a 3x sin ganancia visible.
          pixelRatio: Math.min(window.devicePixelRatio || 1, window.innerWidth <= 760 ? 2 : 2.5),
          // La atribución propia (.map-credit) ya cubre las fuentes; la de
          // MapLibre duplicaba y tapaba la línea temporal en móvil.
          attributionControl: false
        });

        activeMap = map;
        mapRef.current = map;
        map.addControl(new maplibre.NavigationControl({ visualizePitch: true }), "top-right");

        if (typeof ResizeObserver !== "undefined" && mapContainerRef.current) {
          resizeObserver = new ResizeObserver(() => {
            if (!disposed) {
              map.resize();
              window.requestAnimationFrame(() => {
                if (!disposed) redrawShadowRasterRef.current?.();
              });
            }
          });
          resizeObserver.observe(mapContainerRef.current);
        }

        map.on("load", () => {
          if (disposed) return;
          applySolarLighting(map, solarRef.current ?? getSolarMetrics(new Date(Number.NaN), 0, 0));
          applyDayNight(map, solarRef.current ?? getSolarMetrics(new Date(Number.NaN), 0, 0));
          window.requestAnimationFrame(() => {
            if (!disposed) map.resize();
          });

          map.addSource("solaris-buildings", { type: "geojson", data: EMPTY_GEOJSON as never });
          // A GeoJSON source lets MapLibre project the shadow geometry with
          // the exact same camera transform as roads and buildings.
          map.addSource("solaris-shadows", { type: "geojson", data: EMPTY_GEOJSON as never });
          map.addSource("solaris-selection", {
            type: "geojson",
            data: { type: "FeatureCollection", features: [] } as never
          });
          map.addSource("solaris-area", {
            type: "geojson",
            data: { type: "FeatureCollection", features: [] } as never
          });
          // Official IGN/CNIG reference services. These visual layers are from
          // the first PNOA-LiDAR coverage; the analysis uses numeric WCS data.
          map.addSource("solaris-terrain-reference", {
            type: "raster",
            tiles: [
              "https://servicios.idee.es/wmts/mdt?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=EL.ElevationGridCoverage&STYLE=Elevaciones&FORMAT=image%2Fpng&TILEMATRIXSET=GoogleMapsCompatible&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}"
            ],
            tileSize: 256,
            attribution: "© IGN/CNIG · MDT PNOA-LiDAR · CC BY 4.0"
          });
          map.addSource("solaris-lidar-reference", {
            type: "raster",
            tiles: [
              "https://wmts-mapa-lidar.idee.es/lidar?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=EL.GridCoverageDSM&STYLE=default&FORMAT=image%2Fpng&TILEMATRIXSET=GoogleMapsCompatible&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}"
            ],
            tileSize: 256,
            attribution: "© IGN/CNIG · Mapa LiDAR PNOA primera cobertura · CC BY 4.0"
          });

          const firstSymbolLayer = map.getStyle().layers?.find((layer) => layer.type === "symbol")?.id;
          map.addLayer({
            id: "solaris-terrain-reference-layer",
            type: "raster",
            source: "solaris-terrain-reference",
            layout: { visibility: "none" },
            paint: { "raster-opacity": 0.44, "raster-saturation": -0.2 }
          }, firstSymbolLayer);
          map.addLayer({
            id: "solaris-lidar-reference-layer",
            type: "raster",
            source: "solaris-lidar-reference",
            layout: { visibility: "none" },
            paint: { "raster-opacity": 0.58, "raster-fade-duration": 180 }
          }, firstSymbolLayer);
          map.setLayoutProperty("solaris-terrain-reference-layer", "visibility", terrainOverlayRef.current ? "visible" : "none");
          map.setLayoutProperty("solaris-lidar-reference-layer", "visibility", lidarOverlayRef.current ? "visible" : "none");
          map.addLayer({
            id: "solaris-shadows-fill",
            type: "fill",
            source: "solaris-shadows",
            paint: {
              "fill-color": "#263c4b",
              // Feature pieces overlap by design when a concave footprint is
              // swept. Composite once per layer so the same ground pixel never
              // becomes darker just because two pieces overlap.
              "fill-opacity": 1,
              "fill-layer-opacity": 0.42,
              "fill-antialias": true
            }
          }, firstSymbolLayer);
          // Positron includes a 2D building fill. Stop it where the 3D layer
          // starts, otherwise the two independent representations overlap.
          if (map.getLayer(OPENFREEMAP_2D_BUILDING_LAYER_ID)) {
            map.setLayerZoomRange(
              OPENFREEMAP_2D_BUILDING_LAYER_ID,
              OPENFREEMAP_2D_BUILDING_MIN_ZOOM,
              OPENFREEMAP_2D_BUILDING_MAX_ZOOM
            );
          }

          const hasVectorBuildingPreview = Boolean(map.getSource(OPENFREEMAP_VECTOR_SOURCE_ID));
          if (hasVectorBuildingPreview) {
            map.addLayer(OPENFREEMAP_BUILDING_LAYER as never, firstSymbolLayer);
          } else {
            setMapMessage("El estilo base no incluye el origen vectorial de edificios esperado.");
          }

          // Detailed OSM geometries replace the generalized vector preview
          // after Overpass responds. The preview remains visible on failures.
          map.addLayer(DETAILED_OSM_BUILDING_LAYER as never, firstSymbolLayer);
          const setBuildingDisplayMode = (mode: "preview" | "detail") => {
            buildingModeRef.current = mode;
            const show = showBuildingsRef.current;
            if (hasVectorBuildingPreview) {
              map.setLayoutProperty(
                "solaris-buildings-3d-live",
                "visibility",
                show && mode === "preview" ? "visible" : "none"
              );
            }
            map.setLayoutProperty(
              "solaris-buildings-3d-detail",
              "visibility",
              show && mode === "detail" ? "visible" : "none"
            );
          };
          buildingDisplayModeRef.current = setBuildingDisplayMode;

          const shadowSource = map.getSource("solaris-shadows") as GeoJSONSource;
          let shadowFrame = 0;
          const redrawShadowRaster = () => {
            // Coalesce: arrastrar la hora dispara muchos cambios por segundo;
            // basta un recálculo de sombras por frame.
            if (shadowFrame) return;
            shadowFrame = window.requestAnimationFrame(() => {
              shadowFrame = 0;
              redrawShadowNow();
            });
          };
          const redrawShadowNow = () => {
            const shadowGeometry = makeShadowSweepCollection(
              buildingsRef.current,
              solarRef.current ?? getSolarMetrics(new Date(Number.NaN), 0, 0),
              MAX_MAP_SHADOW_DISTANCE_METERS
            );
            shadowSource.setData(shadowGeometry as never);
            setShadowComponentCount(shadowGeometry.features.length);
            map.triggerRepaint();
          };
          redrawShadowRasterRef.current = redrawShadowRaster;

          map.addLayer({
            id: "solaris-selected-point",
            type: "circle",
            source: "solaris-selection",
            paint: {
              "circle-radius": 8,
              "circle-color": "#e5ae5b",
              "circle-stroke-color": "#fffdf5",
              "circle-stroke-width": 2.5,
              "circle-opacity": 1
            }
          });

          map.addLayer({
            id: "solaris-area-fill",
            type: "fill",
            source: "solaris-area",
            filter: ["==", ["get", "kind"], "polygon"],
            paint: { "fill-color": "#2e8062", "fill-opacity": 0.2 }
          });
          map.addLayer({
            id: "solaris-area-outline",
            type: "line",
            source: "solaris-area",
            filter: ["==", ["geometry-type"], "Polygon"],
            paint: { "line-color": "#23694f", "line-width": 2.5, "line-dasharray": [1.4, 1.2] }
          });
          map.addLayer({
            id: "solaris-area-vertices",
            type: "circle",
            source: "solaris-area",
            filter: ["==", ["geometry-type"], "Point"],
            paint: {
              "circle-radius": 5,
              "circle-color": "#fffefa",
              "circle-stroke-color": "#23694f",
              "circle-stroke-width": 2
            }
          });


          map.addSource("solaris-hex", { type: "geojson", data: EMPTY_GEOJSON as never });
          map.addLayer({ id: "solaris-hex-fill", type: "fill", source: "solaris-hex",
            layout: { visibility: "none" },
            paint: { "fill-color": ["interpolate", ["linear"], ["get", "sunHours"], 0, "#2554c4", 5, "#229ed6", 8, "#2ec4a6", 11, "#8cd25a", 14, "#f5be3c"], "fill-opacity": 0.55 } }, firstSymbolLayer);
          map.addLayer({ id: "solaris-hex-outline", type: "line", source: "solaris-hex",
            layout: { visibility: "none" }, paint: { "line-color": "#ffffff", "line-width": 0.6, "line-opacity": 0.5 } }, firstSymbolLayer);
          map.addSource("solaris-clusters", { type: "geojson", data: EMPTY_GEOJSON as never });
          map.addLayer({ id: "solaris-cluster-circles", type: "circle", source: "solaris-clusters",
            layout: { visibility: "none" },
            paint: { "circle-color": "#1f6fe5", "circle-opacity": 0.85, "circle-stroke-color": "#ffffff", "circle-stroke-width": 2,
              "circle-radius": ["step", ["coalesce", ["get", "point_count"], 1], 13, 10, 17, 50, 22, 200, 28] } });
          map.addLayer({ id: "solaris-cluster-count", type: "symbol", source: "solaris-clusters",
            layout: { visibility: "none", "text-field": ["to-string", ["coalesce", ["get", "point_count"], 1]], "text-size": 12, "text-font": ["Open Sans Bold", "Arial Unicode MS Bold"] },
            paint: { "text-color": "#ffffff" } });
          map.addLayer({ id: "solaris-night-lights", type: "circle", source: "solaris-clusters",
            layout: { visibility: "none" },
            paint: { "circle-color": "#ffc46b", "circle-radius": 2.2, "circle-blur": 0.9, "circle-opacity": 0.55 } });
          // Marcador de la ubicación del teléfono/navegador (solo cliente).
          map.addSource("solaris-user-location", { type: "geojson", data: EMPTY_GEOJSON as never });
          map.addLayer({ id: "solaris-user-location-halo", type: "circle", source: "solaris-user-location",
            paint: { "circle-color": "#1f6fe5", "circle-opacity": 0.22, "circle-radius": 22, "circle-stroke-color": "#1f6fe5", "circle-stroke-width": 1, "circle-stroke-opacity": 0.45 } });
          map.addLayer({ id: "solaris-user-location-dot", type: "circle", source: "solaris-user-location",
            paint: { "circle-color": "#1f6fe5", "circle-radius": 7, "circle-stroke-color": "#ffffff", "circle-stroke-width": 3 } });

          map.getCanvas().style.cursor = "crosshair";
          setMapReady((v) => v + 1);
          map.on("click", (event) => {
            if (drawingAreaRef.current) {
              setAreaVertices((current) => [...current, [event.lngLat.lng, event.lngLat.lat]]);
              setAreaReport(null);
              setAreaStatus("");
              return;
            }
            setSelectedPoint({ lng: event.lngLat.lng, lat: event.lngLat.lat });
            setMobilePanelOpen(true);
          });

          setMapMessage("Edificios 3D cargando desde teselas vectoriales…");

          const loadBuildings = async (force: boolean) => {
            if (map.getZoom() < 14.1) {
              requestSequence += 1;
              setLoadingBuildings(false);
              setCanRetryBuildings(false);
              buildingsRef.current = [];
              setBuildings([]);
              setDataUpdated(false);
              setBuildingDisplayMode("preview");
              setMapMessage("Acércate un poco más para consultar las sombras de edificios.");
              (map.getSource("solaris-buildings") as GeoJSONSource).setData(EMPTY_GEOJSON as never);
              redrawShadowRasterRef.current?.();
              return;
            }

            const center = map.getCenter();
            const bounds = map.getBounds();
            const currentSolar = solarRef.current;
            const elevation = currentSolar?.elevation ?? -1;
            const azimuth = currentSolar?.azimuth ?? 180;
            const shadowReach = getShadowFetchReachMeters(elevation);

            const angularDifference = (a: number, b: number) => {
              const difference = Math.abs(a - b) % 360;
              return Math.min(difference, 360 - difference);
            };
            const movedEnough = !lastFetchCenter ||
              Math.hypot(center.lng - lastFetchCenter.lng, center.lat - lastFetchCenter.lat) >= 0.0032;
            const zoomChangedEnough = lastFetchZoom === null || Math.abs(map.getZoom() - lastFetchZoom) >= 0.45;
            const sunChangedEnough = lastFetchSunAzimuth === null ||
              angularDifference(azimuth, lastFetchSunAzimuth) >= 18 ||
              lastFetchShadowReach === null ||
              Math.abs(shadowReach - lastFetchShadowReach) >= 250;

            if (!force && !movedEnough && !zoomChangedEnough && !sunChangedEnough) return;

            const viewChanged = movedEnough || zoomChangedEnough;
            if (viewChanged) {
              // Never leave shadows from the previous location on screen while
              // the new building window is being fetched.
              requestSequence += 1;
              setLoadingBuildings(false);
              setCanRetryBuildings(false);
              buildingsRef.current = [];
              setBuildings([]);
              setDataUpdated(false);
              setBuildingDisplayMode("preview");
              (map.getSource("solaris-buildings") as GeoJSONSource).setData(EMPTY_GEOJSON as never);
              redrawShadowRasterRef.current?.();
            }

            const metresPerDegreeLng = 111320 * Math.max(0.15, Math.cos(center.lat * Math.PI / 180));
            const sunEast = Math.sin(azimuth * Math.PI / 180) * shadowReach;
            const sunNorth = Math.cos(azimuth * Math.PI / 180) * shadowReach;

            // Request buildings up-sun from the viewport so their shadows can
            // enter the visible area. The margin follows the actual Sun vector.
            const south = bounds.getSouth() + Math.min(0, sunNorth) / 110574;
            const north = bounds.getNorth() + Math.max(0, sunNorth) / 110574;
            const west = bounds.getWest() + Math.min(0, sunEast) / metresPerDegreeLng;
            const east = bounds.getEast() + Math.max(0, sunEast) / metresPerDegreeLng;

            if ((north - south) > 0.079 || (east - west) > 0.079) {
              requestSequence += 1;
              setLoadingBuildings(false);
              setCanRetryBuildings(false);
              buildingsRef.current = [];
              setBuildings([]);
              setDataUpdated(false);
              setBuildingDisplayMode("preview");
              (map.getSource("solaris-buildings") as GeoJSONSource).setData(EMPTY_GEOJSON as never);
              redrawShadowRasterRef.current?.();
              setMapMessage("Acércate para calcular las sombras con detalle.");
              return;
            }

            lastFetchCenter = { lng: center.lng, lat: center.lat };
            lastFetchZoom = map.getZoom();
            lastFetchSunAzimuth = azimuth;
            lastFetchShadowReach = shadowReach;
            const currentRequest = ++requestSequence;
            setCanRetryBuildings(false);
            setLoadingBuildings(true);

            try {
              const apiUrl = new URL("/api/buildings", window.location.origin);
              apiUrl.searchParams.set("south", south.toFixed(5));
              apiUrl.searchParams.set("west", west.toFixed(5));
              apiUrl.searchParams.set("north", north.toFixed(5));
              apiUrl.searchParams.set("east", east.toFixed(5));
              const response = await fetch(apiUrl.toString());
              if (!response.ok) throw new Error("Overpass respondió con " + response.status);
              const payload = await response.json() as { elements?: Array<Record<string, unknown>> };
              if (disposed || currentRequest !== requestSequence) return;

              const collection = osmWaysToGeoJSON(payload.elements || []);
              buildingsRef.current = collection.features;
              setBuildings(collection.features);
              (map.getSource("solaris-buildings") as GeoJSONSource).setData(collection as never);
              if (collection.features.length) {
                setCanRetryBuildings(false);
                setBuildingDisplayMode("detail");
                setDataUpdated(true);
                setMapMessage(
                  collection.features.length.toLocaleString("es-ES") + " edificios detallados · OpenStreetMap"
                );
              } else {
                setCanRetryBuildings(false);
                const vectorFallback = getVisibleVectorTileBuildings(map);
                buildingsRef.current = vectorFallback.features;
                setBuildings(vectorFallback.features);
                setBuildingDisplayMode("preview");
                setDataUpdated(vectorFallback.features.length > 0);
                setMapMessage(
                  vectorFallback.features.length
                    ? vectorFallback.features.length.toLocaleString("es-ES") + " edificios del mapa vectorial · sombras disponibles sin Overpass"
                    : "No se han encontrado edificios con altura válida en las teselas cargadas."
                );
              }
              redrawShadowRasterRef.current?.();
            } catch {
              if (disposed || currentRequest !== requestSequence) return;
              setCanRetryBuildings(true);
              (map.getSource("solaris-buildings") as GeoJSONSource).setData(EMPTY_GEOJSON as never);
              const vectorFallback = getVisibleVectorTileBuildings(map);
              buildingsRef.current = vectorFallback.features;
              setBuildings(vectorFallback.features);
              setDataUpdated(vectorFallback.features.length > 0);
              setBuildingDisplayMode("preview");
              redrawShadowRasterRef.current?.();
              setMapMessage(
                vectorFallback.features.length
                  ? vectorFallback.features.length.toLocaleString("es-ES") + " edificios del mapa vectorial · sombras de respaldo"
                  : "Overpass no responde y aún no hay edificios con altura válida en las teselas cargadas."
              );
            } finally {
              if (!disposed && currentRequest === requestSequence) setLoadingBuildings(false);
            }
          };

          loadBuildingsRef.current = (force) => { void loadBuildings(force); };
          void loadBuildings(true);
          map.on("moveend", () => {
            redrawShadowRaster();
            void loadBuildings(false);
          });
          map.on("zoomend", () => {
            redrawShadowRaster();
            void loadBuildings(false);
          });
          map.on("idle", () => {
            // The first Overpass request can finish before vector tiles have
            // populated their source cache. Retry the free vector fallback once
            // the map is idle, so visible 3D buildings do not remain shadowless.
            if (
              disposed ||
              buildingsRef.current.length > 0 ||
              map.getZoom() < 14.1 ||
              (solarRef.current?.elevation ?? -1) <= 0
            ) return;

            const vectorFallback = getVisibleVectorTileBuildings(map);
            if (!vectorFallback.features.length) return;

            buildingsRef.current = vectorFallback.features;
            setBuildings(vectorFallback.features);
            setDataUpdated(true);
            setBuildingDisplayMode("preview");
            redrawShadowRaster();
            setMapMessage(
              vectorFallback.features.length.toLocaleString("es-ES") +
              " edificios vectoriales cargados · sombras calculadas"
            );
          });
        });

        map.on("error", (event) => {
          if (!disposed) {
            console.error("SOLARIS MapLibre error:", event.error);
            setMapMessage(
              event.error?.message
                ? "Error del mapa: " + event.error.message
                : "El mapa está teniendo problemas de conexión."
            );
          }
        });
      } catch (error) {
        console.error("SOLARIS could not initialise MapLibre:", error);
        if (!disposed) {
          setMapMessage("No se pudo iniciar el mapa. Comprueba la compatibilidad WebGL del navegador.");
        }
      }
    }

    void initialiseMap();
    return () => {
      disposed = true;
      loadBuildingsRef.current = null;
      redrawShadowRasterRef.current = null;
      resizeObserver?.disconnect();
      activeMap?.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!loadBuildingsRef.current) return;
    loadBuildingsRef.current(false);
  }, [solarFetchBucket]);

  const prevBuildingsRef = useRef<BuildingFeature[] | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    const buildingsChanged = prevBuildingsRef.current !== buildings;
    prevBuildingsRef.current = buildings;
    if (map && map.getStyle()) { applySolarLighting(map, solar); applyDayNight(map, solar, buildingsChanged); }
    redrawShadowRasterRef.current?.();
  }, [buildings, solar]);

  useEffect(() => {
    buildingDisplayModeRef.current?.(buildingModeRef.current);
  }, [showBuildings]);

  // En móvil, al tocar un punto la hoja se abre mostrando el resultado, no el buscador.
  useEffect(() => {
    if (!selectedPoint || window.innerWidth > 760) return;
    const timer = window.setTimeout(() => {
      pointCardRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, 380);
    return () => window.clearTimeout(timer);
  }, [selectedPoint]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getSource("solaris-selection")) return;
    const selection = selectedPoint
      ? {
          type: "FeatureCollection",
          features: [{
            type: "Feature",
            geometry: { type: "Point", coordinates: [selectedPoint.lng, selectedPoint.lat] },
            properties: {}
          }]
        }
      : { type: "FeatureCollection", features: [] };
    (map.getSource("solaris-selection") as GeoJSONSource).setData(selection as never);
  }, [selectedPoint]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getSource("solaris-area")) return;
    const features: Array<Record<string, unknown>> = [];
    if (areaVertices.length >= 3) {
      features.push({
        type: "Feature",
        properties: { kind: "polygon" },
        geometry: { type: "Polygon", coordinates: [[...areaVertices, areaVertices[0]]] }
      });
    } else if (areaVertices.length >= 2) {
      features.push({
        type: "Feature",
        properties: { kind: "line" },
        geometry: { type: "LineString", coordinates: areaVertices }
      });
    }
    for (const coordinate of areaVertices) {
      features.push({
        type: "Feature",
        properties: { kind: "vertex" },
        geometry: { type: "Point", coordinates: coordinate }
      });
    }
    (map.getSource("solaris-area") as GeoJSONSource).setData({
      type: "FeatureCollection", features
    } as never);
  }, [areaVertices]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (map.getLayer("solaris-terrain-reference-layer")) {
      map.setLayoutProperty("solaris-terrain-reference-layer", "visibility", terrainOverlay ? "visible" : "none");
    }
    if (map.getLayer("solaris-lidar-reference-layer")) {
      map.setLayoutProperty("solaris-lidar-reference-layer", "visibility", lidarOverlay ? "visible" : "none");
    }
  }, [terrainOverlay, lidarOverlay]);


  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getLayer("solaris-shadows-fill")) return;
    map.setLayoutProperty("solaris-shadows-fill", "visibility", showShadows ? "visible" : "none");
    for (const id of ["solaris-hex-fill", "solaris-hex-outline"]) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", showHex ? "visible" : "none");
    for (const id of ["solaris-cluster-circles", "solaris-cluster-count"]) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", showClusters ? "visible" : "none");
    if (!showHeat) deckOverlayRef.current?.setProps({ layers: [] });
    if (!showHeat && !showHex && !showClusters) return;
    // Debounce + carga diferida: la rejilla de horas de sol depende del día y
    // de los edificios, no de la hora exacta; arrastrar la línea temporal no
    // debe recalcularla ni cargar deck.gl/H3/Supercluster hasta que se piden.
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        const extras = await import("@/lib/map-extras");
        if (cancelled) return;
        const centre = map.getCenter();
        const bounds = map.getBounds();
        const effectiveBuildings = buildings.length ? buildings : getVisibleVectorTileBuildings(map).features;
        if (showClusters && map.getSource("solaris-clusters")) {
          (map.getSource("solaris-clusters") as GeoJSONSource).setData(extras.clusterBuildings(effectiveBuildings, [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()], map.getZoom()) as never);
        }
        if ((showHeat || showHex) && effectiveBuildings.length) {
          const dayStart = new Date(selectedDateTime); dayStart.setHours(0, 0, 0, 0);
          const grid = extras.computeSunGrid({ lng: centre.lng, lat: centre.lat }, effectiveBuildings, dayStart, selectedDateTime);
          if (cancelled) return;
          if (showHex && map.getSource("solaris-hex")) (map.getSource("solaris-hex") as GeoJSONSource).setData(extras.sunGridToH3GeoJSON(grid) as never);
          if (showHeat) {
            const [{ MapLibreOverlay }, { ColumnLayer }] = await Promise.all([import("@deck.gl/maplibre"), import("@deck.gl/layers")]);
            if (cancelled) return;
            const layer = new ColumnLayer({
              id: "solaris-sun-columns", data: grid, diskResolution: 6, radius: 15, extruded: true,
              elevationScale: 7, getPosition: (d: { lng: number; lat: number }) => [d.lng, d.lat],
              getElevation: (d: { sunHours: number }) => d.sunHours,
              getFillColor: (d: { sunHours: number }) => extras.sunHeatColor(d.sunHours),
              material: { ambient: 0.65, diffuse: 0.6, shininess: 32 }
            });
            if (!deckOverlayRef.current) {
              const overlay = new MapLibreOverlay({ interleaved: false, layers: [layer] });
              map.addControl(overlay as never);
              deckOverlayRef.current = overlay as never;
            } else deckOverlayRef.current.setProps({ layers: [layer] });
          }
        }
      })().catch((error) => console.error("SOLARIS capas", error));
    }, 220);
    return () => { cancelled = true; window.clearTimeout(timer); };
    // selectedDateTime solo aporta el día a la rejilla; la hora no la cambia.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showHeat, showHex, showClusters, showShadows, buildings, date, mapReady]);

  // Terra Draw escucha eventos de ratón: en táctil el arrastre movería el
  // mapa y el círculo nunca se dibujaría. En pantallas táctiles se dibuja
  // con Pointer Events propios, con el paneo desactivado mientras tanto.
  useEffect(() => {
    if (!circleMode || !circleCustomRef.current) return;
    const map = mapRef.current;
    const container = mapContainerRef.current;
    if (!map || !container) return;
    map.dragPan.disable();
    map.touchZoomRotate.disable();
    let centre: { lng: number; lat: number } | null = null;
    const ringFor = (radiusMeters: number): number[][] => {
      if (!centre) return [];
      const ring: number[][] = [];
      for (let i = 0; i < 48; i += 1) {
        const angle = (i / 48) * Math.PI * 2;
        ring.push([
          centre.lng + (Math.cos(angle) * radiusMeters) / (111320 * Math.cos(centre.lat * Math.PI / 180)),
          centre.lat + (Math.sin(angle) * radiusMeters) / 110574
        ]);
      }
      return ring;
    };
    const radiusAt = (event: PointerEvent): number => {
      if (!centre) return 0;
      const rect = container.getBoundingClientRect();
      const edge = map.unproject([event.clientX - rect.left, event.clientY - rect.top]);
      const dx = (edge.lng - centre.lng) * 111320 * Math.cos(centre.lat * Math.PI / 180);
      const dy = (edge.lat - centre.lat) * 110574;
      // El análisis admite hasta 25.000 m² (≈89 m de radio).
      return Math.min(88, Math.hypot(dx, dy));
    };
    const preview = (ring: number[][]) => {
      const source = map.getSource("solaris-area") as GeoJSONSource | undefined;
      source?.setData({
        type: "FeatureCollection",
        features: ring.length >= 3 ? [{
          type: "Feature", properties: { kind: "polygon" },
          geometry: { type: "Polygon", coordinates: [[...ring, ring[0]]] }
        }] : []
      } as never);
    };
    const onDown = (event: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      const point = map.unproject([event.clientX - rect.left, event.clientY - rect.top]);
      centre = { lng: point.lng, lat: point.lat };
      container.setPointerCapture(event.pointerId);
    };
    const onMove = (event: PointerEvent) => {
      if (!centre) return;
      preview(ringFor(radiusAt(event)));
    };
    const onUp = (event: PointerEvent) => {
      if (!centre) return;
      const radius = radiusAt(event);
      const ring = ringFor(radius);
      centre = null;
      circleCustomRef.current = false;
      setCircleMode(false);
      if (radius >= 15) {
        setAreaVertices(ring);
        setAreaStatus("Círculo listo. Pulsa «Recalcular esta zona» para analizarlo.");
        setMobilePanelOpen(true);
        window.setTimeout(() => areaCardRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }), 380);
      } else {
        preview([]);
        setAreaStatus("Arrastra un círculo más grande para delimitar la zona.");
        setMobilePanelOpen(true);
      }
    };
    container.addEventListener("pointerdown", onDown);
    container.addEventListener("pointermove", onMove);
    container.addEventListener("pointerup", onUp);
    container.addEventListener("pointercancel", onUp);
    return () => {
      container.removeEventListener("pointerdown", onDown);
      container.removeEventListener("pointermove", onMove);
      container.removeEventListener("pointerup", onUp);
      container.removeEventListener("pointercancel", onUp);
      map.dragPan.enable();
      map.touchZoomRotate.enable();
    };
  }, [circleMode]);

  const startCircleDrawing = async () => {
    const map = mapRef.current;
    if (!map) return;
    areaAnalysisRevisionRef.current += 1;
    setSelectedPoint(null); setAreaVertices([]); setAreaReport(null);
    setAreaStatus("Arrastra en el mapa para dibujar el círculo de la zona (Terra Draw).");
    setDrawingArea(false); setCircleMode(true); setMobilePanelOpen(false);
    if (window.matchMedia("(pointer: coarse)").matches) {
      circleCustomRef.current = true;
      return;
    }
    const [{ TerraDraw, TerraDrawCircleMode }, { TerraDrawMapLibreGLAdapter }] = await Promise.all([
      import("terra-draw"), import("terra-draw-maplibre-gl-adapter")
    ]);
    terraDrawRef.current?.stop();
    const draw = new TerraDraw({
      adapter: new TerraDrawMapLibreGLAdapter({ map: map as never }),
      modes: [new TerraDrawCircleMode({ styles: { fillColor: "#1f6fe5", fillOpacity: 0.22, outlineColor: "#1f6fe5", outlineWidth: 2 } })]
    });
    draw.on("finish", (id: string | number) => {
      const feature = draw.getSnapshot().find((f: { id?: string | number }) => f.id === id) as { geometry?: { type?: string; coordinates?: number[][][] } } | undefined;
      const ring = feature?.geometry?.coordinates?.[0];
      if (ring && ring.length >= 4) {
        setAreaVertices(ring.slice(0, -1));
        setAreaStatus("Círculo listo. Pulsa «Recalcular esta zona» para analizarlo.");
        setMobilePanelOpen(true);
        window.setTimeout(() => areaCardRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }), 380);
      }
      draw.stop(); terraDrawRef.current = null; setCircleMode(false);
    });
    draw.start(); draw.setMode("circle");
    terraDrawRef.current = draw as never;
  };

  const startAreaDrawing = () => {
    areaAnalysisRevisionRef.current += 1;
    setSelectedPoint(null);
    setAreaVertices([]);
    setAreaReport(null);
    setAreaStatus("Toca el mapa para añadir puntos. Cierra la zona con al menos 3 puntos.");
    setDrawingArea(true);
    setMobilePanelOpen(false);
  };

  const cancelAreaDrawing = () => {
    areaAnalysisRevisionRef.current += 1;
    setDrawingArea(false);
    setAreaVertices([]);
    setAreaReport(null);
    setAreaStatus("");
  };

  const runAreaAnalysis = async () => {
    if (areaVertices.length < 3 || analysingArea) return;
    const stats = drawnAreaStats(areaVertices);
    if (stats && (stats.areaM2 < 8 || stats.areaM2 > 25000)) {
      setAreaStatus("La zona debe tener entre 8 y 25.000 m². Dibuja un área más pequeña.");
      setMobilePanelOpen(true);
      return;
    }
    const analysisRevision = ++areaAnalysisRevisionRef.current;
    const bounds = getAreaBounds(areaVertices);
    if (!bounds) return;

    setDrawingArea(false);
    setAnalysingArea(true);
    setAreaStatus("Consultando edificios y terreno del entorno…");

    // Pull a fresh local building window so up-sun casters outside the visible
    // map are included. The free WCS request runs in parallel.
    const centreLatitude = (bounds.south + bounds.north) / 2;
    const latitudePadding = 450 / 110574;
    const longitudePadding = 450 / (111320 * Math.max(0.15, Math.cos(centreLatitude * Math.PI / 180)));
    const buildingsQuery = new URLSearchParams({
      south: String(bounds.south - latitudePadding),
      west: String(bounds.west - longitudePadding),
      north: String(bounds.north + latitudePadding),
      east: String(bounds.east + longitudePadding)
    });
    const elevationQuery = new URLSearchParams({
      west: String(bounds.west),
      south: String(bounds.south),
      east: String(bounds.east),
      north: String(bounds.north),
      buffer: "450"
    });

    // Never mix this drawn area with a stale building set from a previous
    // map location. A failed local request must fail closed, not guess.
    let analysisBuildings: BuildingFeature[] = [];
    let usedLocalBuildings = false;
    let surface: AreaExposureSurface | null = null;

    const [buildingResult, elevationResult] = await Promise.allSettled([
      fetch("/api/buildings?" + buildingsQuery.toString(), { signal: AbortSignal.timeout(16000) })
        .then(async (response) => {
          if (!response.ok) throw new Error("No se pudieron consultar los edificios del área.");
          const payload = await response.json() as { elements?: Array<Record<string, unknown>> };
          return osmWaysToGeoJSON(payload.elements || []);
        }),
      fetch("/api/elevation?" + elevationQuery.toString(), { signal: AbortSignal.timeout(24000) })
        .then(async (response) => {
          if (!response.ok) throw new Error("No hay datos de terreno disponibles.");
          return await response.json() as { dtm?: ElevationGrid; dsm?: ElevationGrid };
        })
    ]);

    if (buildingResult.status === "fulfilled" && buildingResult.value.features.length > 0) {
      analysisBuildings = buildingResult.value.features;
      usedLocalBuildings = true;
    }
    if (analysisRevision !== areaAnalysisRevisionRef.current) {
      setAnalysingArea(false);
      return;
    }

    if (elevationResult.status === "fulfilled") {
      const payload = elevationResult.value;
      if (payload.dtm && payload.dsm) surface = { dtm: payload.dtm, dsm: payload.dsm };
    }

    if (!analysisBuildings.length) {
      setAreaReport(null);
      setAreaSourceLabel("");
      setAreaStatus("No se han podido cargar edificios suficientes para esta zona. Inténtalo de nuevo más tarde.");
      setAnalysingArea(false);
      setMobilePanelOpen(true);
      return;
    }

    try {
      const result = analyseAreaSunExposure(
        [...areaVertices, areaVertices[0]],
        analysisBuildings,
        selectedDateTime,
        surface
      );
      setAreaReport(result);
      const terrainCoverage = result?.terrainCoveragePercent ?? 0;
      const sources = [
        terrainCoverage > 0
          ? "IGN/CNIG · PNOA-LiDAR primera cobertura · MDT/MDS 5 m"
          : "Sin celdas LiDAR válidas en esta zona",
        usedLocalBuildings ? analysisBuildings.length.toLocaleString("es-ES") + " edificios OSM del entorno" : "edificios OSM ya cargados"
      ];
      setAreaSourceLabel(sources.join(" · ") + (terrainCoverage > 0
        ? " · cobertura " + Math.round(terrainCoverage) + "%"
        : ""));
      setAreaStatus(result
        ? ""
        : "No se puede calcular esta zona. Dibuja un área de entre 8 y 25.000 m² y evita perímetros muy alargados.");
      setMobilePanelOpen(true);
    } finally {
      setAnalysingArea(false);
    }
  };

  const searchPlace = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const query = search.trim();
    if (!query) return;

    setSearching(true);
    try {
      const response = await fetch("/api/geocode?q=" + encodeURIComponent(query));
      if (!response.ok) throw new Error("No se ha podido buscar la dirección.");
      const results = await response.json() as Array<{ lat: string; lon: string; display_name: string }>;
      if (!results.length) {
        setMapMessage("No hemos encontrado esa dirección. Prueba con otra búsqueda.");
        return;
      }

      const result = results[0];
      const lng = Number(result.lon);
      const lat = Number(result.lat);
      if (
        !Number.isFinite(lng) || !Number.isFinite(lat) ||
        lng < -180 || lng > 180 || lat < -90 || lat > 90 ||
        !result.display_name
      ) {
        setMapMessage("El buscador ha devuelto unas coordenadas no válidas. Prueba otra búsqueda.");
        return;
      }
      if (!mapRef.current) {
        setMapMessage("El mapa todavía se está inicializando. Vuelve a intentarlo en unos segundos.");
        return;
      }
      areaAnalysisRevisionRef.current += 1;
      setDrawingArea(false);
      setAreaVertices([]);
      setAreaReport(null);
      setAreaStatus("");
      setAreaSourceLabel("");
      mapRef.current.flyTo({ center: [lng, lat], zoom: 17.2, pitch: 48, bearing: 0, duration: 1300 });
      setPlaceName(result.display_name.split(",").slice(0, 2).join(","));
      setSelectedLocation({ lat, lng });
      setSelectedPoint(null);
      setSearch("");
      setMobilePanelOpen(false);
    } catch {
      setMapMessage("La búsqueda no está disponible en este momento.");
    } finally {
      setSearching(false);
    }
  };

  // Geolocalización como antes: al abrir se pide la ubicación del
  // teléfono/navegador y se centra ahí; si se deniega o falla, el mapa se
  // queda en Sevilla sin mensajes molestos. La posición solo vive en el
  // cliente: no se envía ni se guarda en ningún servidor. Fuera de España
  // el sol y las sombras OSM siguen funcionando con esas coordenadas; solo
  // las capas IGN (relieve/LiDAR) son exclusivas de España.
  const goToMyLocation = (manual: boolean) => {
    if (!("geolocation" in navigator)) {
      if (manual) setMapMessage("Este navegador no ofrece geolocalización; el mapa se queda en Sevilla.");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const lng = pos.coords.longitude;
        const lat = pos.coords.latitude;
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
        areaAnalysisRevisionRef.current += 1;
        setDrawingArea(false);
        setAreaVertices([]);
        setAreaReport(null);
        setAreaStatus("");
        setAreaSourceLabel("");
        setUserLocation({ lng, lat, accuracy: pos.coords.accuracy });
        setLocateRequest((value) => value + 1);
        const inSpain = lng >= -18.5 && lng <= 4.5 && lat >= 27.5 && lat <= 44.5;
        setPlaceName(inSpain ? "Tu ubicación" : "Tu ubicación · fuera de España");
        setSelectedLocation({ lat, lng });
        setSelectedPoint(null);
        setMobilePanelOpen(false);
        if (!inSpain) {
          setMapMessage("Fuera de España: el sol y las sombras funcionan aquí; relieve y LiDAR del IGN solo cubren España.");
        }
      },
      () => {
        setLocating(false);
        // Al abrir, denegar es silencioso y se queda Sevilla; solo si el
        // usuario pulsa el botón se le explica por qué no se ha movido.
        if (manual) setMapMessage("Sin permiso de ubicación: el mapa se queda donde está. Actívalo en el navegador para centrarte aquí.");
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  };

  useEffect(() => {
    if (autoLocateDoneRef.current) return;
    autoLocateDoneRef.current = true;
    goToMyLocation(false);
    // Solo al abrir, como hacía antes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Marcador + centrado cuando hay posición y el mapa ya cargó (la
  // geolocalización puede resolver antes o después que MapLibre).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !userLocation || mapReady === 0) return;
    const source = map.getSource("solaris-user-location") as GeoJSONSource | undefined;
    source?.setData({
      type: "FeatureCollection",
      features: [{
        type: "Feature",
        properties: { accuracy: userLocation.accuracy },
        geometry: { type: "Point", coordinates: [userLocation.lng, userLocation.lat] }
      }]
    } as never);
    if (locateRequest > 0) {
      map.flyTo({ center: [userLocation.lng, userLocation.lat], zoom: 17, pitch: 48, bearing: 0, duration: 1200 });
    }
  }, [userLocation, locateRequest, mapReady]);

  const returnToSeville = () => {
    areaAnalysisRevisionRef.current += 1;
    setDrawingArea(false);
    setAreaVertices([]);
    setAreaReport(null);
    setAreaStatus("");
    setAreaSourceLabel("");
    mapRef.current?.flyTo({ center: [SEVILLE.lng, SEVILLE.lat], zoom: 16.2, pitch: 48, bearing: 0, duration: 1200 });
    setPlaceName("Sevilla, España");
    setSelectedLocation(SEVILLE);
    setSelectedPoint(null);
    setMobilePanelOpen(false);
  };

  const setCurrentMoment = () => {
    const now = getMadridDateTime();
    setDate(now.date);
    setTime(clockFromMinutes(Math.round(minutesFromClock(now.time) / 5) * 5));
    setPlaying(false);
  };

  const formatSolarMomentStep = (moment: Date | null) => {
    if (!moment || !Number.isFinite(moment.getTime())) return "—";
    const exactMinute = minutesFromClock(formatClock(moment));
    return clockFromMinutes(Math.round(exactMinute / 5) * 5);
  };

  const setSolarMoment = (moment: Date | null) => {
    const snappedTime = formatSolarMomentStep(moment);
    if (snappedTime === "—") return;
    setTime(snappedTime);
    setPlaying(false);
  };

  const isSolarMomentSelected = (moment: Date | null) =>
    Boolean(moment && formatSolarMomentStep(moment) === time);

  const updateDate = (value: string) => {
    if (value) {
      setDate(value);
      setPlaying(false);
    }
  };

  const sunrise = mounted ? formatClock(solar.sunrise) : "—";
  const solarNoon = mounted ? formatClock(solar.solarNoon) : "—";
  const sunset = mounted ? formatClock(solar.sunset) : "—";
  const sliderProgress = Math.max(0, Math.min(100, (sliderMinutes / 1435) * 100));
  const elevationText = mounted ? (solar.elevation > 0 ? solar.elevation.toFixed(1) + "°" : "Bajo horizonte") : "—";
  const azimuthText = mounted ? Math.round(solar.azimuth) + "°" : "—";
  const compassPoint = (bearing: number) => ["N", "NE", "E", "SE", "S", "SO", "O", "NO"][Math.round(bearing / 45) % 8];
  const solarDirectionLabel = mounted ? compassPoint(solar.azimuth) : "—";
  const shadowDirection = mounted ? Math.round(solar.shadowBearing) + "° · " + compassPoint(solar.shadowBearing) : "—";

  const dayPartLabel = solar.elevation <= -8 ? "noche" : solar.elevation <= -2 ? "anochecer" : solar.elevation <= 4 ? (sliderMinutes < 720 ? "amanecer" : "atardecer") : sliderMinutes < 780 ? "mañana" : "tarde";
  const sunsetCountdown = (() => {
    if (!solar.sunset) return "";
    const diff = Math.round((solar.sunset.getTime() - selectedDateTime.getTime()) / 60000);
    if (diff <= 0) return "el sol ya se ha puesto";
    const h = Math.floor(diff / 60); const m = diff % 60;
    return `puesta de sol en ${h > 0 ? h + " h " : ""}${m} min`;
  })();
  const areaStats = drawnAreaStats(areaVertices);

  return (
    <main className="solaris-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="SOLARIS, inicio">
          <span className="brand-mark" aria-hidden="true"><span /></span>
          <span className="brand-word">SOLARIS</span>
        </a>
        <div className="topbar-center">
          <span className="topbar-dot" />
          VISOR SOLAR URBANO
        </div>
        <div className="topbar-right">
          <span className="beta-chip">BETA</span>
          <span className="topbar-location">ESPAÑA · EUROPE/MADRID</span>
        </div>
      </header>

      <section className="intro-row">
        <div>
          <p className="eyebrow">EL MAPA DEL SOL</p>
          <h1>Encuentra tu <em>rayo de sol.</em></h1>
          <p className="intro-copy">Consulta cómo incide el sol en calles, plazas y espacios urbanos según el lugar, la fecha y la hora.</p>
        </div>
        <div className="intro-meta">
          <span className="live-indicator" />
          MODELO SOLAR EN TIEMPO SELECCIONADO
        </div>
      </section>

      <section className="workspace" aria-label="Explorador solar urbano">
        <aside className={mobilePanelOpen ? "control-panel mobile-panel-open" : "control-panel"}>
          <div className="mobile-sheet-toggle"
            onTouchStart={(event) => { sheetTouchYRef.current = event.touches[0].clientY; }}
            onTouchEnd={(event) => {
              const startY = sheetTouchYRef.current;
              sheetTouchYRef.current = null;
              if (startY === null) return;
              const delta = event.changedTouches[0].clientY - startY;
              if (delta < -36) setMobilePanelOpen(true);
              else if (delta > 36) setMobilePanelOpen(false);
            }}>
            <button type="button" onClick={() => setMobilePanelOpen((open) => !open)} aria-expanded={mobilePanelOpen} aria-controls="solar-control-content">
              <span className="mobile-sheet-grabber" />
              <span className="mobile-sheet-summary">
                <strong>{time} · {placeName}</strong>
                <small>{solarPhaseLabel} · {lightPercent}% de intensidad solar directa teórica</small>
              </span>
              <span className="mobile-sheet-chevron" aria-hidden="true">{mobilePanelOpen ? "⌄" : "⌃"}</span>
            </button>
          </div>
          <div className="control-panel-content" id="solar-control-content">
          <div className="panel-section location-section">
            <div className="section-heading">
              <span className="section-index">01</span>
              <span>LOCALIZACIÓN</span>
            </div>
            <form className="search-form" onSubmit={searchPlace}>
              <span className="search-icon" aria-hidden="true">⌕</span>
              <input
                type="search"
                enterKeyHint="search"
                autoComplete="off"
                aria-label="Buscar una dirección o lugar"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Busca una calle, plaza o terraza"
              />
              <button type="submit" disabled={searching} aria-label="Buscar lugar">
                {searching ? "…" : "↗"}
              </button>
            </form>
            <div className="location-current">
              <span className="pin-icon">⌖</span>
              <span>{placeName}</span>
              <button type="button" onClick={returnToSeville} title="Volver al centro de Sevilla">Centrar</button>
            </div>
          </div>

          <div className="panel-section">
            <div className="section-heading">
              <span className="section-index">02</span>
              <span>FECHA Y HORA</span>
            </div>
            <label className="field-label" htmlFor="solar-date">DÍA DE CONSULTA</label>
            <div className="date-field">
              <span aria-hidden="true">▦</span>
              <input id="solar-date" type="date" value={date} onChange={(event) => updateDate(event.target.value)} />
            </div>
            <div className="time-field-header">
              <label className="field-label" htmlFor="solar-time">HORA LOCAL</label>
              <button className="text-button" type="button" onClick={setCurrentMoment}>Ahora</button>
            </div>
            <div className="time-value-row">
              <strong>{time}</strong>
              <span>Europe / Madrid</span>
            </div>
            <input
              id="solar-time"
              className="time-slider"
              aria-label="Cambiar hora solar"
              aria-valuetext={`${time}, hora local`}
              type="range"
              min="0"
              max="1435"
              step="5"
              value={sliderMinutes}
              style={{ "--slider-progress": `${sliderProgress}%` } as CSSProperties}
              onChange={(event) => {
                setTime(clockFromMinutes(Number(event.target.value)));
                setPlaying(false);
              }}
            />
            <div className="slider-labels"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:55</span></div>
            <div className="solar-moments" role="group" aria-label="Saltar a los momentos solares clave">
              <button
                type="button"
                className={isSolarMomentSelected(solar.sunrise) ? "solar-moment is-active" : "solar-moment"}
                onClick={() => setSolarMoment(solar.sunrise)}
                disabled={!solar.sunrise}
                aria-pressed={isSolarMomentSelected(solar.sunrise)}
                title={`Ir a la salida del sol (paso de 5 minutos): ${formatSolarMomentStep(solar.sunrise)}`}
              >
                <span>SALIDA</span><strong>{formatSolarMomentStep(solar.sunrise)}</strong>
              </button>
              <button
                type="button"
                className={isSolarMomentSelected(solar.solarNoon) ? "solar-moment is-active" : "solar-moment"}
                onClick={() => setSolarMoment(solar.solarNoon)}
                disabled={!solar.solarNoon}
                aria-pressed={isSolarMomentSelected(solar.solarNoon)}
                title={`Ir al mediodía solar (paso de 5 minutos): ${formatSolarMomentStep(solar.solarNoon)}`}
              >
                <span>MEDIODÍA</span><strong>{formatSolarMomentStep(solar.solarNoon)}</strong>
              </button>
              <button
                type="button"
                className={isSolarMomentSelected(solar.sunset) ? "solar-moment is-active" : "solar-moment"}
                onClick={() => setSolarMoment(solar.sunset)}
                disabled={!solar.sunset}
                aria-pressed={isSolarMomentSelected(solar.sunset)}
                title={`Ir a la puesta de sol (paso de 5 minutos): ${formatSolarMomentStep(solar.sunset)}`}
              >
                <span>PUESTA</span><strong>{formatSolarMomentStep(solar.sunset)}</strong>
              </button>
            </div>
            <div className="timeline-actions">
              <button
                type="button"
                className={playing ? "play-button is-playing" : "play-button"}
                onClick={() => setPlaying((value) => !value)}
                aria-pressed={playing}
                aria-label={playing ? "Pausar el recorrido solar" : "Reproducir el recorrido solar"}
              >
                <span>{playing ? "Ⅱ" : "▶"}</span>
                {playing ? "Pausar recorrido" : "Ver movimiento del sol"}
              </button>
              <span className="step-note">+15 MIN / 0,85 S</span>
            </div>
          </div>

          <div className="sun-card">
            <div className="sun-card-top">
              <div>
                <span className="sun-card-kicker">POSICIÓN SOLAR</span>
                <div className="sun-status">
                  <span className={solarPhase === "night" ? "sun-status-dot is-night" : solarPhase === "twilight" ? "sun-status-dot is-twilight" : "sun-status-dot"} />
                  {solarPhase === "night" ? "NOCHE · SIN SOL DIRECTO" : solarPhase === "twilight" ? "AMANECER / ATARDECER" : "DÍA · SOL SOBRE HORIZONTE"}
                </div>
              </div>
              <div
                className={`solar-intensity-ring is-${solarPhase}`}
                role="img"
                aria-label={`Intensidad solar directa teórica: ${lightPercent}%`}
                title={`Intensidad solar directa teórica: ${lightPercent}%`}
              >
                <svg viewBox="0 0 42 42" aria-hidden="true">
                  <circle cx="21" cy="21" r="15" className="solar-ring-track" />
                  <circle
                    cx="21"
                    cy="21"
                    r="15"
                    className="solar-ring-value"
                    style={{ strokeDasharray: `${94.25 * lightPercent / 100} 94.25` }}
                  />
                  <text x="21" y="24.5" className="solar-ring-label">{lightPercent}%</text>
                </svg>
              </div>
            </div>
            <div className="sun-stats">
              <div><span>ELEVACIÓN</span><strong>{elevationText}</strong></div>
              <div><span>AZIMUT</span><strong>{azimuthText}</strong></div>
              <div><span>SALIDA</span><strong>{sunrise}</strong></div>
              <div><span>PUESTA</span><strong>{sunset}</strong></div>
            </div>
            <div className="sun-card-foot">
              <span>DIRECCIÓN DE SOMBRA</span><strong>{shadowDirection}</strong>
            </div>
          </div>

          <div ref={pointCardRef} className={selectedPoint ? "point-check-card has-result" : "point-check-card"}>
            <div className="point-check-heading">
              <span className="sun-card-kicker">03 · COMPROBAR UN PUNTO</span>
              {selectedPoint && (
                <button type="button" className="point-clear" onClick={() => setSelectedPoint(null)} aria-label="Quitar punto seleccionado">×</button>
              )}
            </div>
            {selectedPoint && selectedPointShade ? (
              <>
                <strong className={
                  selectedPointShade.title === "Sombra estimada" ? "point-check-result is-shaded" :
                  selectedPointShade.title === "Sol directo estimado" ? "point-check-result is-sunny" : "point-check-result"
                }>
                  <span className="point-check-indicator" />
                  {selectedPointShade.title}
                </strong>
                <p>{selectedPointShade.detail}</p>
                <span className="point-coordinates">
                  {selectedPoint.lat.toFixed(5)} · {selectedPoint.lng.toFixed(5)}
                </span>
              </>
            ) : (
              <p>Haz clic en cualquier lugar del mapa para estimar si recibe sol directo o sombra de edificios.</p>
            )}
          </div>

          <div ref={areaCardRef} className="area-analysis-card">
            <div className="area-analysis-heading">
              <span className="section-index">05</span>
              <div><strong>ANALIZAR UNA ZONA</strong><small>¿Cuánto sol recibe este espacio?</small></div>
            </div>
            <p>Dibuja el perímetro de una terraza, patio o plaza. Mediremos qué proporción de los puntos de suelo recibe sol ahora y cuántas horas acumula durante el día.</p>
            <button type="button" className="area-draw-button" onClick={areaVertices.length >= 3 && !areaReport ? runAreaAnalysis : startAreaDrawing} disabled={loadingBuildings || analysingArea}>
              <span aria-hidden="true">⌖</span> {areaReport ? "Dibujar otra zona" : areaVertices.length >= 3 ? "Recalcular esta zona" : "Dibujar zona en el mapa"}
            </button>
            <button type="button" className="area-circle-button" onClick={startCircleDrawing} disabled={analysingArea}>
              <span aria-hidden="true">◯</span> {circleMode ? "Dibujando círculo…" : "Dibujar con círculo"}
            </button>
            {areaStats && <p className="area-status">Zona: {Math.round(areaStats.areaM2).toLocaleString("es-ES")} m² · centro {areaStats.centroid[1].toFixed(5)}, {areaStats.centroid[0].toFixed(5)}</p>}
            {areaStatus && <p className="area-status" role="status">{areaStatus}</p>}
            {analysingArea && <p className="area-status is-loading" role="status">Analizando edificios, terreno y posición solar…</p>}
            {areaReport && (
              <div className="area-results">
                <div className="area-result-primary">
                  <span>PUNTOS CON SOL AHORA</span>
                  <strong>{Math.round(areaReport.sunlitNowPercent)}<small>%</small></strong>
                </div>
                <div className="area-result-grid">
                  <div><span>MEDIA DIARIA</span><strong>{areaReport.averageSunHours.toFixed(1).replace(".", ",")} h</strong></div>
                  <div><span>4 H O MÁS</span><strong>{Math.round(areaReport.fourPlusHoursPercent)}%</strong></div>
                  <div><span>ÁREA DIBUJADA</span><strong>{Math.round(areaReport.areaM2).toLocaleString("es-ES")} m²</strong></div>
                  <div><span>PUNTOS ANALIZADOS</span><strong>{areaReport.groundSampleCount}</strong></div>
                </div>
                <div className="area-source-note">Consulta: {date} · {time} (Europe/Madrid)</div>
                <div className="area-source-note">{areaSourceLabel}</div>
                <div className="area-coverage-note">Muestreo cada {areaReport.sampleSpacingMeters.toFixed(1).replace(".", ",")} m. LiDAR válido en {Math.round(areaReport.terrainCoveragePercent)}% de las muestras. El porcentaje de sol representa puntos muestreados, no una medición topográfica certificada.</div>
                <button type="button" className="area-clear-button" onClick={cancelAreaDrawing}>Quitar zona y resultado</button>
              </div>
            )}
            <div className="area-model-disclaimer">La capa numérica de relieve/superficie disponible es de 5 m (vuelos 2009–2015, primera cobertura LiDAR). El análisis comprueba obstáculos hasta 400 m. Puede omitir cambios recientes, copas permeables, toldos, pérgolas y mobiliario.</div>
          </div>

          <div className="panel-legend">
            <div className="section-heading">
              <span className="section-index">04</span>
              <span>LECTURA DEL MAPA</span>
            </div>
            <div className="legend-row"><span className="legend-swatch legend-shadow" /><span>Sombra proyectada de edificios</span></div>
            <div className="legend-row"><span className="legend-swatch legend-sun" /><span>Suelo con sol directo estimado</span></div>
            <div className="legend-row"><span className="legend-swatch legend-building" /><span>Edificios 3D detectados</span></div>
            <div className="height-quality" aria-label="Procedencia de las alturas de edificios">
              <div><strong>{heightQuality.tag.toLocaleString("es-ES")}</strong><span>ALTURA OSM</span></div>
              <div><strong>{heightQuality.levels.toLocaleString("es-ES")}</strong><span>POR PLANTAS</span></div>
              <div><strong>{heightQuality.vector.toLocaleString("es-ES")}</strong><span>TES. VECTOR</span></div>
              <div><strong>{heightQuality.default.toLocaleString("es-ES")}</strong><span>ESTIMADA</span></div>
            </div>
            <div className="data-status" role="status" aria-live="polite" aria-atomic="true">
              <span className={loadingBuildings ? "status-pulse is-loading" : "status-pulse"} />
              <span>{mapMessage}</span>
              {canRetryBuildings && (
                <button type="button" className="status-retry" onClick={() => loadBuildingsRef.current?.(true)}>
                  Reintentar
                </button>
              )}
            </div>
          </div>

          <div className="panel-disclaimer">
            <span className="info-symbol">i</span>
            <p>Estimación con huellas OSM y alturas de calidad mixta. Aún no incluye LiDAR, árboles, toldos ni fachadas detalladas; no garantiza el sol de una mesa concreta.</p>
          </div>
          </div>
        </aside>

        <div className="map-panel">
          <div
            ref={mapContainerRef}
            className="map-canvas"
            role="application"
            aria-label="Mapa 3D interactivo. Usa el ratón o los controles de navegación para explorar y selecciona un punto para comprobar la sombra estimada."
          />
          <div className="map-lighting" style={{ opacity: solarVisual.darkness }} aria-hidden="true" />
          <div className="map-daylight" style={{ opacity: solarVisual.sunlight }} aria-hidden="true" />
          <div className="map-golden-hour" style={{ opacity: solarVisual.warmth }} aria-hidden="true" />
          <div className="map-solar-panel" aria-label="Posición real del Sol en la bóveda celeste local">
            <div className="map-solar-panel-head">
              <span>POSICIÓN DEL SOL</span>
              <strong>{solarPhaseLabel}</strong>
            </div>
            <svg className="map-sky-dome" viewBox="0 0 100 100" role="img" aria-label={`Azimut ${azimuthText}, elevación ${elevationText}`}>
              <circle cx="50" cy="50" r="40" className="sky-horizon" />
              <circle cx="50" cy="50" r="27" className="sky-ring" />
              <circle cx="50" cy="50" r="13.5" className="sky-ring" />
              <path d="M50 8 V92 M8 50 H92 M20.5 20.5 L79.5 79.5 M79.5 20.5 L20.5 79.5" className="sky-crosshair" />
              <text x="50" y="5" className="sky-cardinal">N</text>
              <text x="95" y="52" className="sky-cardinal">E</text>
              <text x="50" y="99" className="sky-cardinal">S</text>
              <text x="5" y="52" className="sky-cardinal">O</text>
              {solarVisual.visible && (
                <>
                  <line x1="50" y1="50" x2={solarVisual.sunX} y2={solarVisual.sunY} className="sky-sun-ray" />
                  <circle cx={solarVisual.sunX} cy={solarVisual.sunY} r="5.2" className="sky-sun-glow" />
                  <circle cx={solarVisual.sunX} cy={solarVisual.sunY} r="2.8" className="sky-sun-point" />
                </>
              )}
              <circle cx="50" cy="50" r="1.5" className="sky-zenith" />
            </svg>
            <div className="map-solar-readouts">
              <span>AZIMUT <strong>{azimuthText}</strong></span>
              <span>ELEVACIÓN <strong>{elevationText}</strong></span>
            </div>
          </div>
          <div className="map-top-label">
            <span className="map-label-kicker">EXPLORANDO</span>
            <strong>{placeName}</strong>
            <div className={`map-phase-flag is-${solarPhase}`}>{solarPhase === "night" ? "NOCHE · SIN LUZ SOLAR" : solarPhase === "twilight" ? "CREPÚSCULO" : "DÍA · LUZ SOLAR"}</div>
            <div className="map-light-reading">
              <span>INTENSIDAD DIRECTA TEÓRICA</span>
              <strong>{lightPercent}%</strong>
            </div>
            <div className="map-light-meter">
              <span style={{ width: `${lightPercent}%` }} />
            </div>
          </div>
          <div className="map-date-chip">
            <span className={solarPhase === "night" ? "map-chip-sun is-night" : "map-chip-sun"}>{solarPhase === "night" ? "☾" : "☼"}</span>
            {Number.isFinite(selectedDateTime.getTime()) ? new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "short", year: "numeric" }).format(selectedDateTime) : "—"}
            <span className="chip-divider" />
            {time}
          </div>
          <button type="button" className="map-layers-toggle glass-panel" aria-expanded={layersOpen} aria-controls="solaris-layers"
            onClick={() => setLayersOpen((open) => !open)}>
            <span aria-hidden="true">▦</span> Capas
          </button>
          <button type="button" className={locating ? "map-locate-button glass-panel is-locating" : "map-locate-button glass-panel"}
            aria-label="Ir a mi ubicación" aria-busy={locating} title="Mi ubicación"
            onClick={() => goToMyLocation(true)}>
            <span aria-hidden="true">◎</span>
          </button>
          <div id="solaris-layers" className={layersOpen ? "map-layer-toolbar glass-panel is-open" : "map-layer-toolbar glass-panel"} aria-label="Capas del mapa">
            {([
              ["Edificios 3D", showBuildings, setShowBuildings], ["Sombras", showShadows, setShowShadows],
              ["Columnas de sol", showHeat, setShowHeat], ["Hexágonos H3", showHex, setShowHex],
              ["Puntos", showClusters, setShowClusters], ["Relieve IGN", terrainOverlay, setTerrainOverlay],
              ["LiDAR", lidarOverlay, setLidarOverlay]
            ] as Array<[string, boolean, ((fn: (v: boolean) => boolean) => void) | null]>).map(([label, active, setter]) => (
              <button key={label} type="button" className={active ? "map-layer-switch is-active" : "map-layer-switch"} aria-pressed={active}
                onClick={() => setter?.((value) => !value)} disabled={!setter}>
                <span>{label}</span><span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
              </button>
            ))}
          </div>
          {drawingArea && (
            <div className="map-draw-toolbar" role="status" aria-live="polite">
              <div><strong>DELIMITA LA ZONA</strong><span>{areaVertices.length} puntos · mínimo 3</span></div>
              <button type="button" onClick={() => setAreaVertices((points) => points.slice(0, -1))} disabled={areaVertices.length === 0}>Deshacer</button>
              <button type="button" className="is-finish" onClick={runAreaAnalysis} disabled={areaVertices.length < 3 || analysingArea}>Analizar</button>
              <button type="button" onClick={cancelAreaDrawing} aria-label="Cancelar dibujo">×</button>
            </div>
          )}
          <div className="map-timeline glass-panel">
            <div className="map-timeline-head">
              <strong>{time}</strong><span>{dayPartLabel}</span>
              <small>{sunsetCountdown} · salida {sunrise} · puesta {sunset}</small>
              <button type="button" className="map-timeline-play" onClick={() => setPlaying((v) => !v)} aria-label={playing ? "Pausar recorrido" : "Reproducir recorrido"}>{playing ? "Ⅱ" : "▶"}</button>
            </div>
            <input className="map-timeline-slider" aria-label="Cambiar hora del día" type="range" min="0" max="1435" step="5" value={sliderMinutes}
              onChange={(event) => { setTime(clockFromMinutes(Number(event.target.value))); setPlaying(false); }} />
            <div className="map-timeline-labels"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>
          </div>
          <div className="map-bottom-left">
            <span className="map-scale-line" />
            <span>
              {solarPhase === "night"
                ? "NOCHE · SIN SOMBRAS SOLARES"
                : solarPhase === "twilight"
                  ? "CREPÚSCULO · SIN SOL DIRECTO"
                  : solar.elevation <= 2
                    ? "SOL RASANTE · SOMBRAS MUY LARGAS"
                    : shadowComponentCount > 0
                      ? `SOMBRAS ACTIVAS · ${shadowComponentCount.toLocaleString("es-ES")} PIEZAS`
                      : loadingBuildings
                        ? "CALCULANDO SOMBRAS…"
                        : "SIN GEOMETRÍAS DE SOMBRA"}
            </span>
          </div>
          <div className="map-credit">© OpenFreeMap · © OpenMapTiles · © OpenStreetMap · © IGN/CNIG (CC BY 4.0)</div>
        </div>
      </section>

      <footer className="page-footer">
        <span>© 2026 SOLARIS</span>
        <span>DISEÑADO PARA SEGUIR LA LUZ.</span>
        <span>DATOS ABIERTOS · MODELO EN DESARROLLO</span>
      </footer>
    </main>
  );
}
