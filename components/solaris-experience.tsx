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
import TerraceFinder, { type TerraceResult } from "@/components/terrace-finder";

const SEVILLE = { lng: -5.9915, lat: 37.3886 };
const EMPTY_GEOJSON: FeatureCollection = EMPTY_FEATURES;
const FIELD_OBSERVATIONS_KEY = "solaris-field-observations-v1";

type FieldObservation = {
  observedAt: string;
  longitude: number;
  latitude: number;
  observedDirectSun: boolean;
  predictedDirectSun: boolean;
  vegetationPotential: boolean;
  predictionSource: string;
  resolutionMeters: number;
  solarElevationDegrees: number;
  solarAzimuthDegrees: number;
};

type GooglePlacesLocation = {
  lat: number | (() => number);
  lng: number | (() => number);
};

type GooglePlacesEntry = {
  id?: string;
  displayName?: string;
  location?: GooglePlacesLocation;
};

type GooglePlacesSearchElement = HTMLElement & {
  places?: GooglePlacesEntry[];
};

type GooglePlacesTextSearchRequestElement = HTMLElement & {
  textQuery?: string;
};

type GoogleMapsWindow = {
  google?: {
    maps?: {
      importLibrary?: (library: string) => Promise<unknown>;
    };
  };
};

const GOOGLE_MAPS_DEMO_KEY =
  process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY?.trim() || process.env.NEXT_PUBLIC_GOOGLE_MAPS_DEMO_KEY?.trim() || "";
let googleMapsDemoScriptPromise: Promise<void> | null = null;

