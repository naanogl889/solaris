"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import "maplibre-gl/dist/maplibre-gl.css";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import {
  EMPTY_FEATURES,
  formatClock,
  getSolarMetrics,
  getSolarVisualState,
  isPointInShadow,
  dateTimeInMadrid,
  getMadridDateTime,
  makeShadowCollection,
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
  const clamped = Math.max(360, Math.min(1320, value));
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

export default function SolarisExperience() {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const solarRef = useRef<ReturnType<typeof getSolarMetrics> | null>(null);
  const loadBuildingsRef = useRef<((force: boolean) => void) | null>(null);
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
  const shadows = useMemo(() => makeShadowCollection(buildings, solar, 5000), [buildings, solar]);
  const selectedPointShade = useMemo(() => {
    if (!selectedPoint) return null;
    if (solar.elevation <= 0) return { title: "Noche", detail: "El Sol está bajo el horizonte." };
    if (solar.elevation <= 2) return { title: "Sol rasante", detail: "Las sombras son muy largas y el modelo no evalúa este ángulo." };
    if (!dataUpdated || !buildings.length) return { title: "Sin datos suficientes", detail: "Todavía no hay edificios cargados para esta zona." };
    return isPointInShadow(selectedPoint.lng, selectedPoint.lat, shadows)
      ? { title: "Sombra estimada", detail: "El punto cae dentro de la proyección de sombra de uno o más edificios." }
      : { title: "Sol directo estimado", detail: "No se detecta una sombra de edificio sobre este punto." };
  }, [selectedPoint, solar.elevation, dataUpdated, buildings.length, shadows]);
  const solarFetchBucket = `${Math.round(solar.azimuth / 20)}:${Math.floor(solar.elevation / 5)}`;
  const sliderMinutes = minutesFromClock(time);

  useEffect(() => {
    setMounted(true);
    const now = getMadridDateTime();
    const roundedMinutes = Math.round(minutesFromClock(now.time) / 15) * 15;
    setDate(now.date);
    setTime(clockFromMinutes(roundedMinutes));
  }, []);

  useEffect(() => {
    if (!playing) return;
    const interval = window.setInterval(() => {
      setTime((current) => {
        const next = minutesFromClock(current) + 15;
        if (next > 1320) {
          setPlaying(false);
          return "22:00";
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
    let requestSequence = 0;

    async function initialiseMap() {
      if (!mapContainerRef.current) return;
      try {
        const maplibre = await import("maplibre-gl");
        if (disposed || !mapContainerRef.current) return;

        // Next.js 16 uses Turbopack by default. MapLibre GL JS v6 needs an
        // explicit worker URL so the map renderer can start in production.
        maplibre.setWorkerUrl(
          new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).toString()
        );

        const map = new maplibre.Map({
        container: mapContainerRef.current,
        style: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
        center: [SEVILLE.lng, SEVILLE.lat],
        zoom: 16.2,
        pitch: 48,
        bearing: 0,
        maxPitch: 65,
      });

        activeMap = map;
        mapRef.current = map;
        map.addControl(new maplibre.NavigationControl({ visualizePitch: true }), "top-right");

        if (typeof ResizeObserver !== "undefined" && mapContainerRef.current) {
          resizeObserver = new ResizeObserver(() => {
            if (!disposed) map.resize();
          });
          resizeObserver.observe(mapContainerRef.current);
        }

        map.on("load", () => {
          if (disposed) return;
          window.requestAnimationFrame(() => {
            if (!disposed) map.resize();
          });

          map.addSource("solaris-buildings", { type: "geojson", data: EMPTY_GEOJSON as never });
        map.addSource("solaris-shadows", { type: "geojson", data: EMPTY_GEOJSON as never });

        map.addLayer({
          id: "solaris-shadows-fill",
          type: "fill",
          source: "solaris-shadows",
          paint: {
            "fill-color": "#263b43",
            "fill-opacity": 0.30,
            "fill-outline-color": "#243840"
          }
        });

        map.addLayer({
          id: "solaris-buildings-3d",
          type: "fill-extrusion",
          source: "solaris-buildings",
          paint: {
            "fill-extrusion-color": "#b9c9c4",
            "fill-extrusion-height": ["get", "height"],
            "fill-extrusion-base": 0,
            "fill-extrusion-opacity": 0.88
          }
        });

        setMapMessage("Buscando edificios de OpenStreetMap…");

        const loadBuildings = async (force: boolean) => {
          const center = map.getCenter();
          if (!force && lastFetchCenter) {
            const distance = Math.hypot(center.lng - lastFetchCenter.lng, center.lat - lastFetchCenter.lat);
            if (distance < 0.0032) return;
          }
          lastFetchCenter = { lng: center.lng, lat: center.lat };
          const currentRequest = ++requestSequence;
          const bounds = map.getBounds();
          const south = bounds.getSouth().toFixed(5);
          const west = bounds.getWest().toFixed(5);
          const north = bounds.getNorth().toFixed(5);
          const east = bounds.getEast().toFixed(5);
          setLoadingBuildings(true);
          try {
            const apiUrl = new URL("/api/buildings", window.location.origin);
            apiUrl.searchParams.set("south", south);
            apiUrl.searchParams.set("west", west);
            apiUrl.searchParams.set("north", north);
            apiUrl.searchParams.set("east", east);
            const response = await fetch(apiUrl.toString());
            if (!response.ok) throw new Error("Overpass respondió con " + response.status);
            const payload = await response.json() as { elements?: Array<Record<string, unknown>> };
            if (disposed || currentRequest !== requestSequence) return;

            const collection = osmWaysToGeoJSON(payload.elements || []);
            setBuildings(collection.features);
            (map.getSource("solaris-buildings") as GeoJSONSource).setData(collection as never);
            setMapMessage(
              collection.features.length
                ? collection.features.length.toLocaleString("es-ES") + " edificios · datos OpenStreetMap"
                : "No se han encontrado edificios en esta vista."
            );
            setDataUpdated(true);
          } catch {
            if (disposed || currentRequest !== requestSequence) return;
            setMapMessage("No se han podido cargar los edificios. El mapa base sigue disponible.");
          } finally {
            if (!disposed && currentRequest === requestSequence) setLoadingBuildings(false);
          }
        };

        void loadBuildings(true);
        map.on("moveend", () => void loadBuildings(false));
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

    let resizeObserver: ResizeObserver | null = null;
    void initialiseMap();
    return () => {
      disposed = true;
      resizeObserver?.disconnect();
      activeMap?.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getSource("solaris-shadows")) return;
    const shadows = makeShadowCollection(buildings, solar);
    (map.getSource("solaris-shadows") as GeoJSONSource).setData(shadows as never);
  }, [buildings, solar, selectedLocation.lat]);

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
  };

  const setCurrentMoment = () => {
    const now = getMadridDateTime();
    setDate(now.date);
    setTime(clockFromMinutes(Math.round(minutesFromClock(now.time) / 15) * 15));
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
  const shadowDirection = mounted ? Math.round(solar.shadowBearing) + "°" : "—";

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
              min="360"
              max="1320"
              step="15"
              value={sliderMinutes}
              onChange={(event) => {
                setTime(clockFromMinutes(Number(event.target.value)));
                setPlaying(false);
              }}
            />
            <div className="slider-labels"><span>06:00</span><span>12:00</span><span>18:00</span><span>22:00</span></div>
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

          <div className="panel-legend">
            <div className="section-heading">
              <span className="section-index">03</span>
              <span>LECTURA DEL MAPA</span>
            </div>
            <div className="legend-row"><span className="legend-swatch legend-shadow" /><span>Sombra estimada</span></div>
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
            <p>Simulación orientativa. Las alturas ausentes se estiman y todavía no se incluyen árboles, toldos ni datos LiDAR.</p>
          </div>
        </aside>

        <div className="map-panel">
          <div ref={mapContainerRef} className="map-canvas" aria-label="Mapa 3D interactivo de Sevilla" />
          <div className="map-lighting" style={{ opacity: solarVisual.darkness }} aria-hidden="true" />
          <div className="map-golden-hour" style={{ opacity: solarVisual.warmth }} aria-hidden="true" />
          <div className="map-solar-visual" aria-hidden="true">
            <svg className="map-solar-path" viewBox="0 0 100 100" preserveAspectRatio="none">
              <path d={`M 10 77 Q 50 ${2 * solarVisual.arcPeakY - 77} 90 77`} />
            </svg>
            {solarVisual.visible && (
              <div
                className="map-sun-orb"
                style={{ left: `${solarVisual.sunX}%`, top: `${solarVisual.sunY}%` }}
              >
                <span>☀</span>
              </div>
            )}
          </div>
          <div className="map-top-label">
            <span className="map-label-kicker">EXPLORANDO</span>
            <strong>{placeName}</strong>
            <div className="map-light-reading">
              <span>LUZ SOLAR ESTIMADA</span>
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
            <span>VISTA 3D · {loadingBuildings ? "CARGANDO DATOS" : (dataUpdated ? "DATOS URBANOS" : "MAPA BASE")}</span>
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
