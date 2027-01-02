"use client";

/**
 * Vista fotorrealista principal: CesiumJS + Google Photorealistic 3D Tiles
 * servidos por Cesium ion (cuenta Community gratuita). Se carga de forma
 * diferida (next/dynamic en el padre) para no engordar el bundle inicial:
 * sin token ni siquiera se descarga Cesium y manda el sustituto MapLibre.
 *
 * Sincroniza centro/búsqueda/ubicación, fecha y hora (reloj y sol de
 * Cesium, sombras reales de la malla), marcadores de terrazas y punto
 * tocado. Si la carga o la cuota fallan, avisa al padre y este vuelve al
 * mapa sustituto.
 */
import { useEffect, useRef } from "react";
import type * as CesiumType from "cesium";
import { CESIUM_BASE_URL } from "@/lib/cesium-config";
import { terraceDisplayName, type TerraceResult } from "@/components/terrace-finder";

export type CesiumFocus = { lng: number; lat: number; key: number };

type Props = {
  token: string;
  focus: CesiumFocus;
  dateTime: Date;
  terraces: TerraceResult[];
  selectedTerraceId: string | null;
  userLocation: { lng: number; lat: number } | null;
  onCenterChange: (center: { lng: number; lat: number }) => void;
  onTerraceTap: (result: TerraceResult) => void;
  onSelectPoint: (point: { lng: number; lat: number }) => void;
  onError: (message: string) => void;
};

