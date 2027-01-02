"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import dynamic from "next/dynamic";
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
import TerraceFinder, { terraceDisplayName, type TerraceResult } from "@/components/terrace-finder";
import { GOOGLE_MAPS_KEY, fetchGoogleSuggestions, resolveGoogleSuggestion } from "@/lib/google-places";
import { distanceMeters, formatDistance, type PlaceSuggestion } from "@/lib/place-search";
import { CESIUM_ION_TOKEN, CESIUM_SIGNUP_URL, hasCesiumToken } from "@/lib/cesium-config";
import type { CesiumFocus } from "@/components/cesium-view";

// Carga diferida: Cesium solo se descarga si la vista fotorrealista se activa.
const CesiumView = dynamic(() => import("@/components/cesium-view"), { ssr: false });

const SEVILLE = { lng: -5.9915, lat: 37.3886 };
const EMPTY_GEOJSON: FeatureCollection = EMPTY_FEATURES;

/** Iconos SVG propios, trazo fino estilo Lucide: sin emojis ni dependencia extra. */
function Icon({ path, size = 18 }: { path: React.ReactNode; size?: number }) {
  return (<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{path}</svg>);
}
const IconSearch = () => <Icon path={<><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></>} />;
const IconArrowUpRight = () => <Icon size={17} path={<><path d="M7 17 17 7" /><path d="M8 7h9v9" /></>} />;
const IconMapPin = () => <Icon size={16} path={<><path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="3" /></>} />;
const IconCalendar = () => <Icon size={17} path={<><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>} />;
const IconPlay = () => <Icon size={16} path={<polygon points="6 3 20 12 6 21 6 3" fill="currentColor" stroke="none" />} />;
const IconPause = () => <Icon size={16} path={<><rect x="5" y="4" width="4.5" height="16" rx="1" fill="currentColor" stroke="none" /><rect x="14.5" y="4" width="4.5" height="16" rx="1" fill="currentColor" stroke="none" /></>} />;
const IconLayers = () => <Icon size={17} path={<><path d="m12 2 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5" /><path d="m3 17 9 5 9-5" /></>} />;
const IconLocate = () => <Icon size={20} path={<><circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></>} />;
const IconMaximize = () => <Icon size={17} path={<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />} />;
const IconMinimize = () => <Icon size={17} path={<path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3" />} />;
const IconSun = () => <Icon size={15} path={<><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>} />;
const IconMoon = () => <Icon size={15} path={<path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8Z" />} />;
const IconX = () => <Icon size={16} path={<path d="M18 6 6 18M6 6l12 12" />} />;
const IconChevron = ({ up }: { up: boolean }) => <Icon size={18} path={<path d={up ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"} />} />;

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
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(-1);
  const [searchStatus, setSearchStatus] = useState("");
  const searchRequestRef = useRef(0);
  const [buildings, setBuildings] = useState<BuildingFeature[]>([]);
  const [loadingBuildings, setLoadingBuildings] = useState(false);
  const [canRetryBuildings, setCanRetryBuildings] = useState(false);
  const [mapMessage, setMapMessage] = useState("Preparando el mapa de Sevilla…");
  const [placeName, setPlaceName] = useState("Sevilla, España");
  const [selectedLocation, setSelectedLocation] = useState(SEVILLE);
  const [dataUpdated, setDataUpdated] = useState(false);
  const [selectedPoint, setSelectedPoint] = useState<{ lng: number; lat: number } | null>(null);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [showShadows, setShowShadows] = useState(true);
  const [showBuildings, setShowBuildings] = useState(true);
  const showBuildingsRef = useRef(true);
  showBuildingsRef.current = showBuildings;
  const [layersOpen, setLayersOpen] = useState(false);
  const mapPanelRef = useRef<HTMLDivElement | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const pointCardRef = useRef<HTMLDivElement | null>(null);
  const sheetTouchYRef = useRef<number | null>(null);
  const [mapReady, setMapReady] = useState(0);
  const [userLocation, setUserLocation] = useState<{ lng: number; lat: number; accuracy: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [locateRequest, setLocateRequest] = useState(0);
  // Buscador de terrazas al sol (restaurado de a3c1b41): resultados como
  // marcadores en el mapa, popup con «sol hasta» y toast al cerrar el panel.
  const [terraceMapResults, setTerraceMapResults] = useState<TerraceResult[]>([]);
  const [selectedTerraceId, setSelectedTerraceId] = useState<string | null>(null);
  const [terraceToast, setTerraceToast] = useState(false);
  const [terracePopup, setTerracePopup] = useState<{ id?: string; name: string; sunUntil: string; lng: number; lat: number } | null>(null);
  // Pin rojo de búsqueda (estilo Google Maps): queda anclado en las
  // coordenadas exactas hasta nueva búsqueda o hasta quitarlo; cerrar
  // su tarjeta no lo borra, tocarlo la reabre.
  const [searchPin, setSearchPin] = useState<{ name: string; address: string; lng: number; lat: number } | null>(null);
  const [searchPinCardOpen, setSearchPinCardOpen] = useState(false);
  const searchPinMarkerRef = useRef<{ remove: () => void } | null>(null);
  const terraceToastTimerRef = useRef<number | null>(null);
  const [terraceSearchSignal, setTerraceSearchSignal] = useState(0);
  // Centro visible del mapa: la búsqueda de terrazas es «en esta zona».
  const [mapCenter, setMapCenter] = useState(SEVILLE);
  const mapCenterRef = useRef(SEVILLE);
  mapCenterRef.current = mapCenter;
  // Vista fotorrealista Cesium/Google: mapa principal con token; MapLibre
  // queda como sustituto (interruptor o automático si falta/falla).
  const [photoreal, setPhotoreal] = useState(() => hasCesiumToken());
  const [photorealNotice, setPhotorealNotice] = useState("");
  const [cesiumFocus, setCesiumFocus] = useState<CesiumFocus>({ ...SEVILLE, key: 0 });
  const focusCesium = (lng: number, lat: number, height?: number | "keep") =>
    setCesiumFocus((current) => ({ lng, lat, height, key: current.key + 1 }));
  const togglePhotoreal = () => {
    if (!photoreal && !hasCesiumToken()) {
      setPhotorealNotice("Falta tu token gratuito de Cesium ion para la vista fotorrealista. Mientras tanto manda el mapa sustituto.");
      return;
    }
    setPhotorealNotice("");
    setPhotoreal((value) => !value);
  };
  const autoLocateDoneRef = useRef(false);

  const selectedDateTime = useMemo(() => dateTimeInMadrid(date, time), [date, time]);
  const solar = useMemo(
    () => getSolarMetrics(selectedDateTime, selectedLocation.lat, selectedLocation.lng),
    [selectedDateTime, selectedLocation]
  );
  const daylight = solar.elevation > 0;
  const solarPhase = solar.elevation <= -6 ? "night" : solar.elevation <= 0 ? "twilight" : "day";
  solarRef.current = solar;
  const solarVisual = useMemo(() => getSolarVisualState(solar), [solar]);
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
      ? { title: "Está en sombra", detail: "El rayo solar hacia este punto intersecta la huella de un edificio por debajo de su altura." }
      : { title: "Da el sol", detail: "No se detecta un edificio que bloquee el rayo solar hacia este punto." };
  }, [selectedPoint, solar, loadingBuildings, dataUpdated, buildings]);
  const solarFetchBucket = `${Math.round(solar.azimuth / 10)}:${Math.round(solar.elevation * 2)}`;
  const sliderMinutes = minutesFromClock(time);

  useEffect(() => {
    setMounted(true);
  }, []);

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
    // Sustituto perezoso: con la vista fotorrealista mandando, MapLibre
    // ni se inicializa (dos mapas WebGL a la vez robaban fluidez y
    // batería). Al apagar Cesium se crea aquí, centrado donde estabas.
    if (photoreal) return;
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
          center: [mapCenterRef.current.lng, mapCenterRef.current.lat],
          zoom: 16.2,
          pitch: 45,
          bearing: 0,
          maxPitch: 60,
          // Alejar hasta ver el mundo entero, como en Cesium.
          minZoom: 1.5,
          maxZoom: 20,
          fadeDuration: 0,
          // En móvil, limitar el pixelRatio evita renderizar a 3x sin ganancia visible.
          pixelRatio: Math.min(window.devicePixelRatio || 1, window.innerWidth <= 760 ? 1.75 : 2.5),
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
          const firstSymbolLayer = map.getStyle().layers?.find((layer) => layer.type === "symbol")?.id;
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



          map.addSource("solaris-night-points", { type: "geojson", data: EMPTY_GEOJSON as never });
          map.addLayer({ id: "solaris-night-lights", type: "circle", source: "solaris-night-points",
            layout: { visibility: "none" },
            paint: { "circle-color": "#ffc46b", "circle-radius": 2.2, "circle-blur": 0.9, "circle-opacity": 0.55 } });
          // Marcador de la ubicación del teléfono/navegador (solo cliente).
          map.addSource("solaris-user-location", { type: "geojson", data: EMPTY_GEOJSON as never });
          map.addLayer({ id: "solaris-user-location-halo", type: "circle", source: "solaris-user-location",
            paint: { "circle-color": "#1a73e8", "circle-opacity": 0.16, "circle-radius": 16, "circle-stroke-color": "#1a73e8", "circle-stroke-width": 1.5, "circle-stroke-opacity": 0.45 } });
          map.addLayer({ id: "solaris-user-location-dot", type: "circle", source: "solaris-user-location",
            paint: { "circle-color": "#1a73e8", "circle-radius": 8, "circle-stroke-color": "#ffffff", "circle-stroke-width": 3.5 } });

          // Marcadores de terrazas (source/layer de a3c1b41).
          map.addSource("solaris-terraces", {
            type: "geojson",
            data: { type: "FeatureCollection", features: [] } as never
          });
          map.addLayer({
            id: "solaris-terraces-points",
            type: "circle",
            source: "solaris-terraces",
            paint: {
              "circle-radius": ["case", ["boolean", ["get", "selected"], false], 11, 8],
              "circle-color": [
                "match", ["get", "exposure"],
                "sun", "#f2b544",
                "shade", "#5b8aa0",
                "mixed", "#c2a15c",
                "#8b9990"
              ],
              "circle-stroke-color": "#fffefa",
              "circle-stroke-width": 3,
              "circle-opacity": 0.98
            }
          } as never);
          map.on("click", "solaris-terraces-points", (event) => {
            const feature = event.features?.[0];
            const coordinates = (feature?.geometry as { coordinates?: unknown } | undefined)?.coordinates;
            const properties = (feature?.properties ?? {}) as Record<string, unknown>;
            const lng = Array.isArray(coordinates) ? Number(coordinates[0]) : Number.NaN;
            const lat = Array.isArray(coordinates) ? Number(coordinates[1]) : Number.NaN;
            const id = String(properties.id ?? "");
            if (!id || !Number.isFinite(lng) || !Number.isFinite(lat)) return;
            setSelectedTerraceId(id);
            setTerracePopup({ id, name: String(properties.name ?? "Bar"), sunUntil: String(properties.sunUntil ?? ""), lng, lat });
            setMobilePanelOpen(false);
          });
          map.on("mouseenter", "solaris-terraces-points", () => {
            map.getCanvas().style.cursor = "pointer";
          });
          map.on("mouseleave", "solaris-terraces-points", () => {
            map.getCanvas().style.cursor = "crosshair";
          });

          map.getCanvas().style.cursor = "crosshair";
          setMapReady((v) => v + 1);
          let tapTimer = 0;
          map.on("dblclick", () => { if (tapTimer) window.clearTimeout(tapTimer); tapTimer = 0; });
          map.on("dragstart", () => { if (tapTimer) window.clearTimeout(tapTimer); tapTimer = 0; });
          map.on("click", (event) => {
            // Tocar un marcador de terraza abre su popup, no el comprobador.
            const terraceHit = map.queryRenderedFeatures(event.point, { layers: ["solaris-terraces-points"] });
            if (terraceHit.length) return;
            // Diferido: el doble toque/clic acerca sin seleccionar punto.
            if (tapTimer) window.clearTimeout(tapTimer);
            const { lng, lat } = event.lngLat;
            tapTimer = window.setTimeout(() => {
              tapTimer = 0;
              setSelectedPoint({ lng, lat });
              setMobilePanelOpen(true);
            }, 240);
          });
          // Pulsación larga: soltar pin/comprobar punto, como Google Maps.
          map.on("contextmenu", (event) => {
            event.preventDefault();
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
            const center = map.getCenter();
            setMapCenter({ lng: center.lng, lat: center.lat });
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
  }, [photoreal]);

  useEffect(() => {
    if (!loadBuildingsRef.current) return;
    loadBuildingsRef.current(false);
  }, [solarFetchBucket]);

  const prevBuildingsRef = useRef<BuildingFeature[] | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    const buildingsChanged = prevBuildingsRef.current !== buildings;
    prevBuildingsRef.current = buildings;
    if (photoreal) return;
    if (map && map.getStyle()) { applySolarLighting(map, solar); applyDayNight(map, solar, buildingsChanged); }
    redrawShadowRasterRef.current?.();
  }, [buildings, solar, photoreal]);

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

  // Resultados de terrazas → marcadores del mapa.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getSource("solaris-terraces")) return;
    const features = terraceMapResults.map((result) => ({
      type: "Feature",
      id: result.id,
      geometry: { type: "Point", coordinates: [result.longitude, result.latitude] },
      properties: {
        id: result.id,
        name: terraceDisplayName(result),
        sunUntil: result.sunUntil ?? "",
        exposure: result.exposure,
        selected: result.id === selectedTerraceId
      }
    }));
    (map.getSource("solaris-terraces") as GeoJSONSource).setData({
      type: "FeatureCollection", features
    } as never);
  }, [terraceMapResults, selectedTerraceId, mapReady]);

  // Pin rojo de búsqueda en el sustituto MapLibre, anclado por la punta
  // a las coordenadas exactas; tocarlo reabre su tarjeta.
  useEffect(() => {
    let cancelled = false;
    searchPinMarkerRef.current?.remove();
    searchPinMarkerRef.current = null;
    if (!searchPin || !mapRef.current || mapReady === 0) return;
    void import("maplibre-gl").then((maplibre) => {
      if (cancelled || !mapRef.current) return;
      const element = document.createElement("button");
      element.type = "button";
      element.className = "search-pin-marker";
      element.setAttribute("aria-label", searchPin.name);
      element.innerHTML = '<svg width="36" height="47" viewBox="0 0 34 44" aria-hidden="true"><ellipse cx="17" cy="42.4" rx="6.5" ry="1.6" fill="rgba(0,0,0,0.35)"/><path d="M17 43S3 29.6 3 17.2C3 8.9 9.3 2 17 2s14 6.9 14 15.2C31 29.6 17 43 17 43Z" fill="#ea4335" stroke="#b31412" stroke-width="1.5"/><circle cx="17" cy="17" r="6" fill="#7a0c0a"/></svg>';
      element.addEventListener("click", (event) => {
        event.stopPropagation();
        setSearchPinCardOpen(true);
        setTerracePopup(null);
      });
      searchPinMarkerRef.current = new maplibre.Marker({ element, anchor: "bottom" })
        .setLngLat([searchPin.lng, searchPin.lat])
        .addTo(mapRef.current);
    });
    return () => { cancelled = true; };
  }, [searchPin, mapReady]);

  // Si el nombre de Google llega tras abrir el popup, se actualiza en sitio.
  useEffect(() => {
    setTerracePopup((popup) => {
      if (!popup?.id) return popup;
      const result = terraceMapResults.find((item) => item.id === popup.id);
      if (!result) return popup;
      const name = terraceDisplayName(result);
      return name === popup.name ? popup : { ...popup, name };
    });
  }, [terraceMapResults]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getLayer("solaris-shadows-fill")) return;
    map.setLayoutProperty("solaris-shadows-fill", "visibility", showShadows ? "visible" : "none");
  }, [showShadows, mapReady]);

  // Puntos de luz cálidos de noche: un punto por edificio cargado.
  useEffect(() => {
    const map = mapRef.current;
    const source = map?.getSource("solaris-night-points") as GeoJSONSource | undefined;
    if (!source) return;
    const features = buildings.slice(0, 4000).flatMap((building) => {
      const ring = building.geometry.coordinates?.[0];
      if (!ring?.length) return [];
      let lng = 0; let lat = 0;
      for (const point of ring) { lng += point[0]; lat += point[1]; }
      return [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [lng / ring.length, lat / ring.length] } }];
    });
    source.setData({ type: "FeatureCollection", features } as never);
  }, [buildings, mapReady]);

  const clearTerraces = () => {
    setTerraceMapResults([]);
    setSelectedTerraceId(null);
    setTerracePopup(null);
    setTerraceToast(false);
  };

  const goToPlace = (lat: number, lng: number, name: string, address = "") => {
    if (!photoreal && !mapRef.current) { setMapMessage("El mapa todavía se está inicializando. Vuelve a intentarlo en unos segundos."); return; }
    // Máximo zoom útil al buscar: lo más cerca posible viendo el pin y
    // un mínimo de contexto, sin meterse dentro de los edificios.
    mapRef.current?.flyTo({ center: [lng, lat], zoom: 19.6, pitch: 55, bearing: 0, duration: 1400 });
    focusCesium(lng, lat, 150);
    setSearchPin({ name, address, lng, lat });
    setSearchPinCardOpen(true);
    setTerracePopup(null);
    setPlaceName(name);
    setSelectedLocation({ lat, lng });
    setSelectedPoint({ lng, lat });
    clearTerraces();
    setSearch("");
    setSuggestions([]);
    setSuggestionsOpen(false);
    setActiveSuggestion(-1);
    setSearchStatus("");
    setMobilePanelOpen(false);
  };

  const chooseSuggestion = async (suggestion: PlaceSuggestion) => {
    const center = mapRef.current?.getCenter() ?? selectedLocation;
    if (suggestion.source === "google") {
      setSearching(true);
      try {
        const resolved = await resolveGoogleSuggestion(suggestion, { lat: center.lat, lng: center.lng });
        goToPlace(resolved.lat, resolved.lng, resolved.name, resolved.address);
      } catch {
        setSearchStatus("Google no ha podido abrir ese lugar. Prueba otra sugerencia.");
      } finally { setSearching(false); }
      return;
    }
    if (suggestion.lat !== undefined && suggestion.lng !== undefined) {
      goToPlace(suggestion.lat, suggestion.lng, suggestion.mainText, suggestion.secondaryText);
    }
  };

  // Autocompletado en vivo mientras escribe: Google Places si hay clave;
  // si no, o si Google falla, respaldo gratuito OSM/Photon/Overpass.
  useEffect(() => {
    const query = search.trim();
    if (query.length < 3) { setSuggestions([]); setSuggestionsOpen(false); return; }
    const requestId = ++searchRequestRef.current;
    const timer = window.setTimeout(async () => {
      const center = mapRef.current?.getCenter() ?? selectedLocation;
      const origin = { lat: center.lat, lng: center.lng };
      if (GOOGLE_MAPS_KEY) {
        try {
          const google = await fetchGoogleSuggestions(query, origin);
          if (searchRequestRef.current !== requestId) return;
          if (google.length) {
            setSuggestions(google); setSuggestionsOpen(true); setActiveSuggestion(-1);
            setSearchStatus("");
            return;
          }
        } catch {
          if (searchRequestRef.current !== requestId) return;
          setSearchStatus("Google Places no está disponible; buscando en OpenStreetMap.");
        }
      }
      try {
        const params = new URLSearchParams({ q: query, lat: String(origin.lat), lng: String(origin.lng) });
        const response = await fetch("/api/geocode?" + params.toString());
        if (!response.ok) throw new Error("geocode");
        const results = await response.json() as Array<{ lat: string; lon: string; display_name: string; mainText?: string; secondaryText?: string }>;
        if (searchRequestRef.current !== requestId) return;
        setSuggestions(results.slice(0, 6).map((r, i) => {
          const lat = Number(r.lat); const lng = Number(r.lon);
          return {
            id: `osm-${i}-${r.display_name}`,
            mainText: r.mainText || r.display_name.split(",")[0],
            secondaryText: r.secondaryText || r.display_name.split(",").slice(1, 3).join(",").trim(),
            source: "openstreetmap" as const, lat, lng,
            distanceMeters: distanceMeters(origin.lat, origin.lng, lat, lng)
          };
        }));
        setSuggestionsOpen(true); setActiveSuggestion(-1);
      } catch {
        if (searchRequestRef.current === requestId) { setSuggestions([]); setSuggestionsOpen(false); }
      }
    }, 300);
    return () => window.clearTimeout(timer);
    // selectedLocation solo como origen inicial; el centro vivo manda.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const searchPlace = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const query = search.trim();
    if (!query) return;
    if (activeSuggestion >= 0 && suggestions[activeSuggestion]) {
      void chooseSuggestion(suggestions[activeSuggestion]);
      return;
    }
    if (suggestions.length) { void chooseSuggestion(suggestions[0]); return; }
    setSearching(true);
    try {
      const center = mapRef.current?.getCenter() ?? selectedLocation;
      const params = new URLSearchParams({ q: query, lat: String(center.lat), lng: String(center.lng) });
      const response = await fetch("/api/geocode?" + params.toString());
      if (!response.ok) throw new Error("No se ha podido buscar la dirección.");
      const results = await response.json() as Array<{ lat: string; lon: string; display_name: string; mainText?: string }>;
      if (!results.length) { setSearchStatus("No hemos encontrado ese lugar. Prueba con otro nombre o municipio."); return; }
      const r = results[0];
      goToPlace(Number(r.lat), Number(r.lon), r.mainText || r.display_name.split(",").slice(0, 2).join(","));
    } catch {
      setSearchStatus("La búsqueda no está disponible en este momento.");
    } finally { setSearching(false); }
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
        setUserLocation({ lng, lat, accuracy: pos.coords.accuracy });
        setLocateRequest((value) => value + 1);
        const inSpain = lng >= -18.5 && lng <= 4.5 && lat >= 27.5 && lat <= 44.5;
        setPlaceName(inSpain ? "Tu ubicación" : "Tu ubicación");
        setSelectedLocation({ lat, lng });
        focusCesium(lng, lat, "keep");
        setSelectedPoint(null);
        clearTerraces();
        setMobilePanelOpen(false);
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
      // Como Google Maps: recentra sin resetear zoom ni orientación.
      map.flyTo({ center: [userLocation.lng, userLocation.lat], zoom: Math.max(15.5, Math.min(18, map.getZoom())), pitch: map.getPitch(), bearing: map.getBearing(), duration: 1200 });
    }
  }, [userLocation, locateRequest, mapReady]);

  const returnToSeville = () => {
    mapRef.current?.flyTo({ center: [SEVILLE.lng, SEVILLE.lat], zoom: 16.2, pitch: 48, bearing: 0, duration: 1200 });
    focusCesium(SEVILLE.lng, SEVILLE.lat);
    setPlaceName("Sevilla, España");
    setSelectedLocation(SEVILLE);
    setSelectedPoint(null);
    clearTerraces();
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
  const sunset = mounted ? formatClock(solar.sunset) : "—";
  const sliderProgress = Math.max(0, Math.min(100, (sliderMinutes / 1435) * 100));

  const dayPartLabel = solar.elevation <= -8 ? "noche" : solar.elevation <= -2 ? "anochecer" : solar.elevation <= 4 ? (sliderMinutes < 720 ? "amanecer" : "atardecer") : sliderMinutes < 780 ? "mañana" : "tarde";
  const sunsetCountdown = (() => {
    if (!solar.sunset) return "";
    const diff = Math.round((solar.sunset.getTime() - selectedDateTime.getTime()) / 60000);
    if (diff <= 0) return "el sol ya se ha puesto";
    const h = Math.floor(diff / 60); const m = diff % 60;
    return `puesta de sol en ${h > 0 ? h + " h " : ""}${m} min`;
  })();

  useEffect(() => {
    const onChange = () => { setIsFullscreen(Boolean(document.fullscreenElement)); window.setTimeout(() => mapRef.current?.resize(), 60); };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  useEffect(() => { window.setTimeout(() => mapRef.current?.resize(), 60); }, [pseudoFullscreen]);
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) { await document.exitFullscreen(); return; }
      if (pseudoFullscreen) { setPseudoFullscreen(false); return; }
      const panel = mapPanelRef.current;
      if (panel?.requestFullscreen) await panel.requestFullscreen();
      else setPseudoFullscreen(true);
    } catch { setPseudoFullscreen((value) => !value); }
  };

  // CTA de la hoja móvil, justo bajo «hora · ubicación» (Javier): abre el
  // panel en la sección de terrazas y lanza la búsqueda al sol.
  const searchSunnyTerraces = () => {
    setMobilePanelOpen(true);
    setTerraceSearchSignal((value) => value + 1);
    window.setTimeout(() => {
      document.getElementById("terrace-finder")?.scrollIntoView({ block: "start", behavior: "smooth" });
    }, 380);
  };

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
            <span className="mobile-sheet-grabber" aria-hidden="true" />
            <button type="button" className="mobile-sheet-main" onClick={() => setMobilePanelOpen(true)}
              aria-label="Toca para buscar una terraza al sol">
              <span className="mobile-sheet-summary">
                <strong>{time} · {placeName}</strong>
                <small className="mobile-sheet-cta"><IconSun /> Toca para buscar una terraza al sol <IconArrowUpRight /></small>
              </span>
            </button>
            <button type="button" className="mobile-sheet-chevron" onClick={() => setMobilePanelOpen((open) => !open)}
              aria-expanded={mobilePanelOpen} aria-controls="solar-control-content"
              aria-label={mobilePanelOpen ? "Cerrar panel" : "Abrir panel"}>
              <IconChevron up={mobilePanelOpen} />
            </button>
          </div>
          <div className="control-panel-content" id="solar-control-content">
          <div className="panel-section location-section">
            <div className="section-heading">
              <span className="section-index">01</span>
              <span>LOCALIZACIÓN</span>
            </div>
            <form className="search-form" onSubmit={searchPlace} role="search">
              <span className="search-icon" aria-hidden="true"><IconSearch /></span>
              <input
                type="search"
                enterKeyHint="search"
                autoComplete="off"
                role="combobox"
                aria-expanded={suggestionsOpen && suggestions.length > 0}
                aria-controls="place-suggestions"
                aria-activedescendant={activeSuggestion >= 0 ? `place-suggestion-${activeSuggestion}` : undefined}
                aria-label="Buscar una dirección o lugar"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                onFocus={() => { if (suggestions.length) setSuggestionsOpen(true); }}
                onBlur={() => window.setTimeout(() => setSuggestionsOpen(false), 150)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown") { event.preventDefault(); setSuggestionsOpen(true); setActiveSuggestion((v) => Math.min(v + 1, suggestions.length - 1)); }
                  else if (event.key === "ArrowUp") { event.preventDefault(); setActiveSuggestion((v) => Math.max(v - 1, -1)); }
                  else if (event.key === "Escape") { setSuggestionsOpen(false); setActiveSuggestion(-1); }
                }}
                placeholder="Busca una calle, plaza o terraza"
              />
              <button type="submit" disabled={searching} aria-label="Buscar lugar">
                {searching ? "…" : <IconArrowUpRight />}
              </button>
            </form>
            {suggestionsOpen && suggestions.length > 0 && (
              <ul className="place-suggestions" id="place-suggestions" role="listbox" aria-label="Sugerencias de lugares">
                {suggestions.map((suggestion, index) => (
                  <li key={suggestion.id} id={`place-suggestion-${index}`} role="option" aria-selected={index === activeSuggestion}>
                    <button type="button" className={index === activeSuggestion ? "is-active" : ""}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => void chooseSuggestion(suggestion)}>
                      <span className="suggestion-pin"><IconMapPin /></span>
                      <span className="suggestion-text">
                        <strong>{suggestion.mainText}</strong>
                        {suggestion.secondaryText && <small>{suggestion.secondaryText}</small>}
                      </span>
                      {formatDistance(suggestion.distanceMeters) && <span className="suggestion-distance">{formatDistance(suggestion.distanceMeters)}</span>}
                    </button>
                  </li>
                ))}
                <li className="suggestions-attribution">{suggestions[0]?.source === "google" ? "Sugerencias de Google" : "Sugerencias de OpenStreetMap"}</li>
              </ul>
            )}
            {searchStatus && <p className="search-status" role="status">{searchStatus}</p>}
            <div className="location-current">
              <span className="pin-icon"><IconMapPin /></span>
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
              <span aria-hidden="true"><IconCalendar /></span>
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
                <span className="play-icon">{playing ? <IconPause /> : <IconPlay />}</span>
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
              setTerracePopup(null);
              if (results.length) {
                // Con resultados, el panel móvil se cierra y el mapa manda:
                // toast breve que explica los puntos amarillos.
                setMobilePanelOpen(false);
                setTerraceToast(true);
                if (terraceToastTimerRef.current) window.clearTimeout(terraceToastTimerRef.current);
                terraceToastTimerRef.current = window.setTimeout(() => setTerraceToast(false), 4500);
              }
            }}
            selectedResultId={selectedTerraceId}
            searchSignal={terraceSearchSignal}
            onFocusResult={(result) => {
              setSelectedTerraceId(result.id);
              setTerracePopup({ id: result.id, name: terraceDisplayName(result), sunUntil: result.sunUntil ?? "", lng: result.longitude, lat: result.latitude });
              mapRef.current?.flyTo({
                center: [result.longitude, result.latitude],
                zoom: Math.max(17, Math.min(18.5, mapRef.current.getZoom())),
                pitch: mapRef.current.getPitch(),
                bearing: mapRef.current.getBearing(),
                duration: 900
              });
              focusCesium(result.longitude, result.latitude, "keep");
              setMobilePanelOpen(false);
            }}
          />

          <div ref={pointCardRef} className={selectedPoint ? "point-check-card point-check-compact has-result" : "point-check-card point-check-compact"}>
            <div className="point-check-heading">
              <span className="sun-card-kicker">04 · ¿DA EL SOL AQUÍ?</span>
              {selectedPoint && (
                <button type="button" className="point-clear" onClick={() => setSelectedPoint(null)} aria-label="Quitar punto seleccionado"><IconX /></button>
              )}
            </div>
            {selectedPoint && selectedPointShade ? (
              <>
                <strong className={
                  selectedPointShade.title === "Está en sombra" ? "point-check-result is-shaded" :
                  selectedPointShade.title === "Da el sol" ? "point-check-result is-sunny" : "point-check-result"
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
              <p className="point-guide"><IconSun /> Toca el mapa para comprobar si da el sol en ese punto.</p>
            )}
          </div>

          <div className="data-status" role="status" aria-live="polite" aria-atomic="true">
            <span className={loadingBuildings ? "status-pulse is-loading" : "status-pulse"} />
            <span>{mapMessage}</span>
            {canRetryBuildings && (
              <button type="button" className="status-retry" onClick={() => loadBuildingsRef.current?.(true)}>Reintentar</button>
            )}
          </div>
          <div className="panel-disclaimer">
            <span className="info-symbol">i</span>
            <p>Estimación orientativa con edificios OpenStreetMap y alturas de calidad mixta; no incluye árboles ni toldos y no garantiza el sol de una mesa concreta.</p>
          </div>
          </div>
        </aside>

        <div ref={mapPanelRef} className={pseudoFullscreen ? "map-panel is-pseudo-fullscreen" : "map-panel"}>
          <div
            ref={mapContainerRef}
            className="map-canvas"
            role="application"
            aria-label="Mapa 3D interactivo. Usa el ratón o los controles de navegación para explorar y selecciona un punto para comprobar la sombra estimada."
          />
          {photoreal && hasCesiumToken() && (
            <CesiumView
              token={CESIUM_ION_TOKEN}
              focus={cesiumFocus}
              dateTime={selectedDateTime}
              terraces={terraceMapResults}
              selectedTerraceId={selectedTerraceId}
              userLocation={userLocation}
              lighting={solarVisual}
              showShadows={showShadows}
              searchPin={searchPin}
              onSearchPinTap={() => { setSearchPinCardOpen(true); setTerracePopup(null); }}
              onCenterChange={(center) => setMapCenter((current) =>
                Math.hypot(center.lng - current.lng, center.lat - current.lat) > 0.0004 ? center : current)}
              onTerraceTap={(result) => {
                setSelectedTerraceId(result.id);
                setTerracePopup({ id: result.id, name: terraceDisplayName(result), sunUntil: result.sunUntil ?? "", lng: result.longitude, lat: result.latitude });
                setMobilePanelOpen(false);
              }}
              onSelectPoint={(point) => { setSelectedPoint(point); setMobilePanelOpen(true); }}
              onError={(message) => { setPhotoreal(false); setPhotorealNotice(message); }}
            />
          )}
          {!photoreal && <div className="map-lighting" style={{ opacity: solarVisual.darkness }} aria-hidden="true" />}
          {!photoreal && <div className="map-daylight" style={{ opacity: solarVisual.sunlight }} aria-hidden="true" />}
          {!photoreal && <div className="map-golden-hour" style={{ opacity: solarVisual.warmth }} aria-hidden="true" />}
          <div className="map-top-label" title={placeName}>
            <IconMapPin /><strong>{placeName}</strong>
          </div>
          <div className="map-date-chip">
            <span className={solarPhase === "night" ? "map-chip-sun is-night" : "map-chip-sun"}>{solarPhase === "night" ? <IconMoon /> : <IconSun />}</span>
            {Number.isFinite(selectedDateTime.getTime()) ? new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "short", year: "numeric" }).format(selectedDateTime) : "—"}
            <span className="chip-divider" />
            {time}
          </div>
          <button type="button" className="map-layers-toggle glass-panel" aria-expanded={layersOpen} aria-controls="solaris-layers"
            onClick={() => setLayersOpen((open) => !open)}>
            <IconLayers /> Capas
          </button>
          <button type="button" className={locating ? "map-locate-button glass-panel is-locating" : "map-locate-button glass-panel"}
            aria-label="Ir a mi ubicación" aria-busy={locating} title="Mi ubicación"
            onClick={() => goToMyLocation(true)}>
            <IconLocate />
          </button>
          <button type="button" className="map-fullscreen-button glass-panel"
            aria-label={isFullscreen || pseudoFullscreen ? "Salir de pantalla completa" : "Pantalla completa del mapa"}
            aria-pressed={isFullscreen || pseudoFullscreen} title="Pantalla completa"
            onClick={() => { void toggleFullscreen(); }}>
            {isFullscreen || pseudoFullscreen ? <IconMinimize /> : <IconMaximize />}
          </button>
          <div id="solaris-layers" className={layersOpen ? "map-layer-toolbar glass-panel is-open" : "map-layer-toolbar glass-panel"} aria-label="Capas del mapa">
            <button type="button" className={photoreal ? "map-layer-switch is-active" : "map-layer-switch"} aria-pressed={photoreal}
              onClick={togglePhotoreal} title="Mapa principal fotorrealista de Google vía Cesium ion (gratis con tu token)">
              <span>Vista fotorrealista</span><span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
            </button>
            {([
              ["Edificios 3D", showBuildings, setShowBuildings], ["Sombras", showShadows, setShowShadows],
            ] as Array<[string, boolean, ((fn: (v: boolean) => boolean) => void) | null]>).map(([label, active, setter]) => (
              <button key={label} type="button" className={active ? "map-layer-switch is-active" : "map-layer-switch"} aria-pressed={active}
                onClick={() => setter?.((value) => !value)} disabled={!setter}>
                <span>{label}</span><span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
              </button>
            ))}
          </div>
          {/* Barra de hora a todo el ancho y muy finita (Javier): hora
              pequeña, slider protagonista y play diminuto a su derecha. */}
          <div className="map-timeline glass-panel">
            <div className="map-timeline-head">
              <strong>{time}</strong><span>{dayPartLabel}</span>
              <small>{sunsetCountdown} · salida {sunrise} · puesta {sunset}</small>
            </div>
            <input className="map-timeline-slider" aria-label="Cambiar hora del día" type="range" min="0" max="1435" step="5" value={sliderMinutes}
              aria-valuetext={`${time}, ${dayPartLabel}`}
              onChange={(event) => { setTime(clockFromMinutes(Number(event.target.value))); setPlaying(false); }} />
            <button type="button" className="map-timeline-play" onClick={() => setPlaying((v) => !v)} aria-label={playing ? "Pausar recorrido" : "Reproducir recorrido"}>{playing ? <IconPause /> : <IconPlay />}</button>
          </div>
          {terraceToast && (
            <div className="terrace-toast" role="status">
              <span className="terrace-toast-dot" aria-hidden="true" />
              Los puntos amarillos son bares en los que da el sol. Toca uno para ver hasta qué hora.
            </div>
          )}
          {terracePopup && (
            <div className="terrace-popup" role="dialog" aria-label={terracePopup.name}>
              <button type="button" className="terrace-popup-close" aria-label="Cerrar" onClick={() => setTerracePopup(null)}><IconX /></button>
              <strong><span className="terrace-popup-sun"><IconSun /></span>{terracePopup.name}</strong>
              <span>{terracePopup.sunUntil ? "Sol hasta las " + new Date(terracePopup.sunUntil).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid" }) : "Consulta la exposición en la lista de terrazas"}</span>
              {/* Google Maps por coordenadas exactas, nunca por nombre (a3c1b41). */}
              <a href={"https://www.google.com/maps/search/?api=1&query=" + terracePopup.lat + "%2C" + terracePopup.lng} target="_blank" rel="noreferrer">Abrir en Google Maps <IconArrowUpRight /></a>
            </div>
          )}
          {searchPin && searchPinCardOpen && (
            <div className="terrace-popup search-pin-card" role="dialog" aria-label={searchPin.name}>
              <button type="button" className="terrace-popup-close" aria-label="Cerrar tarjeta" onClick={() => setSearchPinCardOpen(false)}><IconX /></button>
              <strong><span className="search-pin-dot" aria-hidden="true" />{searchPin.name}</strong>
              {searchPin.address && <span className="search-pin-address">{searchPin.address}</span>}
              <span>{selectedPointShade ? selectedPointShade.title + " a las " + time : "Toca el pin para ver el sol aquí"}</span>
              <a href={"https://www.google.com/maps/search/?api=1&query=" + searchPin.lat + "%2C" + searchPin.lng} target="_blank" rel="noreferrer">Abrir en Google Maps <IconArrowUpRight /></a>
              <button type="button" className="search-pin-remove" onClick={() => { setSearchPin(null); setSearchPinCardOpen(false); }}>Quitar pin</button>
            </div>
          )}
          {photorealNotice && (
            <div className="photoreal-notice glass-panel" role="status">
              <span>{photorealNotice} <a href={CESIUM_SIGNUP_URL} target="_blank" rel="noreferrer">Crear cuenta gratis en Cesium ion</a></span>
              <button type="button" aria-label="Cerrar aviso" onClick={() => setPhotorealNotice("")}><IconX /></button>
            </div>
          )}
          <div className="map-credit">{photoreal ? "Cesium · Google Maps" : "© OpenFreeMap · © OpenMapTiles · © OpenStreetMap"}</div>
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
