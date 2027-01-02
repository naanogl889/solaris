"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { fetchGooglePlaceName, hasGoogleMapsKey } from "@/lib/google-places";

export type TerraceExposure = "sun" | "shade" | "mixed" | "unknown";

export type TerraceResult = {
  id: string;
  name: string;
  /** Nombre actual en Google Places si se encontró coincidencia fiable. */
  googleName?: string | null;
  category: string;
  longitude: number;
  latitude: number;
  distanceMeters: number;
  exposure: TerraceExposure;
  sunUntil?: string | null;
  sunlitPercent: number | null;
  shadePercent: number | null;
  vegetationPotentialPercent: number | null;
  lidarCoveragePercent: number;
  evaluatedSamples: number;
  totalSamples: number;
  mappedOutdoorArea: boolean;
  locationPrecision: "mapped" | "approximate";
  modelSource: string;
  modelNote: string;
  reason: string | null;
  searchedAt: string;
  address: string | null;
  website: string | null;
  openingHours: string | null;
  osmUrl: string;
  outdoorSeating?: string;
};

type Props = {
  center: { lng: number; lat: number };
  selectedDateTime: Date;
  onResultsChange: (results: TerraceResult[]) => void;
  onFocusResult: (result: TerraceResult) => void;
  selectedResultId: string | null;
  /** Incrementar para lanzar la búsqueda desde fuera (CTA de la hoja móvil). */
  searchSignal?: number;
};