export default function CesiumView(props: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const creditRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<CesiumType.Viewer | null>(null);
  const cesiumRef = useRef<typeof CesiumType | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const lastFocusKeyRef = useRef(-1);

  // Arranque único del visor.
  useEffect(() => {
    let disposed = false;
    let handler: CesiumType.ScreenSpaceEventHandler | null = null;

    async function start() {
      try {
        // Cesium se carga del CDN oficial del paquete fijado: empaquetarlo
        // con Turbopack falla en una dependencia interna (@zip.js) y además
        // engordaría el bundle; así solo se descarga si la vista se activa.
        const win = window as unknown as { CESIUM_BASE_URL?: string; Cesium?: typeof CesiumType };
        win.CESIUM_BASE_URL = CESIUM_BASE_URL;
        if (!win.Cesium) {
          const css = document.createElement("link");
          css.rel = "stylesheet";
          css.href = CESIUM_BASE_URL + "Widgets/widgets.css";
          document.head.appendChild(css);
          await new Promise<void>((resolve, reject) => {
            const script = document.createElement("script");
            script.src = CESIUM_BASE_URL + "Cesium.js";
            script.async = true;
            script.onload = () => resolve();
            script.onerror = () => reject(new Error("No se pudo cargar CesiumJS"));
            document.head.appendChild(script);
          });
        }
        const Cesium = win.Cesium;
        if (!Cesium) throw new Error("CesiumJS no disponible");
        if (disposed || !containerRef.current) return;
        cesiumRef.current = Cesium;
        Cesium.Ion.defaultAccessToken = propsRef.current.token;

        const viewer = new Cesium.Viewer(containerRef.current, {
          animation: false,
          timeline: false,
          baseLayerPicker: false,
          geocoder: false,
          homeButton: false,
          sceneModePicker: false,
          navigationHelpButton: false,
          fullscreenButton: false,
          infoBox: false,
          selectionIndicator: false,
          shadows: true,
          // Solo renderiza cuando algo cambia (mover, hora, tiles nuevos):
          // en móvil ahorra batería y GPU.
          requestRenderMode: true,
          maximumRenderTimeChange: Infinity,
          creditContainer: creditRef.current ?? undefined,
          baseLayer: false
        });
        viewerRef.current = viewer;

        const mobile = window.innerWidth <= 760;
        viewer.resolutionScale = Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 2);
        viewer.scene.globe.show = false;
        viewer.scene.skyAtmosphere.show = true;
        viewer.scene.fog.enabled = true;
        viewer.scene.shadowMap.softShadows = true;
        viewer.scene.shadowMap.size = mobile ? 1024 : 2048;
        viewer.scene.shadowMap.maximumDistance = 2500;
        viewer.clock.shouldAnimate = false;
        viewer.clock.currentTime = Cesium.JulianDate.fromDate(propsRef.current.dateTime);
        // Controles táctiles: un dedo gira/desplaza, pinza acerca; sin
        // que el gesto se lo quede el scroll de la página.
        const controller = viewer.scene.screenSpaceCameraController;
        controller.minimumZoomDistance = 60;
        controller.maximumZoomDistance = 12000;
        controller.enableCollisionDetection = true;

        const focus = propsRef.current.focus;
        lastFocusKeyRef.current = focus.key;
        viewer.camera.setView({
          destination: Cesium.Cartesian3.fromDegrees(focus.lng, focus.lat - 0.0045, 650),
          orientation: { heading: 0, pitch: Cesium.Math.toRadians(-48), roll: 0 }
        });

        viewer.camera.moveEnd.addEventListener(() => {
          if (disposed) return;
          const carto = Cesium.Cartographic.fromCartesian(viewer.camera.positionWC);
          propsRef.current.onCenterChange({
            lng: Cesium.Math.toDegrees(carto.longitude),
            lat: Cesium.Math.toDegrees(carto.latitude)
          });
        });

        handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
        handler.setInputAction((movement: CesiumType.ScreenSpaceEventHandler.PositionedEvent) => {
          const picked = viewer.scene.pick(movement.position);
          const entityId = (picked as { id?: { id?: string } } | undefined)?.id?.id;
          if (entityId?.startsWith("terrace:")) {
            const result = propsRef.current.terraces.find((item) => item.id === entityId.slice(8));
            if (result) { propsRef.current.onTerraceTap(result); return; }
          }
          const position = viewer.scene.pickPosition(movement.position);
          if (position) {
            const carto = Cesium.Cartographic.fromCartesian(position);
            propsRef.current.onSelectPoint({
              lng: Cesium.Math.toDegrees(carto.longitude),
              lat: Cesium.Math.toDegrees(carto.latitude)
            });
          }
        }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

        // Malla fotorrealista de Google vía Cesium ion.
        const tileset = await Cesium.createGooglePhotorealistic3DTileset();
        if (disposed) return;
        tileset.shadows = Cesium.ShadowMode.ENABLED;
        tileset.maximumScreenSpaceError = mobile ? 24 : 16;
        viewer.scene.primitives.add(tileset);
        viewer.scene.requestRender();
      } catch (error) {
        console.error("SOLARIS Cesium error:", error);
        if (!disposed) {
          propsRef.current.onError(
            "La vista fotorrealista no ha podido cargar (token, cuota gratuita de Cesium ion o conexión). Se queda el mapa sustituto."
          );
        }
      }
    }

    void start();
    return () => {
      disposed = true;
      handler?.destroy();
      viewerRef.current?.destroy();
      viewerRef.current = null;
    };
    // Solo al montar: el resto se sincroniza por efectos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Hora/fecha elegida → reloj y sol de Cesium (sombras reales).
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!viewer || !Cesium || !Number.isFinite(props.dateTime.getTime())) return;
    viewer.clock.currentTime = Cesium.JulianDate.fromDate(props.dateTime);
    viewer.scene.requestRender();
  }, [props.dateTime]);

  // Búsqueda, ubicación o terraza elegida → vuelo de cámara.
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!viewer || !Cesium || props.focus.key === lastFocusKeyRef.current) return;
    lastFocusKeyRef.current = props.focus.key;
    viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(props.focus.lng, props.focus.lat - 0.0035, 520),
      orientation: { heading: 0, pitch: Cesium.Math.toRadians(-48), roll: 0 },
      duration: 1.3
    });
  }, [props.focus]);

  // Marcadores de terrazas + ubicación del teléfono.
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!viewer || !Cesium) return;
    viewer.entities.removeAll();
    for (const result of props.terraces) {
      const selected = result.id === props.selectedTerraceId;
      viewer.entities.add({
        id: `terrace:${result.id}`,
        name: terraceDisplayName(result),
        position: Cesium.Cartesian3.fromDegrees(result.longitude, result.latitude, 28),
        point: {
          pixelSize: selected ? 16 : 11,
          color: Cesium.Color.fromCssColorString(
            result.exposure === "sun" ? "#d9a255" : result.exposure === "shade" ? "#547d8c" : "#a78e5d"
          ),
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 2.5,
          disableDepthTestDistance: Number.POSITIVE_INFINITY
        }
      });
    }
    if (props.userLocation) {
      viewer.entities.add({
        id: "user-location",
        position: Cesium.Cartesian3.fromDegrees(props.userLocation.lng, props.userLocation.lat, 20),
        point: {
          pixelSize: 13,
          color: Cesium.Color.fromCssColorString("#1f6fe5"),
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 3,
          disableDepthTestDistance: Number.POSITIVE_INFINITY
        }
      });
    }
    viewer.scene.requestRender();
  }, [props.terraces, props.selectedTerraceId, props.userLocation]);

  return (
    <div className="cesium-view" role="application" aria-label="Mapa fotorrealista 3D de Google vía Cesium">
      <div ref={containerRef} className="cesium-canvas" />
      <div ref={creditRef} className="cesium-credit" />
    </div>
  );
}
