"use client";

import { useEffect, useRef, useState } from "react";

type MapCentre = { lat: number; lng: number };

type SelectedGooglePlace = {
  latitude: number;
  longitude: number;
};

type Props = {
  apiKey: string;
  mapCentre: MapCentre;
  onSelect: (place: SelectedGooglePlace) => void;
};

type GoogleLatLng = {
  lat: (() => number) | number;
  lng: (() => number) | number;
};

type GooglePlaceDetails = {
  location?: GoogleLatLng;
};

type GooglePlacesDetailsElement = HTMLElement & {
  place?: GooglePlaceDetails;
  addEventListener(type: "gmp-load" | "gmp-error", listener: EventListener): void;
};

type GooglePlacesDetailsRequest = HTMLElement & {
  place: string;
};

type GoogleBasicAutocomplete = HTMLElement & {
  locationBias?: { radius: number; center: MapCentre };
  addEventListener(type: "gmp-select" | "gmp-error", listener: EventListener): void;
};

type GooglePlacesLibrary = {
  BasicPlaceAutocompleteElement: new (options?: Record<string, unknown>) => GoogleBasicAutocomplete;
};

declare global {
  interface Window {
    google?: {
      maps?: {
        importLibrary?: (library: string) => Promise<unknown>;
      };
    };
    __solarisGoogleMapsPromise?: Promise<void>;
  }
}

function loadGoogleMaps(apiKey: string): Promise<void> {
  if (window.google?.maps?.importLibrary) return Promise.resolve();
  if (window.__solarisGoogleMapsPromise) return window.__solarisGoogleMapsPromise;

  window.__solarisGoogleMapsPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-solaris-google-maps="true"]');
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("No se ha podido cargar Google Maps.")), { once: true });
      return;
    }

    const script = document.createElement("script");
    script.dataset.solarisGoogleMaps = "true";
    script.src = "https://maps.googleapis.com/maps/api/js?key=" + encodeURIComponent(apiKey) + "&v=weekly&loading=async";
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("No se ha podido cargar Google Maps."));
    document.head.appendChild(script);
  });

  return window.__solarisGoogleMapsPromise;
}

function readCoordinate(value: GoogleLatLng["lat"] | GoogleLatLng["lng"]): number {
  return typeof value === "function" ? value() : value;
}