/** Iconos SVG propios (sin emojis ni glifos), como en la UI simplificada. */
function TerraceIcon({ path, size = 14 }: { path: React.ReactNode; size?: number }) {
  return (<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{path}</svg>);
}
const IconSunSmall = () => <TerraceIcon path={<><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>} />;
const IconShadeSmall = () => <TerraceIcon path={<><circle cx="12" cy="12" r="9" /><path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" stroke="none" /></>} />;
const IconSearchSmall = () => <TerraceIcon size={15} path={<><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></>} />;
const IconExternalSmall = () => <TerraceIcon size={10} path={<><path d="M7 17 17 7" /><path d="M8 7h9v9" /></>} />;

type SearchMode = "now" | "viewer";
type ExposureFilter = "sun" | "shade" | "any";

function formatMoment(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "momento seleccionado";
  return new Intl.DateTimeFormat("es-ES", {
    timeZone: "Europe/Madrid",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).format(date);
}

function formatDistance(meters: number): string {
  return meters < 1000
    ? Math.round(meters) + " m"
    : (meters / 1000).toLocaleString("es-ES", { maximumFractionDigits: 1 }) + " km";
}

/** Nombre a mostrar: el actual de Google si lo hay; si no, el de OSM. */
export function terraceDisplayName(result: TerraceResult): string {
  return result.googleName?.trim() || result.name;
}

function exposureLabel(exposure: TerraceExposure): string {
  if (exposure === "sun") return "SOL DIRECTO";
  if (exposure === "shade") return "SOMBRA";
  if (exposure === "mixed") return "SOL Y SOMBRA";
  return "SIN DATOS";
}

function terraceMatchesFilter(exposure: TerraceExposure, filter: ExposureFilter): boolean {
  if (filter === "any") return true;
  if (filter === "sun") return exposure === "sun" || exposure === "mixed";
  return exposure === "shade" || exposure === "mixed";
}

export default function TerraceFinder({
  center,
  selectedDateTime,
  onResultsChange,
  onFocusResult,
  selectedResultId,
  searchSignal = 0
}: Props) {
  const [mode, setMode] = useState<SearchMode>("now");
  const [filter, setFilter] = useState<ExposureFilter>("sun");
  const [radiusMeters, setRadiusMeters] = useState(1000);
  const [results, setResults] = useState<TerraceResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [searchedAt, setSearchedAt] = useState("");
  const [showAll, setShowAll] = useState(false);
  const lastViewerMoment = useRef(selectedDateTime.getTime());

  useEffect(() => {
    const nextMoment = selectedDateTime.getTime();
    if (Number.isFinite(nextMoment) && nextMoment !== lastViewerMoment.current) {
      lastViewerMoment.current = nextMoment;
      setMode("viewer");
    }
  }, [selectedDateTime]);

  const visibleResults = useMemo(() => {
    const filtered = results.filter((result) => terraceMatchesFilter(result.exposure, filter));
    // Best exposure first for the chosen filter, nearest first as tiebreak.
    return [...filtered].sort((a, b) => {
      const score = (r: TerraceResult) => filter === "shade"
        ? (r.shadePercent ?? -1) : (r.sunlitPercent ?? -1);
      return score(b) - score(a) || a.distanceMeters - b.distanceMeters;
    });
  }, [results, filter]);
  // Nombres actuales de Google (OSM a veces trae el nombre antiguo del bar):
  // se enriquecen progresivamente los primeros visibles y el seleccionado,
  // con caché por local para no gastar cuota. Sin clave no se hace nada.
  const googleNameAttemptedRef = useRef<Set<string>>(new Set());
  const resultsRef = useRef<TerraceResult[]>([]);
  resultsRef.current = results;
  const onResultsChangeRef = useRef(onResultsChange);
  onResultsChangeRef.current = onResultsChange;
  useEffect(() => {
    if (!hasGoogleMapsKey() || !results.length) return;
    const cap = showAll ? 30 : 15;
    const targets = visibleResults.slice(0, cap);
    const selected = selectedResultId
      ? results.find((result) => result.id === selectedResultId)
      : undefined;
    if (selected && !targets.some((result) => result.id === selected.id)) targets.push(selected);
    const pending = targets.filter(
      (result) => result.googleName === undefined && !googleNameAttemptedRef.current.has(result.id)
    );
    if (!pending.length) return;
    const queue = [...pending];
    const worker = async () => {
      while (queue.length) {
        const result = queue.shift()!;
        googleNameAttemptedRef.current.add(result.id);
        try {
          const googleName = await fetchGooglePlaceName({
            id: result.id,
            name: result.name,
            lat: result.latitude,
            lng: result.longitude
          });
          const next = resultsRef.current.map((item) =>
            item.id === result.id ? { ...item, googleName } : item
          );
          resultsRef.current = next;
          setResults(next);
          onResultsChangeRef.current(next);
        } catch {
          // Google caído o sin permiso: se queda el nombre OSM y no se
          // reintenta en esta sesión para no gastar cuota.
        }
      }
    };
    void Promise.all([worker(), worker(), worker()]);
  }, [results, visibleResults, showAll, selectedResultId]);

  const mixedCount = results.filter((result) => result.exposure === "mixed").length;
  const unknownCount = results.filter((result) => result.exposure === "unknown").length;

  const runSearch = async () => {
    if (loading) return;
    const instant = mode === "now" ? new Date() : selectedDateTime;
    if (!Number.isFinite(instant.getTime())) {
      setMessage("Selecciona una fecha y una hora válidas en el visor solar.");
      return;
    }

    setLoading(true);
    setMessage("");
    setResults([]);
    setSearchedAt("");
    onResultsChange([]);

    try {
      const response = await fetch("/api/terraces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          longitude: center.lng,
          latitude: center.lat,
          radiusMeters,
          dateTime: instant.toISOString()
        }),
        signal: AbortSignal.timeout(60000)
      });
      const payload = await response.json() as {
        results?: TerraceResult[];
        searchedAt?: string;
        message?: string;
        error?: string;
      };
      if (!response.ok) throw new Error(payload.error || "No se ha podido buscar terrazas.");
      const nextResults = Array.isArray(payload.results) ? payload.results : [];
      setResults(nextResults);
      onResultsChange(nextResults);
      setSearchedAt(payload.searchedAt || instant.toISOString());
      setMessage(payload.message || (nextResults.length
        ? "Resultados calculados con el modelo solar del lugar."
        : "No se han encontrado terrazas registradas en esta zona."));
    } catch (error) {
      const timedOut = error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      setMessage(timedOut
        ? "La búsqueda ha tardado demasiado. Prueba con un radio menor o inténtalo de nuevo."
        : error instanceof Error ? error.message : "La búsqueda de terrazas no está disponible.");
    } finally {
      setLoading(false);
    }
  };

  const runSearchRef = useRef(runSearch);
  runSearchRef.current = runSearch;
  const lastSearchSignal = useRef(searchSignal);
  useEffect(() => {
    if (searchSignal > 0 && searchSignal !== lastSearchSignal.current) {
      lastSearchSignal.current = searchSignal;
      void runSearchRef.current();
    }
  }, [searchSignal]);

  const clearResults = () => {
    setResults([]);
    setSearchedAt("");
    setMessage("");
    onResultsChange([]);
  };

  return (
    <section id="terrace-finder" className="terrace-finder-card" aria-label="Buscar bares y terrazas con sol o sombra">
      <div className="terrace-finder-heading">
        <span className="section-index">03</span>
        <div>
          <strong>ENCUENTRA UNA TERRAZA</strong>
          <small>¿Dónde da el sol a la hora que te interesa?</small>
        </div>
      </div>

      <div className="terrace-filter-label">¿QUÉ BUSCAS?</div>
      <div className="terrace-exposure-options" role="group" aria-label="Tipo de exposición solar">
        <button type="button" className={filter === "sun" ? "is-active is-sun" : ""} onClick={() => setFilter("sun")} aria-pressed={filter === "sun"}>
          <IconSunSmall /> Sol
        </button>
        <button type="button" className={filter === "shade" ? "is-active is-shade" : ""} onClick={() => setFilter("shade")} aria-pressed={filter === "shade"}>
          <IconShadeSmall /> Sombra
        </button>
        <button type="button" className={filter === "any" ? "is-active" : ""} onClick={() => setFilter("any")} aria-pressed={filter === "any"}>
          Cualquiera
        </button>
      </div>

      <div className="terrace-filter-row">
        <div className="terrace-filter-group">
          <label className="terrace-filter-label" htmlFor="terrace-radius">RADIO DE BÚSQUEDA</label>
          <select id="terrace-radius" value={radiusMeters} onChange={(event) => setRadiusMeters(Number(event.target.value))}>
            <option value={500}>500 m</option>
            <option value={1000}>1 km</option>
            <option value={1500}>1,5 km</option>
            <option value={2000}>2 km</option>
          </select>
        </div>
        <div className="terrace-filter-group">
          <span className="terrace-filter-label">MOMENTO</span>
          <div className="terrace-mode-options">
            <button type="button" className={mode === "now" ? "is-active" : ""} onClick={() => setMode("now")} aria-pressed={mode === "now"}>Ahora</button>
            <button type="button" className={mode === "viewer" ? "is-active" : ""} onClick={() => setMode("viewer")} aria-pressed={mode === "viewer"}>Día/hora</button>
          </div>
        </div>
      </div>

      <p className="terrace-moment-note">
        {mode === "now"
          ? "Se consulta el instante exacto en el que pulses buscar."
          : "Para el " + formatMoment(selectedDateTime.toISOString())}
      </p>
      <button type="button" className="terrace-search-button" onClick={runSearch} disabled={loading}>
        {loading ? <><span className="terrace-spinner" /> Calculando terrazas…</> : <><IconSearchSmall /> Buscar terrazas en esta zona</>}
      </button>

      {message && <p className={loading ? "terrace-search-message is-loading" : "terrace-search-message"} role="status">{message}</p>}

      {searchedAt && (
        <div className="terrace-results-header">
          <div>
            <strong>{visibleResults.length} {visibleResults.length === 1 ? "resultado" : "resultados"}</strong>
            <small>{formatMoment(searchedAt)} · Europe/Madrid</small>
          </div>
          <button type="button" onClick={clearResults}>Borrar</button>
        </div>
      )}

      {visibleResults.length > 0 && (
        <div className="terrace-results-list">
          {(showAll ? visibleResults : visibleResults.slice(0, 5)).map((result) => (
            <article key={result.id} className={selectedResultId === result.id ? "terrace-result is-selected" : "terrace-result"}>
              <button type="button" className="terrace-result-main" onClick={() => onFocusResult(result)}>
                <span className={"terrace-result-status is-" + result.exposure}>{exposureLabel(result.exposure)}{result.sunUntil ? " · sol hasta las " + new Date(result.sunUntil).toLocaleTimeString("es-ES",{hour:"2-digit",minute:"2-digit",timeZone:"Europe/Madrid"}) : ""}</span>
                <strong>{terraceDisplayName(result)}</strong>
                <span className="terrace-result-meta">{result.category} · {formatDistance(result.distanceMeters)}</span>
                {result.address && <span className="terrace-result-meta">{result.address}</span>}
                {result.openingHours && <span className="terrace-result-meta">Horario OSM: {result.openingHours} · no verificado en directo</span>}
                <span className="terrace-result-sun">
                  {result.sunlitPercent === null
                    ? "Exposición no verificable"
                    : Math.round(result.sunlitPercent) + "% de la terraza con sol directo estimado"}
                </span>
              </button>
              <div className="terrace-result-foot">
                <span>{result.mappedOutdoorArea ? "Terraza cartografiada" : result.outdoorSeating === "sin confirmar" ? "Terraza sin confirmar en OSM" : "Ubicación aproximada"}</span>
                <span className="terrace-result-links">
                  <a href={"https://www.google.com/maps/dir/?api=1&destination=" + result.latitude + "," + result.longitude} target="_blank" rel="noreferrer">Cómo llegar <IconExternalSmall /></a>
                  {result.website && <a href={result.website} target="_blank" rel="noreferrer">Web <IconExternalSmall /></a>}
                  <a href={result.osmUrl} target="_blank" rel="noreferrer">OSM</a>
                </span>
              </div>
              {result.vegetationPotentialPercent !== null && result.vegetationPotentialPercent >= 20 && (
                <p className="terrace-result-warning">Posible sombra de árboles en {Math.round(result.vegetationPotentialPercent)}% de las muestras con rayo vegetal completo.</p>
              )}
              {result.exposure === "unknown" && result.reason && <p className="terrace-result-warning">{result.reason}</p>}
              <p className="terrace-result-source">{result.lidarCoveragePercent >= 50 ? "Cálculo con datos LiDAR de alta precisión" : "Estimación orientativa"}</p>
            </article>
          ))}
          {visibleResults.length > 5 && (
            <button type="button" className="terrace-show-more" onClick={() => setShowAll((value) => !value)}>
              {showAll ? "Mostrar menos" : "Ver los " + visibleResults.length + " resultados"}
            </button>
          )}
        </div>
      )}

      {searchedAt && results.length > 0 && visibleResults.length === 0 && (
        <p className="terrace-no-match">
          No hay terrazas con {filter === "sun" ? "sol predominante" : "sombra predominante"} verificable en este momento.
          {mixedCount ? " Hay " + mixedCount + " zona(s) mixtas." : ""}
          {unknownCount ? " Otras " + unknownCount + " no tienen cobertura suficiente." : ""}
          Cambia el filtro a «Cualquiera» para verlas.
        </p>
      )}

      {results.length > 0 && (
        <p className="terrace-data-note">
          Datos de terrazas: OpenStreetMap{results.some((result) => result.googleName) ? "; nombres actualizados con Google" : ""}. Las zonas dibujadas tienen mejor localización; cuando solo existe la etiqueta «mesas exteriores», el punto de análisis es aproximado. El modelo no representa sombrillas, toldos, mobiliario ni horarios estacionales.
        </p>
      )}
    </section>
  );
}