function loadGoogleMapsDemoScript(apiKey: string): Promise<void> {
  const mapsWindow = window as unknown as GoogleMapsWindow;
  if (mapsWindow.google?.maps?.importLibrary) return Promise.resolve();
  if (googleMapsDemoScriptPromise) return googleMapsDemoScriptPromise;

  googleMapsDemoScriptPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.dataset.solarisGoogleMaps = "true";
    script.src =
      "https://maps.googleapis.com/maps/api/js?key=" +
      encodeURIComponent(apiKey) +
      "&v=weekly&libraries=places&loading=async&callback=__solarisGoogleReady";
    script.async = true;
    script.defer = true;
    script.referrerPolicy = "strict-origin-when-cross-origin";
    (window as unknown as Record<string, unknown>).__solarisGoogleReady = () => {
      window.clearTimeout(timeout);
      resolve();
    };
    const timeout = window.setTimeout(() => {
      googleMapsDemoScriptPromise = null;
      script.remove();
      reject(new Error("Google Maps no respondió en 12 segundos."));
    }, 12000);
    script.onload = () => {
      // With loading=async the callback fires when libraries are ready;
      // resolve on load only if importLibrary already exists.
      if ((window as unknown as GoogleMapsWindow).google?.maps?.importLibrary) {
        window.clearTimeout(timeout);
        resolve();
      }
    };
    script.onerror = () => {
      window.clearTimeout(timeout);
      googleMapsDemoScriptPromise = null;
      reject(new Error("No se pudo cargar Google Maps. Comprueba la clave y el dominio autorizado."));
    };
    document.head.appendChild(script);
  });

  return googleMapsDemoScriptPromise;
}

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
  const [mounted, setMounted] = useState(false);
  const [mapStyleLoaded, setMapStyleLoaded] = useState(false);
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
  const [searchStatus, setSearchStatus] = useState("");
  const googlePlacesContainerRef = useRef<HTMLDivElement | null>(null);
  const googlePlacesRequestRef = useRef<GooglePlacesTextSearchRequestElement | null>(null);
  const googlePlacesQueryRef = useRef("");
  const googlePlacesTimeoutRef = useRef<number | null>(null);
  const [googlePlacesReady, setGooglePlacesReady] = useState(false);
  const [googlePlacesQuery, setGooglePlacesQuery] = useState("");
  const [googlePlacesError, setGooglePlacesError] = useState("");
  const [suggestions, setSuggestions] = useState<Array<{
    lat: string;
    lon: string;
    display_name: string;
    mainText?: string;
    secondaryText?: string;
  }>>([]);
  const [buildings, setBuildings] = useState<BuildingFeature[]>([]);
  const [loadingBuildings, setLoadingBuildings] = useState(false);
  const [canRetryBuildings, setCanRetryBuildings] = useState(false);
  const [mapMessage, setMapMessage] = useState("Preparando el mapa de Sevilla…");
  const [placeName, setPlaceName] = useState("Sevilla, España");
  const [selectedLocation, setSelectedLocation] = useState(SEVILLE);
  const [mapCenter, setMapCenter] = useState(SEVILLE);
  const [terraceMapResults, setTerraceMapResults] = useState<TerraceResult[]>([]);
  const [selectedTerraceId, setSelectedTerraceId] = useState<string | null>(null);
  const [terracePopup, setTerracePopup] = useState<{name:string;sunUntil:string;lng:number;lat:number}|null>(null);
  const [dataUpdated, setDataUpdated] = useState(false);
  const [shadowComponentCount, setShadowComponentCount] = useState(0);
  const [selectedPoint, setSelectedPoint] = useState<{ lng: number; lat: number } | null>(null);
  const [fieldObservations, setFieldObservations] = useState<FieldObservation[]>([]);
  const [recordingFieldObservation, setRecordingFieldObservation] = useState(false);
  const [fieldObservationMessage, setFieldObservationMessage] = useState("");
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [showHint, setShowHint] = useState(false);
  useEffect(() => {
    try { setShowHint(!window.localStorage.getItem("solaris-hint-v1")); } catch { setShowHint(true); }
  }, []);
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
    try {
      const stored = window.localStorage.getItem(FIELD_OBSERVATIONS_KEY);
      if (stored) {
        const parsed = JSON.parse(stored) as FieldObservation[];
        if (Array.isArray(parsed)) setFieldObservations(parsed.filter((item) =>
          item && typeof item.observedAt === "string" &&
          Number.isFinite(item.longitude) && Number.isFinite(item.latitude) &&
          typeof item.observedDirectSun === "boolean" &&
          typeof item.predictedDirectSun === "boolean"
        ));
      }
    } catch {
      // A malformed local observation file must not prevent the map starting.
    }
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
          maxZoom: 19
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
          map.addSource("solaris-terraces", {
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
              "fill-color": "#1d3557",
              // Feature pieces overlap by design when a concave footprint is
              // swept. Composite once per layer so the same ground pixel never
              // becomes darker just because two pieces overlap.
              "fill-opacity": 1,
              "fill-layer-opacity": 0.48,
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
            if (hasVectorBuildingPreview) {
              map.setLayoutProperty(
                "solaris-buildings-3d-live",
                "visibility",
                mode === "preview" ? "visible" : "none"
              );
            }
            map.setLayoutProperty(
              "solaris-buildings-3d-detail",
              "visibility",
              mode === "detail" ? "visible" : "none"
            );
          };

          const shadowSource = map.getSource("solaris-shadows") as GeoJSONSource;
          let shadowFrame = 0;
          const redrawShadowRaster = () => {
            // Coalesce bursts (time scrubbing, playback) into one redraw
            // per animation frame instead of rebuilding geometry per tick.
            if (shadowFrame) return;
            shadowFrame = requestAnimationFrame(() => {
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

          map.addLayer({
            id: "solaris-terraces-points",
            type: "circle",
            source: "solaris-terraces",
            paint: {
              "circle-radius": ["case", ["boolean", ["get", "selected"], false], 10, 7],
              "circle-color": [
                "match", ["get", "exposure"],
                "sun", "#d9a255",
                "shade", "#547d8c",
                "mixed", "#a78e5d",
                "#8b9990"
              ],
              "circle-stroke-color": "#fffefa",
              "circle-stroke-width": 2.5,
              "circle-opacity": 0.98
            }
          });
          map.on("click", "solaris-terraces-points", (event) => {
            const feature = event.features?.[0];
            const coordinates = (feature?.geometry as { coordinates?: unknown } | undefined)?.coordinates;
            const properties = (feature?.properties ?? {}) as Record<string, unknown>;
            const lng = Array.isArray(coordinates) ? Number(coordinates[0]) : Number.NaN;
            const lat = Array.isArray(coordinates) ? Number(coordinates[1]) : Number.NaN;
            const id = String(properties.id ?? "");
            if (!id || !Number.isFinite(lng) || !Number.isFinite(lat)) return;
            setSelectedTerraceId(id);
            setTerracePopup({ name: String(properties.name ?? "Bar"), sunUntil: String(properties.sunUntil ?? ""), lng, lat });
            setSelectedPoint({ lng, lat });
            setSelectedLocation({ lng, lat });
            setMobilePanelOpen(true);
          });
          map.on("mouseenter", "solaris-terraces-points", () => {
            map.getCanvas().style.cursor = "pointer";
          });
          map.on("mouseleave", "solaris-terraces-points", () => {
            map.getCanvas().style.cursor = "crosshair";
          });
          setMapStyleLoaded(true);

          map.getCanvas().style.cursor = "crosshair";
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
            const centre = map.getCenter();
            setMapCenter({ lng: centre.lng, lat: centre.lat });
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

  useEffect(() => {
    const map = mapRef.current;
    if (map) applySolarLighting(map, solar);
    redrawShadowRasterRef.current?.();
  }, [buildings, solar]);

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
    if (!map || !map.getSource("solaris-terraces")) return;
    const features = terraceMapResults.map((result) => ({
      type: "Feature",
      id: result.id,
      geometry: {
        type: "Point",
        coordinates: [result.longitude, result.latitude]
      },
      properties: {
        id: result.id,
        name: result.name,
        sunUntil: result.sunUntil ?? "",
        exposure: result.exposure,
        selected: result.id === selectedTerraceId
      }
    }));
    (map.getSource("solaris-terraces") as GeoJSONSource).setData({
      type: "FeatureCollection", features
    } as never);
  }, [terraceMapResults, selectedTerraceId, mapStyleLoaded]);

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

  const recordFieldObservation = async (observedDirectSun: boolean) => {
    if (!selectedPoint || recordingFieldObservation) return;
    if (selectedPointShade?.title === "Dentro de un edificio") {
      setFieldObservationMessage("Selecciona un punto de suelo, no la huella de un edificio.");
      return;
    }
    setRecordingFieldObservation(true);
    setFieldObservationMessage("Contrastando el punto con la superficie LiDAR NPC02…");
    try {
      const response = await fetch("/api/lidar/check-point", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          longitude: selectedPoint.lng,
          latitude: selectedPoint.lat
        }),
        signal: AbortSignal.timeout(30000)
      });
      const payload = await response.json() as {
        predictedDirectSun?: boolean;
        vegetationPotential?: boolean;
        observedAt?: string;
        source?: string;
        resolutionMeters?: number;
        solarElevationDegrees?: number;
        solarAzimuthDegrees?: number;
        error?: string;
      };
      if (!response.ok || typeof payload.predictedDirectSun !== "boolean") {
        throw new Error(payload.error || "No hay cobertura NPC02 continua suficiente para validar este punto.");
      }
      const observation: FieldObservation = {
        observedAt: payload.observedAt || new Date().toISOString(),
        longitude: selectedPoint.lng,
        latitude: selectedPoint.lat,
        observedDirectSun,
        predictedDirectSun: payload.predictedDirectSun,
        vegetationPotential: payload.vegetationPotential === true,
        predictionSource: payload.source || "PNOA-LiDAR NPC02",
        resolutionMeters: payload.resolutionMeters || 0.5,
        solarElevationDegrees: payload.solarElevationDegrees ?? 0,
        solarAzimuthDegrees: payload.solarAzimuthDegrees ?? 0
      };
      setFieldObservations((current) => {
        const next = [...current, observation].slice(-2000);
        try {
          window.localStorage.setItem(FIELD_OBSERVATIONS_KEY, JSON.stringify(next));
        } catch {
          setFieldObservationMessage("Observación calculada, pero el navegador no ha podido guardarla localmente.");
        }
        return next;
      });
      setFieldObservationMessage(
        observation.vegetationPotential
          ? "Registrada con posible oclusión vegetal. Se conserva en el CSV, pero se excluye de la precisión del modelo de edificios."
          : observation.observedDirectSun === observation.predictedDirectSun
            ? "Coincide: observación y predicción indican " + (observedDirectSun ? "sol directo." : "sombra de edificios.")
            : "No coincide: observación y predicción son distintas. Se ha guardado para el análisis de errores."
      );
    } catch (error) {
      setFieldObservationMessage(error instanceof Error ? error.message : "No se pudo registrar la observación.");
    } finally {
      setRecordingFieldObservation(false);
    }
  };

  const exportFieldObservations = () => {
    if (!fieldObservations.length) return;
    const columns = [
      "observed_at", "longitude", "latitude", "observed_direct_sun",
      "predicted_direct_sun", "prediction_source", "resolution_m",
      "solar_elevation_degrees", "solar_azimuth_degrees", "vegetation_potential"
    ];
    const quote = (value: string | number | boolean) =>
      '"' + String(value).replace(/"/g, '""') + '"';
    const rows = fieldObservations.map((item) => [
      item.observedAt, item.longitude, item.latitude,
      item.observedDirectSun, item.predictedDirectSun, item.predictionSource,
      item.resolutionMeters, item.solarElevationDegrees, item.solarAzimuthDegrees,
      item.vegetationPotential
    ].map(quote).join(","));
    const blob = new Blob(["\ufeff" + [columns.join(","), ...rows].join("\n")], {
      type: "text/csv;charset=utf-8"
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "solaris-observaciones-campo.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  const fieldObservationsForScore = fieldObservations.filter((item) => !item.vegetationPotential);
  const excludedVegetationObservations = fieldObservations.length - fieldObservationsForScore.length;
  const fieldObservationAccuracy = fieldObservationsForScore.length
    ? fieldObservationsForScore.filter((item) => item.observedDirectSun === item.predictedDirectSun).length /
      fieldObservationsForScore.length * 100
    : 0;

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

    // Prefer third-coverage NPC02 at native 50 cm. If no hosted COG manifest
    // is configured yet, or the area is outside published coverage, retain
    // the existing official 5 m service as a transparent fallback.
    let lidarFallbackLabel = "PNOA-LiDAR 3.ª cobertura NPC02 50 cm no disponible; se intenta la cobertura de respaldo de 5 m.";
    if (analysisBuildings.length > 0) {
      try {
        const lidarResponse = await fetch("/api/lidar/analyse", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ring: [...areaVertices, areaVertices[0]],
            buildings: analysisBuildings,
            dateTime: selectedDateTime.toISOString()
          }),
          signal: AbortSignal.timeout(45000)
        });
        const lidarPayload = await lidarResponse.json() as {
          result?: NonNullable<ReturnType<typeof analyseAreaSunExposure>>;
          sourceLabel?: string;
          tileCount?: number;
          error?: string;
        };
        if (analysisRevision !== areaAnalysisRevisionRef.current) {
          setAnalysingArea(false);
          return;
        }
        if (lidarResponse.ok && lidarPayload.result) {
          setAreaReport(lidarPayload.result);
          setAreaSourceLabel(
            (lidarPayload.sourceLabel || "PNOA-LiDAR tercera cobertura NPC02") +
            " · " + (lidarPayload.tileCount ?? 0) + " tile(s) · resolución 0,5 m"
          );
          setAreaStatus("");
          setMobilePanelOpen(true);
          setAnalysingArea(false);
          return;
        }
        if (lidarPayload.error) lidarFallbackLabel = lidarPayload.error;
      } catch {
        lidarFallbackLabel = "No se pudo consultar la cobertura NPC02; se utiliza la cobertura de respaldo de 5 m si está disponible.";
      }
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
          ? "IGN/CNIG · PNOA-LiDAR primera cobertura · MDT/MDS 5 m (respaldo)"
          : lidarFallbackLabel + " · sin celdas LiDAR de respaldo",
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

  const goToResult = (result: {
    lat: string;
    lon: string;
    display_name: string;
    mainText?: string;
    secondaryText?: string;
  }) => {
    setSuggestions([]);
    setSearchStatus("");
    const lng = Number(result.lon);
    const lat = Number(result.lat);
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || !mapRef.current) {
      setMapMessage("El mapa todavía se está inicializando. Vuelve a intentarlo en unos segundos.");
      return;
    }

    areaAnalysisRevisionRef.current += 1;
    setDrawingArea(false);
    setAreaVertices([]);
    setAreaReport(null);
    setAreaStatus("");
    setAreaSourceLabel("");
    mapRef.current.flyTo({ center: [lng, lat], zoom: 17.5, pitch: 48, bearing: 0, duration: 1200 });
    setPlaceName(result.mainText || result.display_name.split(",").slice(0, 2).join(","));
    setSelectedLocation({ lat, lng });
    setSelectedPoint({ lng, lat });
    setSearch("");
    setMapMessage("");
    setMobilePanelOpen(false);
  };

  // Google Places UI Kit is optional. Without a Demo Key, SOLARIS keeps
  // its existing free OpenStreetMap/Nominatim search.
  useEffect(() => {
    if (!mounted || !GOOGLE_MAPS_DEMO_KEY || !googlePlacesContainerRef.current) return;

    let disposed = false;
    const container = googlePlacesContainerRef.current;

    const initialiseGooglePlaces = async () => {
      try {
        await loadGoogleMapsDemoScript(GOOGLE_MAPS_DEMO_KEY);
        const importLibrary =
          (window as unknown as GoogleMapsWindow).google?.maps?.importLibrary;
        if (!importLibrary) throw new Error("No está disponible la biblioteca de Google Maps.");

        await importLibrary("places");
        if (disposed || !container) return;

        const placeSearch = document.createElement(
          "gmp-place-search"
        ) as GooglePlacesSearchElement;
        placeSearch.setAttribute("selectable", "");
        placeSearch.style.display = "block";
        placeSearch.style.width = "100%";
        placeSearch.style.colorScheme = "light";

        const allContent = document.createElement("gmp-place-all-content");
        const textSearchRequest = document.createElement(
          "gmp-place-text-search-request"
        ) as GooglePlacesTextSearchRequestElement;
        textSearchRequest.setAttribute("max-result-count", "5");
        placeSearch.append(allContent, textSearchRequest);

        const handlePlaceLoad = () => {
          if (googlePlacesTimeoutRef.current !== null) {
            window.clearTimeout(googlePlacesTimeoutRef.current);
            googlePlacesTimeoutRef.current = null;
          }
          setSearching(false);
          const places = placeSearch.places || [];
          if (googlePlacesQueryRef.current && places.length === 0) {
            setSearchStatus('Sin resultados para "' + googlePlacesQueryRef.current + '". Prueba con otro término o municipio.');
          } else if (places.length > 0) {
            setSearchStatus((places.length === 1 ? "1 resultado" : places.length + " resultados") + " de Google. Toca uno para verlo en el mapa.");
          }
        };

        const handlePlaceError = () => {
          if (googlePlacesTimeoutRef.current !== null) {
            window.clearTimeout(googlePlacesTimeoutRef.current);
            googlePlacesTimeoutRef.current = null;
          }
          setSearching(false);
          setGooglePlacesError("Google Places no ha aceptado la solicitud. Comprueba que la Maps Demo Key esté activa y que el dominio de producción esté autorizado.");
          setSearchStatus("Google no ha podido completar la búsqueda. Puedes seguir utilizando la búsqueda gratuita de OpenStreetMap.");
        };

        const handlePlaceSelect = (event: Event) => {
          const selectedEvent = event as Event & { place?: GooglePlacesEntry };
          const selectedPlace = selectedEvent.place;
          const location = selectedPlace?.location;

          if (!location) {
            setMapMessage("No se ha podido obtener la ubicación de ese resultado. Prueba otro.");
            return;
          }

          const lat = typeof location.lat === "function" ? location.lat() : location.lat;
          const lng = typeof location.lng === "function" ? location.lng() : location.lng;
          if (!Number.isFinite(lat) || !Number.isFinite(lng) || !mapRef.current) {
            setMapMessage("No se ha podido centrar el mapa en ese resultado.");
            return;
          }

          areaAnalysisRevisionRef.current += 1;
          setDrawingArea(false);
          setAreaVertices([]);
          setAreaReport(null);
          setAreaStatus("");
          setAreaSourceLabel("");
          setSelectedTerraceId(null);
          mapRef.current.flyTo({
            center: [lng, lat],
            zoom: 17.5,
            pitch: 48,
            bearing: 0,
            duration: 1200
          });
          setPlaceName(selectedPlace?.displayName || "Ubicación seleccionada");
          setSelectedLocation({ lat, lng });
          setSelectedPoint({ lng, lat });
          setSearch("");
          setSuggestions([]);
          setGooglePlacesQuery("");
          googlePlacesQueryRef.current = "";
          setMapMessage("");
          setSearchStatus("");
          setMobilePanelOpen(false);
        };

        placeSearch.addEventListener("gmp-load", handlePlaceLoad);
        placeSearch.addEventListener("gmp-select", handlePlaceSelect);
        placeSearch.addEventListener("gmp-error", handlePlaceError);
        container.replaceChildren(placeSearch);
        googlePlacesRequestRef.current = textSearchRequest;
        setGooglePlacesError("");
        setGooglePlacesReady(true);
      } catch (error) {
        if (!disposed) {
          const detail = error instanceof Error ? error.message : "";
          setGooglePlacesError(
            detail || "No se ha podido inicializar Google Places. Comprueba la clave y los permisos del proyecto de Google Cloud."
          );
          setSearchStatus("Google Places no está disponible. Se mantiene la búsqueda gratuita de OpenStreetMap.");
        }
      }
    };

    void initialiseGooglePlaces();

    return () => {
      disposed = true;
      if (googlePlacesTimeoutRef.current !== null) {
        window.clearTimeout(googlePlacesTimeoutRef.current);
        googlePlacesTimeoutRef.current = null;
      }
      googlePlacesRequestRef.current = null;
      if (container) container.replaceChildren();
    };
  }, [mounted]);

  useEffect(() => {
    let cancelled = false;
    const query = search.trim();
    setSuggestions([]);
    if (query.length < 3) return;

    const timer = window.setTimeout(async () => {
      try {
        const center = mapRef.current?.getCenter();
        const params = new URLSearchParams({ q: query });
        if (center) {
          params.set("lat", String(center.lat));
          params.set("lng", String(center.lng));
        }
        const response = await fetch("/api/geocode?" + params.toString());
        if (!response.ok) throw new Error("La búsqueda no está disponible.");
        const results = await response.json();
        if (!cancelled) {
          setSuggestions(Array.isArray(results) ? results.slice(0, 5) : []);
        }
      } catch {
        if (!cancelled) setSuggestions([]);
      }
    }, 600);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [search, googlePlacesReady]);

  const searchPlace = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const query = search.trim();
    if (!query) return;

    setSuggestions([]);
    setSearchStatus("Buscando…");
    if (googlePlacesTimeoutRef.current !== null) {
      window.clearTimeout(googlePlacesTimeoutRef.current);
      googlePlacesTimeoutRef.current = null;
    }

    if (googlePlacesReady && googlePlacesRequestRef.current) {
      googlePlacesQueryRef.current = query;
      setGooglePlacesQuery(query);
      setMapMessage("");
      setSearching(true);
      googlePlacesTimeoutRef.current = window.setTimeout(() => {
        setSearching(false);
        setSearchStatus("Google no ha respondido en 14 segundos. Comprueba la conexión o utiliza la búsqueda OpenStreetMap.");
      }, 14000);
      googlePlacesRequestRef.current.textQuery = query;
      return;
    }

    setSearching(true);
    try {
      const center = mapRef.current?.getCenter();
      const params = new URLSearchParams({ q: query });
      if (center) {
        params.set("lat", String(center.lat));
        params.set("lng", String(center.lng));
      }
      const response = await fetch("/api/geocode?" + params.toString(), {
        signal: AbortSignal.timeout(12500)
      });
      if (!response.ok) throw new Error("La búsqueda no está disponible.");
      const results = await response.json() as Array<{
        lat: string;
        lon: string;
        display_name: string;
        mainText?: string;
        secondaryText?: string;
      }>;
      if (!results.length) {
        setSearchStatus('Sin resultados para "' + query + '". Prueba con "restaurantes en Sevilla", "cafeterías en Triana" o el nombre del local y su municipio.');
        return;
      }

      if (results.length === 1) {
        setSearchStatus("");
        goToResult(results[0]);
      } else {
        setSuggestions(results.slice(0, 8));
        setSearchStatus((results.length === 1 ? "1 resultado encontrado" : results.length + " resultados encontrados") + ". Toca uno para verlo en el mapa.");
      }
    } catch (error) {
      const timedOut = error instanceof DOMException && error.name === "TimeoutError";
      setSearchStatus(timedOut
        ? "La búsqueda ha tardado demasiado. Inténtalo otra vez o reduce la zona."
        : "No se ha podido completar la búsqueda ahora mismo. Prueba de nuevo.");
    } finally {
      setSearching(false);
    }
  };

  const goToMyLocation = () => {
    if (!("geolocation" in navigator)) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { longitude: lng, latitude: lat } = pos.coords;
        mapRef.current?.flyTo({ center: [lng, lat], zoom: 17, pitch: 48, duration: 1200 });
        setPlaceName("Tu ubicación");
        setSelectedLocation({ lat, lng });
        setSelectedPoint({ lng, lat });
      },
      () => { /* sin permiso: se queda Sevilla */ },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 }
    );
  };
  useEffect(() => { goToMyLocation(); }, []);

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
    setTime(clockFromMinutes(Math.round(minutesFromClock(now.time) / 30) * 30));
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
  const sliderProgress = Math.max(0, Math.min(100, (sliderMinutes / 1410) * 100));
  const elevationText = mounted ? (solar.elevation > 0 ? solar.elevation.toFixed(1) + "°" : "Bajo horizonte") : "—";
  const azimuthText = mounted ? Math.round(solar.azimuth) + "°" : "—";
  const compassPoint = (bearing: number) => ["N", "NE", "E", "SE", "S", "SO", "O", "NO"][Math.round(bearing / 45) % 8];
  const solarDirectionLabel = mounted ? compassPoint(solar.azimuth) : "—";
  const shadowDirection = mounted ? Math.round(solar.shadowBearing) + "° · " + compassPoint(solar.shadowBearing) : "—";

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


      {mounted && solar.elevation <= 0 && (
        <div className="night-banner" role="status">
          <span>🌙 Ahora es de noche aquí. Mira cómo dará el sol de día:</span>
          <button type="button" onClick={() => { setTime("13:00"); setPlaying(false); }}>Ver hoy a las 13:00 ☼</button>
        </div>
      )}
      {selectedPoint && selectedPointShade && solar.elevation > 0 && (
        <div className={"verdict-banner " + (selectedPointShade.title.includes("Sol directo") ? "is-sun" : "is-shade")} role="status">
          <strong>{selectedPointShade.title.includes("Sol directo") ? "☼ SOL" : selectedPointShade.title.includes("Sombra") ? "☁ SOMBRA" : selectedPointShade.title}</strong>
          <span>a las {time} en el punto marcado</span>
        </div>
      )}
      {terracePopup && (
        <div className="terrace-popup" role="dialog" aria-label={terracePopup.name}>
          <button type="button" className="terrace-popup-close" aria-label="Cerrar" onClick={() => setTerracePopup(null)}>×</button>
          <strong>☀️ {terracePopup.name}</strong>
          <span>{terracePopup.sunUntil ? "Sol hasta las " + new Date(terracePopup.sunUntil).toLocaleTimeString("es-ES",{hour:"2-digit",minute:"2-digit",timeZone:"Europe/Madrid"}) : "Consulta la exposición en la lista de terrazas"}</span>
          <a href={"https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(terracePopup.name) + "&query_place_id="} target="_blank" rel="noreferrer" onClick={(e)=>{e.currentTarget.href="https://www.google.com/maps/search/?api=1&query="+encodeURIComponent(terracePopup.name+" "+terracePopup.lat+","+terracePopup.lng);}}>Abrir en Google Maps ↗</a>
        </div>
      )}
      <section className="workspace" aria-label="Explorador solar urbano">
        <aside className={mobilePanelOpen ? "control-panel mobile-panel-open" : "control-panel"}>
          <div className="mobile-sheet-toggle">
            <button type="button" onClick={() => setMobilePanelOpen((open) => !open)} aria-expanded={mobilePanelOpen} aria-controls="solar-control-content">
              <span className="mobile-sheet-grabber" />
              <span className="mobile-sheet-summary">
                <strong>{time} · {placeName}</strong>
                <small>{mobilePanelOpen ? "Desliza o toca para cerrar" : "Toca para buscar terrazas al sol ☼"}</small>
              </span>
              <span className="mobile-sheet-chevron" aria-hidden="true">{mobilePanelOpen ? "⌄" : "⌃"}</span>
            </button>
          </div>
          <div className="control-panel-content" id="solar-control-content">
          <div className="panel-section location-section">
            <div className="section-heading">
              <span className="section-index">01</span>
              <span>¿DÓNDE?</span>
            </div>
            <form className="search-form" onSubmit={searchPlace}>
              <span className="search-icon" aria-hidden="true">⌕</span>
              <input
                aria-label="Buscar un bar, restaurante o dirección"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={suggestions.length > 0 || (googlePlacesReady && Boolean(googlePlacesQuery))}
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setSearchStatus("");
                }}
                placeholder="Bar, calle o plaza"
              />
              <button type="submit" disabled={searching} aria-label="Buscar lugar">
                {searching ? "…" : "↗"}
              </button>
            </form>
            {suggestions.length > 0 && (
              <ul className="search-suggestions" role="listbox" aria-label="Sugerencias de búsqueda">
                {suggestions.map((item, i) => (
                  <li key={item.mainText + "-" + item.lat + "," + item.lon + "-" + i}>
                    <button type="button" role="option" aria-selected={false} onClick={() => goToResult(item)}>
                      <span className="search-suggestion-icon" aria-hidden="true">⌖</span>
                      <span className="search-suggestion-copy">
                        <strong>{item.mainText || item.display_name.split(",")[0]}</strong>
                        <small>{(item.secondaryText || item.display_name.split(",").slice(1, 3).join(", ") || "Ver ubicación en el mapa") + " · a " + (() => { const km = Math.hypot((Number(item.lat) - selectedLocation.lat) * 111, (Number(item.lon) - selectedLocation.lng) * 88); return km < 1 ? Math.round(km * 1000) + " m" : km.toFixed(km < 10 ? 1 : 0) + " km"; })()}</small>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {searchStatus && (
              <p className="search-status" role="status" aria-live="polite">{searchStatus}</p>
            )}
            <p className="open-search-note">
              {googlePlacesReady
                ? "Resultados de Google Maps"
                : googlePlacesError || "Búsqueda gratuita con datos abiertos · OpenStreetMap"}
              {!googlePlacesReady && !GOOGLE_MAPS_DEMO_KEY && (
                <>
                  {" · "}
                  <a
                    href="https://mapsplatform.google.com/maps-demo-key/"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Activar Google Maps demo
                  </a>
                </>
              )}
            </p>
            {googlePlacesReady && googlePlacesQuery && (
              <p className="google-places-heading">Resultados de Google Maps</p>
            )}
            <div
              ref={googlePlacesContainerRef}
              className="google-places-results"
              hidden={!googlePlacesReady || !googlePlacesQuery}
              aria-label="Resultados de búsqueda de Google Maps"
            />
            <div className="location-current">
              <span className="pin-icon">⌖</span>
              <span>{placeName}</span>
              <button type="button" onClick={goToMyLocation} title="Ir a tu ubicación">📍 Mi ubicación</button>
            </div>
          </div>

          <div className="panel-section">
            <div className="section-heading">
              <span className="section-index">02</span>
              <span>¿CUÁNDO?</span>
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
              max="1410"
              step="30"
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

          <TerraceFinder
            center={mapCenter}
            selectedDateTime={selectedDateTime}
            onResultsChange={(results) => {
              setTerraceMapResults(results);
              setSelectedTerraceId(null);
            }}
            selectedResultId={selectedTerraceId}
            onFocusResult={(result) => {
              setSelectedTerraceId(result.id);
              setSelectedPoint({ lng: result.longitude, lat: result.latitude });
              setSelectedLocation({ lng: result.longitude, lat: result.latitude });
              mapRef.current?.flyTo({
                center: [result.longitude, result.latitude],
                zoom: 18,
                pitch: 48,
                duration: 900
              });
              setMobilePanelOpen(true);
            }}
          />

          <div className={selectedPoint ? "point-check-card has-result" : "point-check-card"}>
            <div className="point-check-heading">
              <span className="sun-card-kicker">TOCA EL MAPA: ¿DA EL SOL AHÍ?</span>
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
                {selectedPointShade.title !== "Dentro de un edificio" && (
                  <div className="field-observation">
                    <strong>CONTRASTAR CON EL SOL REAL · AHORA</strong>
                    <div className="field-observation-actions">
                      <button type="button" onClick={() => recordFieldObservation(true)} disabled={recordingFieldObservation}>Veo sol</button>
                      <button type="button" onClick={() => recordFieldObservation(false)} disabled={recordingFieldObservation}>Veo sombra</button>
                    </div>
                    {fieldObservationMessage && <p role="status">{fieldObservationMessage}</p>}
                    {fieldObservations.length > 0 && (
                      <div className="field-observation-summary">
                        <span>{fieldObservationsForScore.length} muestras válidas · {excludedVegetationObservations} excluidas por vegetación · {fieldObservationsForScore.length ? fieldObservationAccuracy.toFixed(0) + "% de coincidencia" : "sin puntuación aún"}</span>
                        <button type="button" onClick={exportFieldObservations}>Exportar CSV</button>
                      </div>
                    )}
                    <small>Las observaciones se guardan en este navegador. La coincidencia es orientativa hasta reunir suficientes medidas en condiciones comparables.</small>
                  </div>
                )}
              </>
            ) : (
              <p>Haz clic en cualquier lugar del mapa para estimar si recibe sol directo o sombra de edificios.</p>
            )}
          </div>

          <details className="more-tools">
            <summary>Más herramientas y datos técnicos</summary>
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


          <div className="area-analysis-card">
            <div className="area-analysis-heading">
              <span className="section-index">05</span>
              <div><strong>ANALIZAR UNA ZONA</strong><small>¿Cuánto sol recibe este espacio?</small></div>
            </div>
            <p>Dibuja el perímetro de una terraza, patio o plaza. Mediremos qué proporción de los puntos de suelo recibe sol ahora y cuántas horas acumula durante el día.</p>
            <button type="button" className="area-draw-button" onClick={areaVertices.length >= 3 && !areaReport ? runAreaAnalysis : startAreaDrawing} disabled={loadingBuildings || analysingArea}>
              <span aria-hidden="true">⌖</span> {areaReport ? "Dibujar otra zona" : areaVertices.length >= 3 ? "Recalcular esta zona" : "Dibujar zona en el mapa"}
            </button>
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
                <div className="area-coverage-note">Resolución de superficie: {areaReport.terrainResolutionMeters > 0 ? areaReport.terrainResolutionMeters.toLocaleString("es-ES", { maximumFractionDigits: 1 }) + " m" : "sin LiDAR"}. Muestreo cada {areaReport.sampleSpacingMeters.toFixed(1).replace(".", ",")} m. Celdas LiDAR válidas en {Math.round(areaReport.terrainCoveragePercent)}% de los puntos; rayos completos en {Math.round(areaReport.terrainRayCoveragePercent)}% de las comprobaciones.</div>
                {areaReport.vegetationRayCoveragePercent > 0 && <div className="area-coverage-note">Posible oclusión vegetal en {Math.round(areaReport.vegetationShadeNowPercent)}% de los rayos vegetales completos; cobertura de esos rayos: {Math.round(areaReport.vegetationRayCoveragePercent)}%. Es una copa potencialmente filtrante, no una sombra opaca confirmada.</div>}
                <div className="area-coverage-note">El porcentaje de sol representa puntos muestreados, no una medición topográfica certificada.</div>
                <button type="button" className="area-clear-button" onClick={cancelAreaDrawing}>Quitar zona y resultado</button>
              </div>
            )}
            <div className="area-model-disclaimer">Cuando se instala el catálogo de tiles NPC02, el análisis usa superficies PNOA-LiDAR de tercera cobertura a 50 cm; si no hay cobertura, utiliza el servicio de primera cobertura a 5 m. Los edificios y la vegetación se modelan por separado. El análisis alcanza 400 m y puede omitir cambios posteriores al vuelo, copas permeables, toldos, pérgolas y mobiliario.</div>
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
            <p>El mapa general estima sombras con huellas OSM y alturas de calidad mixta. El análisis de zonas puede incorporar MDT/MDS PNOA-LiDAR de 5 m cuando hay cobertura y rayos completos; no modela con detalle copas permeables, toldos, pérgolas ni fachadas. No garantiza el sol de una mesa concreta.</p>
          </div>
          </details>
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
          {showHint && (
            <div className="first-visit-hint" role="note">
              <span>☼ Toca cualquier punto del mapa para ver si da el sol. Para tomar algo al sol, usa «Encuentra una terraza».</span>
              <button type="button" aria-label="Cerrar ayuda" onClick={() => {
                setShowHint(false);
                try { window.localStorage.setItem("solaris-hint-v1", "1"); } catch {}
              }}>Entendido</button>
            </div>
          )}
          <div className="map-legend-chip" aria-hidden="true">
            <span><i className="legend-dot is-sun" /> Sol</span>
            <span><i className="legend-dot is-shade" /> Sombra</span>
          </div>
          <div className="map-date-chip">
            <span className={solarPhase === "night" ? "map-chip-sun is-night" : "map-chip-sun"}>{solarPhase === "night" ? "☾" : "☼"}</span>
            {Number.isFinite(selectedDateTime.getTime()) ? new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "short", year: "numeric" }).format(selectedDateTime) : "—"}
            <span className="chip-divider" />
            {time}
          </div>
          <div className="map-layer-toolbar" aria-label="Capas de referencia">
            <button type="button" className={terrainOverlay ? "map-layer-button is-active" : "map-layer-button"} aria-pressed={terrainOverlay} onClick={() => setTerrainOverlay((value) => !value)} title="Mostrar el modelo del terreno del IGN, primera cobertura LiDAR">
              <span aria-hidden="true">⌁</span> RELIEVE
            </button>
            <button type="button" className={lidarOverlay ? "map-layer-button is-active" : "map-layer-button"} aria-pressed={lidarOverlay} onClick={() => setLidarOverlay((value) => !value)} title="Mostrar el mapa de superficies LiDAR PNOA, primera cobertura">
              <span aria-hidden="true">▦</span> LiDAR
            </button>
          </div>
          {drawingArea && (
            <div className="map-draw-toolbar" role="status" aria-live="polite">
              <div><strong>DELIMITA LA ZONA</strong><span>{areaVertices.length} puntos · mínimo 3</span></div>
              <button type="button" onClick={() => setAreaVertices((points) => points.slice(0, -1))} disabled={areaVertices.length === 0}>Deshacer</button>
              <button type="button" className="is-finish" onClick={runAreaAnalysis} disabled={areaVertices.length < 3 || analysingArea}>Analizar</button>
              <button type="button" onClick={cancelAreaDrawing} aria-label="Cancelar dibujo">×</button>
            </div>
          )}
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
          <div className="map-time-bar" aria-label="Cambiar la hora del día">
            <button type="button" className="map-time-now" onClick={setCurrentMoment}>Ahora</button>
            <span className="map-time-value" aria-hidden="true">{time}</span>
            <input
              type="range" min="0" max="1435" step="5" value={sliderMinutes}
              aria-label="Hora del día" aria-valuetext={`${time}, hora local`}
              style={{ "--slider-progress": `${sliderProgress}%` } as CSSProperties}
              onChange={(event) => { setTime(clockFromMinutes(Number(event.target.value))); setPlaying(false); }}
            />
            <button type="button" className="map-time-play" onClick={() => setPlaying((v) => !v)}
              aria-pressed={playing} aria-label={playing ? "Pausar recorrido del sol" : "Ver movimiento del sol"}>
              {playing ? "Ⅱ" : "▶"}
            </button>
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
