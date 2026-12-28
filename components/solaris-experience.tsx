"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import "maplibre-gl/dist/maplibre-gl.css";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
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

const SEVILLE = { lng: -5.9915, lat: 37.3886 };
const EMPTY_GEOJSON: FeatureCollection = EMPTY_FEATURES;

function minutesFromClock(value: string): number {
  const parts = value.split(":").map(Number);
  return (parts[0] || 0) * 60 + (parts[1] || 0);
}

function clockFromMinutes(value: number): string {
  const clamped = Math.max(0, Math.min(1425, value));
  const hours = Math.floor(clamped / 60);
  const minutes = clamped % 60;
  return String(hours).padStart(2, "0") + ":" + String(minutes).padStart(2, "0");
}

type HeightInfo = {
  height: number;
  heightSource: "tag" | "levels" | "default";
};

function parseHeight(tags: Record<string, string>): HeightInfo {
  const explicit = Number.parseFloat((tags.height || "").replace(",", "."));
  if (Number.isFinite(explicit) && explicit > 0 && explicit < 180) {
    return { height: explicit, heightSource: "tag" };
  }

  const levels = Number.parseFloat(tags["building:levels"] || "");
  if (Number.isFinite(levels) && levels > 0 && levels < 50) {
    return { height: levels * 3.1, heightSource: "levels" };
  }

  return { height: 9, heightSource: "default" };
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
        ...parseHeight(tags),
        name: typeof tags.name === "string" ? tags.name : undefined
      },
      geometry: { type: "Polygon", coordinates: [coordinates] }
    });
  }

  return { type: "FeatureCollection", features };
}

type MapBounds = {
  west: number;
  south: number;
  east: number;
  north: number;
};

type CanvasShadowSource = {
  setCoordinates: (coordinates: [[number, number], [number, number], [number, number], [number, number]]) => void;
  play: () => void;
  pause: () => void;
};

function mercatorY(latitude: number): number {
  const clamped = Math.max(-85.051129, Math.min(85.051129, latitude));
  const radians = clamped * Math.PI / 180;
  return 0.5 - Math.log(Math.tan(Math.PI / 4 + radians / 2)) / (2 * Math.PI);
}

/**
 * Paints a geographic mask of the swept building footprints.
 * Each footprint is swept by the horizontal shadow vector. Drawing its
 * footprint, translated footprint and one quad per edge preserves concave
 * courtyards/notches instead of filling the convex hull.
 */
function paintShadowMask(
  canvas: HTMLCanvasElement,
  buildings: BuildingFeature[],
  solar: ReturnType<typeof getSolarMetrics> | null,
  bounds: MapBounds
): void {
  const context = canvas.getContext("2d");
  if (!context) return;

  const width = canvas.width;
  const height = canvas.height;
  context.clearRect(0, 0, width, height);

  if (!solar || bounds.east <= bounds.west || bounds.north <= bounds.south) return;

  const northMercator = mercatorY(bounds.north);
  const southMercator = mercatorY(bounds.south);
  const mercatorHeight = southMercator - northMercator;
  if (!Number.isFinite(mercatorHeight) || mercatorHeight <= 0) return;

  const toPixel = (lng: number, lat: number): [number, number] => [
    ((lng - bounds.west) / (bounds.east - bounds.west)) * width,
    ((mercatorY(lat) - northMercator) / mercatorHeight) * height
  ];

  const sweep = makeShadowSweepCollection(buildings, solar, 5000);
  context.fillStyle = "rgba(38, 59, 67, 1)";
  context.globalAlpha = 1;

  for (const component of sweep.features) {
    const ring = component.geometry.coordinates[0];
    if (!ring || ring.length < 4) continue;

    const pixels = ring.map((point) => toPixel(point[0], point[1]));
    context.beginPath();
    context.moveTo(pixels[0][0], pixels[0][1]);
    for (let i = 1; i < pixels.length; i++) {
      context.lineTo(pixels[i][0], pixels[i][1]);
    }
    context.closePath();
    // Paint opaque components. The final MapLibre raster opacity is applied
    // once to the whole mask, so overlapping shadows do not become darker.
    context.fill();
  }

  context.globalAlpha = 1;
}