export default function GooglePlacesSearch({ apiKey, mapCentre, onSelect }: Props) {
  const autocompleteHostRef = useRef<HTMLDivElement | null>(null);
  const detailsHostRef = useRef<HTMLDivElement | null>(null);
  const autocompleteRef = useRef<GoogleBasicAutocomplete | null>(null);
  const detailsElementRef = useRef<GooglePlacesDetailsElement | null>(null);
  const detailsRequestRef = useRef<GooglePlacesDetailsRequest | null>(null);
  const pendingPlaceIdRef = useRef<string | null>(null);
  const onSelectRef = useRef(onSelect);
  const [status, setStatus] = useState("Conectando con Google Maps…");
  const [detailsVisible, setDetailsVisible] = useState(false);
  const [selectionLoading, setSelectionLoading] = useState(false);

  onSelectRef.current = onSelect;

  useEffect(() => {
    let disposed = false;
    let autocomplete: GoogleBasicAutocomplete | null = null;
    let detailsElement: GooglePlacesDetailsElement | null = null;
    let detailsRequest: GooglePlacesDetailsRequest | null = null;

    const handleSelect = (event: Event) => {
      const selected = event as Event & { place?: { id?: string } };
      const placeId = selected.place?.id;
      if (!placeId || !detailsRequest) {
        setStatus("Google no ha devuelto un identificador válido para ese lugar.");
        return;
      }

      pendingPlaceIdRef.current = placeId;
      setSelectionLoading(true);
      setStatus("Localizando el establecimiento…");
      setDetailsVisible(true);
      detailsRequest.place = placeId;
    };

    const handleGoogleError = () => {
      if (!disposed) {
        setSelectionLoading(false);
        setStatus("Google no ha podido completar la búsqueda. Comprueba la clave y los servicios activados.");
      }
    };

    const handleDetailsLoaded = () => {
      if (disposed || !detailsElement) return;
      const location = detailsElement.place?.location;
      if (!location) {
        setSelectionLoading(false);
        setStatus("Google ha encontrado el lugar, pero no ha facilitado sus coordenadas.");
        return;
      }

      const latitude = readCoordinate(location.lat);
      const longitude = readCoordinate(location.lng);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        setSelectionLoading(false);
        setStatus("Google ha devuelto coordenadas no válidas para este lugar.");
        return;
      }

      setSelectionLoading(false);
      setStatus("");
      onSelectRef.current({ latitude, longitude });
    };

    async function initialise() {
      try {
        await loadGoogleMaps(apiKey);
        const library = await window.google?.maps?.importLibrary?.("places") as GooglePlacesLibrary | undefined;
        if (disposed) return;
        if (!library?.BasicPlaceAutocompleteElement) {
          throw new Error("Google Places UI Kit no está disponible.");
        }

        autocomplete = new library.BasicPlaceAutocompleteElement({
          includedRegionCodes: ["es"],
          requestedLanguage: "es",
          requestedRegion: "es",
          placeholder: "Busca un bar o restaurante"
        });
        autocomplete.style.width = "100%";
        autocomplete.style.minHeight = "54px";
        autocomplete.style.setProperty("--gmp-background-color", "#fbfcf9");
        autocomplete.style.setProperty("--gmp-border", "1px solid #dfe5dc");
        autocomplete.style.setProperty("--gmp-border-radius", "12px");
        autocomplete.style.setProperty("--gmp-color", "#263b30");
        autocomplete.style.setProperty("--gmp-font-family", "DM Sans, Arial, sans-serif");
        autocomplete.style.setProperty("--gmp-font-size", "16px");
        autocomplete.addEventListener("gmp-select", handleSelect);
        autocomplete.addEventListener("gmp-error", handleGoogleError);
        autocompleteHostRef.current?.replaceChildren(autocomplete);
        autocompleteRef.current = autocomplete;

        detailsElement = document.createElement("gmp-place-details-compact") as GooglePlacesDetailsElement;
        detailsElement.setAttribute("orientation", "vertical");
        detailsElement.setAttribute("truncation-preferred", "");
        detailsElement.className = "google-place-details-card";
        detailsElement.style.width = "100%";
        detailsElement.style.display = "none";

        detailsRequest = document.createElement("gmp-place-details-place-request") as GooglePlacesDetailsRequest;
        detailsElement.appendChild(detailsRequest);

        for (const tag of ["gmp-place-name", "gmp-place-address", "gmp-place-attribution"]) {
          detailsElement.appendChild(document.createElement(tag));
        }

        detailsElement.addEventListener("gmp-load", handleDetailsLoaded);
        detailsElement.addEventListener("gmp-error", handleGoogleError);
        detailsHostRef.current?.replaceChildren(detailsElement);
        detailsElementRef.current = detailsElement;
        detailsRequestRef.current = detailsRequest;
        setStatus("");
      } catch {
        if (!disposed) {
          setStatus("No se ha podido iniciar Google Places. Comprueba la API key y Maps JavaScript API.");
        }
      }
    }

    void initialise();

    return () => {
      disposed = true;
      if (autocomplete) {
        autocomplete.removeEventListener("gmp-select", handleSelect);
        autocomplete.removeEventListener("gmp-error", handleGoogleError);
      }
      if (detailsElement) {
        detailsElement.removeEventListener("gmp-load", handleDetailsLoaded);
        detailsElement.removeEventListener("gmp-error", handleGoogleError);
      }
      autocompleteHostRef.current?.replaceChildren();
      detailsHostRef.current?.replaceChildren();
      autocompleteRef.current = null;
      detailsElementRef.current = null;
      detailsRequestRef.current = null;
    };
  }, [apiKey]);

  useEffect(() => {
    if (autocompleteRef.current) {
      autocompleteRef.current.locationBias = {
        radius: 30000,
        center: { lat: mapCentre.lat, lng: mapCentre.lng }
      };
    }
  }, [mapCentre.lat, mapCentre.lng]);

  useEffect(() => {
    const detailsElement = detailsElementRef.current;
    if (detailsElement) {
      detailsElement.style.display = detailsVisible ? "block" : "none";
    }
  }, [detailsVisible]);

  return (
    <div className="google-places-search">
      <div className="google-places-search-control" ref={autocompleteHostRef} />
      {selectionLoading && <p className="google-places-status">Localizando el establecimiento…</p>}
      {status && <p className="google-places-status" role="status">{status}</p>}
      <div className="google-places-details-host" ref={detailsHostRef} />
    </div>
  );
}