export default function SolarisExperience() {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const solarRef = useRef<ReturnType<typeof getSolarMetrics> | null>(null);
  const buildingsRef = useRef<BuildingFeature[]>([]);
  const loadBuildingsRef = useRef<((force: boolean) => void) | null>(null);
  const redrawShadowRasterRef = useRef<(() => void) | null>(null);
  const [mounted, setMounted] = useState(false);
  const [date, setDate] = useState("2026-12-27");
  const [time, setTime] = useState("13:00");
  const [playing, setPlaying] = useState(false);
  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);
  const [buildings, setBuildings] = useState<BuildingFeature[]>([]);
  const [loadingBuildings, setLoadingBuildings] = useState(false);
  const [mapMessage, setMapMessage] = useState("Preparando el mapa de Sevilla…");
  const [placeName, setPlaceName] = useState("Sevilla, España");
  const [selectedLocation, setSelectedLocation] = useState(SEVILLE);
  const [dataUpdated, setDataUpdated] = useState(false);
  const [selectedPoint, setSelectedPoint] = useState<{ lng: number; lat: number } | null>(null);

  const heightQuality = useMemo(
    () => buildings.reduce(
      (counts, building) => {
        const source = building.properties.heightSource || "default";
        counts[source] += 1;
        return counts;
      },
      { tag: 0, levels: 0, default: 0 }
    ),
    [buildings]
  );

  const selectedDateTime = useMemo(() => dateTimeInMadrid(date, time), [date, time]);
  const solar = useMemo(
    () => getSolarMetrics(selectedDateTime, selectedLocation.lat, selectedLocation.lng),
    [selectedDateTime, selectedLocation]
  );
  const daylight = solar.elevation > 0;
  solarRef.current = solar;
  const solarVisual = useMemo(() => getSolarVisualState(solar), [solar]);
  const lightPercent = Math.round(solarVisual.intensity * 100);
  const selectedPointShade = useMemo(() => {
    if (!selectedPoint) return null;
    if (solar.elevation <= 0) return { title: "Noche", detail: "El Sol está bajo el horizonte." };
    if (solar.elevation <= 2) return { title: "Sol rasante", detail: "Las sombras son muy largas y el modelo no evalúa este ángulo." };
    if (loadingBuildings) return { title: "Actualizando datos", detail: "Estamos cargando los edificios que pueden proyectar sombra sobre esta vista." };
    if (!dataUpdated || !buildings.length) return { title: "Sin datos suficientes", detail: "Todavía no hay edificios cargados para esta zona." };
    if (isPointInsideBuildingFootprint(selectedPoint.lng, selectedPoint.lat, buildings)) {
      return { title: "Dentro de un edificio", detail: "Este punto no representa una zona de suelo o una mesa; selecciona una ubicación libre." };
    }
    return isPointInBuildingShadow(selectedPoint.lng, selectedPoint.lat, buildings, solar)
      ? { title: "Sombra estimada", detail: "El rayo solar hacia este punto intersecta la huella de un edificio por debajo de su altura." }
      : { title: "Sol directo estimado", detail: "No se detecta un edificio que bloquee el rayo solar hacia este punto." };
  }, [selectedPoint, solar, loadingBuildings, dataUpdated, buildings]);
  const solarFetchBucket = `${Math.round(solar.azimuth / 20)}:${Math.floor(solar.elevation / 5)}`;
  const sliderMinutes = minutesFromClock(time);

  useEffect(() => {
    setMounted(true);
    const now = getMadridDateTime();
    const roundedMinutes = Math.floor(minutesFromClock(now.time) / 15) * 15;
    setDate(now.date);
    setTime(clockFromMinutes(roundedMinutes));
  }, []);

  useEffect(() => {
    if (!playing) return;
    const interval = window.setInterval(() => {
      setTime((current) => {
        const next = minutesFromClock(current) + 15;
        if (next > 1425) {
          setPlaying(false);
          return "23:45";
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
          style: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
          center: [SEVILLE.lng, SEVILLE.lat],
          zoom: 16.2,
          pitch: 45,
          bearing: 0,
          maxPitch: 60,
          minZoom: 13.5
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
          window.requestAnimationFrame(() => {
            if (!disposed) map.resize();
          });

          map.addSource("solaris-buildings", { type: "geojson", data: EMPTY_GEOJSON as never });
          // Live vector tiles draw the 3D building layer immediately without
          // waiting for an Overpass query. Overpass remains a background source
          // for detailed local shadow geometry and point-level checks.
          map.addSource("solaris-openfreemap", {
            type: "vector",
            url: "https://tiles.openfreemap.org/planet",
            attribution: "© OpenStreetMap contributors"
          });
          const shadowCanvas = document.createElement("canvas");
          shadowCanvas.width = 1024;
          shadowCanvas.height = 1024;
          const initialBounds = map.getBounds();
          const canvasCoordinates: [[number, number], [number, number], [number, number], [number, number]] = [
            [initialBounds.getWest(), initialBounds.getNorth()],
            [initialBounds.getEast(), initialBounds.getNorth()],
            [initialBounds.getEast(), initialBounds.getSouth()],
            [initialBounds.getWest(), initialBounds.getSouth()]
          ];
          map.addSource("solaris-shadow-raster", {
            type: "canvas",
            canvas: shadowCanvas,
            animate: false,
            coordinates: canvasCoordinates
          });
          map.addSource("solaris-selection", {
            type: "geojson",
            data: { type: "FeatureCollection", features: [] } as never
          });

          const firstSymbolLayer = map.getStyle().layers?.find((layer) => layer.type === "symbol")?.id;
          map.addLayer({
            id: "solaris-shadows-raster",
            type: "raster",
            source: "solaris-shadow-raster",
            paint: {
              "raster-opacity": 0.34,
              "raster-fade-duration": 0,
              "raster-resampling": "nearest"
            }
          }, firstSymbolLayer);

          map.addLayer({
            id: "solaris-buildings-3d-live",
            type: "fill-extrusion",
            source: "solaris-openfreemap",
            "source-layer": "building",
            minzoom: 15,
            // Follow OpenMapTiles' 3D rules: do not draw outlines hidden by
            // building parts, and never invent a height for missing data.
            filter: [
              "all",
              ["!=", ["get", "hide_3d"], true],
              ["has", "render_height"],
              ["has", "render_min_height"],
              [">=", ["to-number", ["get", "render_height"]], 2],
              ["<=", ["to-number", ["get", "render_height"]], 300],
              [">=", ["to-number", ["get", "render_min_height"]], 0],
              ["<", ["to-number", ["get", "render_min_height"]], ["to-number", ["get", "render_height"]]]
            ],
            paint: {
              // Keep the buildings in the neutral Positron palette, while
              // respecting an explicit OSM material colour when present.
              "fill-extrusion-color": ["coalesce", ["get", "colour"], "#d7d4cb"],
              // Prevent low-zoom generalized blocks from appearing as full
              // height towers. Heights rise smoothly between zoom 15 and 16.
              "fill-extrusion-height": [
                "interpolate",
                ["linear"],
                ["zoom"],
                15,
                0,
                16,
                ["to-number", ["get", "render_height"]]
              ],
              "fill-extrusion-base": [
                "interpolate",
                ["linear"],
                ["zoom"],
                15,
                0,
                16,
                ["to-number", ["get", "render_min_height"]]
              ],
              "fill-extrusion-opacity": 0.94,
              "fill-extrusion-vertical-gradient": true,
              "fill-extrusion-ambient-occlusion-wall-intensity": 0.24
            }
          }, firstSymbolLayer);

          map.on("sourcedata", (event) => {
            if (
              event.sourceId === "solaris-openfreemap" &&
              event.isSourceLoaded &&
              !disposed
            ) {
              setMapMessage("Edificios 3D disponibles · teselas vectoriales OSM");
            }
          });

          const shadowSource = map.getSource("solaris-shadow-raster") as unknown as CanvasShadowSource;
          const redrawShadowRaster = () => {
            const bounds = map.getBounds();
            shadowSource.setCoordinates([
              [bounds.getWest(), bounds.getNorth()],
              [bounds.getEast(), bounds.getNorth()],
              [bounds.getEast(), bounds.getSouth()],
              [bounds.getWest(), bounds.getSouth()]
            ]);
            paintShadowMask(shadowCanvas, buildingsRef.current, solarRef.current, {
              west: bounds.getWest(),
              south: bounds.getSouth(),
              east: bounds.getEast(),
              north: bounds.getNorth()
            });
            // CanvasSource is static for performance; play/pause requests a
            // single texture refresh after each new solar/map/building state.
            shadowSource.play();
            map.triggerRepaint();
            window.requestAnimationFrame(() => shadowSource.pause());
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

          map.getCanvas().style.cursor = "crosshair";
          map.on("click", (event) => {
            setSelectedPoint({ lng: event.lngLat.lng, lat: event.lngLat.lat });
          });

          setMapMessage("Edificios 3D cargando desde teselas vectoriales…");

          const loadBuildings = async (force: boolean) => {
            if (map.getZoom() < 14.1) {
              buildingsRef.current = [];
              setBuildings([]);
              setDataUpdated(false);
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
            const elevationRadians = Math.max(2.1, elevation) * Math.PI / 180;
            const shadowReach = elevation > 2
              ? Math.min(3500, Math.max(300, 120 / Math.tan(elevationRadians)))
              : 300;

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
              buildingsRef.current = [];
              setBuildings([]);
              setDataUpdated(false);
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
              redrawShadowRasterRef.current?.();
              setMapMessage(
                collection.features.length
                  ? collection.features.length.toLocaleString("es-ES") + " geometrías detalladas para sombras · OSM"
                  : "Edificios 3D visibles; sin geometrías detalladas disponibles para las sombras."
              );
              setDataUpdated(true);
            } catch {
              if (disposed || currentRequest !== requestSequence) return;
              buildingsRef.current = [];
              setBuildings([]);
              setDataUpdated(false);
              (map.getSource("solaris-buildings") as GeoJSONSource).setData(EMPTY_GEOJSON as never);
              redrawShadowRasterRef.current?.();
              setMapMessage("No se han podido cargar los edificios. El mapa base sigue disponible.");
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
      mapRef.current?.flyTo({ center: [lng, lat], zoom: 17.2, pitch: 48, bearing: 0, duration: 1300 });
      setPlaceName(result.display_name.split(",").slice(0, 2).join(","));
      setSelectedLocation({ lat, lng });
      setSelectedPoint(null);
      setSearch("");
    } catch {
      setMapMessage("La búsqueda no está disponible en este momento.");
    } finally {
      setSearching(false);
    }
  };

  const returnToSeville = () => {
    mapRef.current?.flyTo({ center: [SEVILLE.lng, SEVILLE.lat], zoom: 16.2, pitch: 48, bearing: 0, duration: 1200 });
    setPlaceName("Sevilla, España");
    setSelectedLocation(SEVILLE);
    setSelectedPoint(null);
  };

  const setCurrentMoment = () => {
    const now = getMadridDateTime();
    setDate(now.date);
    setTime(clockFromMinutes(Math.floor(minutesFromClock(now.time) / 15) * 15));
    setPlaying(false);
  };

  const updateDate = (value: string) => {
    if (value) {
      setDate(value);
      setPlaying(false);
    }
  };

  const sunrise = mounted ? formatClock(solar.sunrise) : "—";
  const sunset = mounted ? formatClock(solar.sunset) : "—";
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
          <span className="topbar-location">ANDALUCÍA, ES</span>
        </div>
      </header>

      <section className="intro-row">
        <div>
          <p className="eyebrow">EL MAPA DEL SOL</p>
          <h1>Encuentra tu <em>rayo de sol.</em></h1>
          <p className="intro-copy">Explora cómo se mueve la luz entre las calles, plazas y terrazas de la ciudad.</p>
        </div>
        <div className="intro-meta">
          <span className="live-indicator" />
          MODELO SOLAR EN TIEMPO SELECCIONADO
        </div>
      </section>

      <section className="workspace" aria-label="Explorador solar de Sevilla">
        <aside className="control-panel">
          <div className="panel-section location-section">
            <div className="section-heading">
              <span className="section-index">01</span>
              <span>LOCALIZACIÓN</span>
            </div>
            <form className="search-form" onSubmit={searchPlace}>
              <span className="search-icon" aria-hidden="true">⌕</span>
              <input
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
              className="time-slider"
              aria-label="Cambiar hora solar"
              type="range"
              min="0"
              max="1425"
              step="15"
              value={sliderMinutes}
              onChange={(event) => {
                setTime(clockFromMinutes(Number(event.target.value)));
                setPlaying(false);
              }}
            />
            <div className="slider-labels"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:45</span></div>
            <div className="timeline-actions">
              <button type="button" className={playing ? "play-button is-playing" : "play-button"} onClick={() => setPlaying((value) => !value)}>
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
                  <span className={daylight ? "sun-status-dot" : "sun-status-dot is-night"} />
                  {daylight ? "Sol sobre el horizonte" : "Sol bajo el horizonte"}
                </div>
              </div>
              <div className="sun-symbol" aria-hidden="true">☼</div>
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

          <div className={selectedPoint ? "point-check-card has-result" : "point-check-card"}>
            <div className="point-check-heading">
              <span className="sun-card-kicker">04 · COMPROBAR UN PUNTO</span>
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

          <div className="panel-legend">
            <div className="section-heading">
              <span className="section-index">03</span>
              <span>LECTURA DEL MAPA</span>
            </div>
            <div className="legend-row"><span className="legend-swatch legend-shadow" /><span>Sombra de edificio estimada</span></div>
            <div className="legend-row"><span className="legend-swatch legend-sun" /><span>Sin oclusión OSM detectada</span></div>
            <div className="legend-row"><span className="legend-swatch legend-building" /><span>Edificios 3D detectados</span></div>
            <div className="height-quality" aria-label="Procedencia de las alturas de edificios">
              <div><strong>{heightQuality.tag.toLocaleString("es-ES")}</strong><span>ETIQUETA OSM</span></div>
              <div><strong>{heightQuality.levels.toLocaleString("es-ES")}</strong><span>POR PLANTAS</span></div>
              <div><strong>{heightQuality.default.toLocaleString("es-ES")}</strong><span>GENÉRICA</span></div>
            </div>
            <div className="data-status">
              <span className={loadingBuildings ? "status-pulse is-loading" : "status-pulse"} />
              <span>{mapMessage}</span>
            </div>
          </div>

          <div className="panel-disclaimer">
            <span className="info-symbol">i</span>
            <p>Estimación con huellas OSM y alturas de calidad mixta. Aún no incluye LiDAR, árboles, toldos ni fachadas detalladas; no garantiza el sol de una mesa concreta.</p>
          </div>
        </aside>

        <div className="map-panel">
          <div ref={mapContainerRef} className="map-canvas" aria-label="Mapa 3D interactivo de Sevilla" />
          <div className="map-lighting" style={{ opacity: solarVisual.darkness }} aria-hidden="true" />
          <div className="map-golden-hour" style={{ opacity: solarVisual.warmth }} aria-hidden="true" />
          <div className="map-solar-panel" aria-label="Posición real del Sol en la bóveda celeste local">
            <div className="map-solar-panel-head">
              <span>POSICIÓN DEL SOL</span>
              <strong>{solarVisual.visible ? "SOBRE HORIZONTE" : "BAJO HORIZONTE"}</strong>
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
            <div className="map-light-reading">
              <span>INTENSIDAD DIRECTA TEÓRICA</span>
              <strong>{lightPercent}%</strong>
            </div>
            <div className="map-light-meter">
              <span style={{ width: `${lightPercent}%` }} />
            </div>
          </div>
          <div className="map-date-chip">
            <span className="map-chip-sun">☼</span>
            {mounted ? new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", day: "2-digit", month: "short", year: "numeric" }).format(selectedDateTime) : "27 dic 2026"}
            <span className="chip-divider" />
            {time}
          </div>
          <div className="map-bottom-left">
            <span className="map-scale-line" />
            <span>VISTA 3D · {loadingBuildings ? "ACTUALIZANDO SOMBRAS" : (dataUpdated ? "SOMBRAS DETALLADAS" : "EDIFICIOS 3D VECTORIALES")}</span>
          </div>
          <div className="map-credit">© OpenStreetMap · © CARTO</div>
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
