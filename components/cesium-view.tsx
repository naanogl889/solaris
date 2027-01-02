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

type Lighting = { darkness: number; warmth: number; sunlight: number };

/**
 * Luz según la banda solar: la malla fotorrealista de Google es textura
 * sin iluminar, así que de noche se quedaba como de día. Se oscurece con
 * exposición HDR + etapa de brillo, cielo y niebla se tiñen, y al
 * amanecer/atardecer la atmósfera se calienta (naranja). El velo cálido
 * CSS del render remata el atardecer sin tapar marcadores.
 */
function applyLighting(
  viewer: CesiumType.Viewer,
  Cesium: typeof CesiumType,
  brightness: CesiumType.PostProcessStage | null,
  lighting: Lighting
) {
  const darkness = Math.max(0, Math.min(1, lighting.darkness));
  const warmth = Math.max(0, Math.min(1, lighting.warmth * 4));
  viewer.scene.postProcessStages.exposure = 1 - darkness * 0.3;
  if (brightness) brightness.uniforms.brightness = 1 - darkness * 0.2;
  const sky = viewer.scene.skyAtmosphere;
  sky.brightnessShift = -darkness * 0.55;
  sky.saturationShift = warmth * 0.35 - darkness * 0.25;
  sky.hueShift = warmth * 0.06;
  viewer.scene.fog.density = 0.00012 + darkness * 0.00035;
  viewer.scene.backgroundColor = Cesium.Color.fromCssColorString(
    darkness > 0.55 ? "#0a1024" : warmth > 0.25 ? "#3a2a33" : "#87a8c8"
  );
  if (viewer.scene.sun) viewer.scene.sun.show = darkness < 0.75;
  if (viewer.scene.moon) viewer.scene.moon.show = darkness >= 0.55;
}

type Props = {
  token: string;
  focus: CesiumFocus;
  dateTime: Date;
  terraces: TerraceResult[];
  selectedTerraceId: string | null;
  userLocation: { lng: number; lat: number; accuracy?: number } | null;
  /** Banda solar del padre: oscuridad y calidez según elevación del sol. */
  lighting: { darkness: number; warmth: number; sunlight: number };
  searchPin: { name: string; lng: number; lat: number } | null;
  onSearchPinTap: () => void;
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
  const brightnessRef = useRef<CesiumType.PostProcessStage | null>(null);
  const panCleanupRef = useRef<(() => void) | null>(null);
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
          // Render continuo: con requestRenderMode el arrastre táctil se
          // sentía a tirones (la inercia y las teselas no repintaban a
          // tiempo). La fluidez manda; el coste se contiene con la escala
          // de resolución y el error de pantalla en móvil.
          requestRenderMode: false,
          creditContainer: creditRef.current ?? undefined,
          baseLayer: false
        });
        viewerRef.current = viewer;

        const mobile = window.innerWidth <= 760;
        viewer.resolutionScale = Math.min(window.devicePixelRatio || 1, mobile ? 1.25 : 2);
        viewer.targetFrameRate = 60;
        viewer.scene.globe.show = false;
        viewer.scene.skyAtmosphere.show = true;
        viewer.scene.fog.enabled = true;
        viewer.scene.shadowMap.softShadows = true;
        viewer.scene.shadowMap.size = mobile ? 1024 : 2048;
        viewer.scene.shadowMap.maximumDistance = 2500;
        if (mobile) viewer.scene.postProcessStages.fxaa.enabled = false;
        // HDR + exposición: es lo que oscurece la malla de noche (su
        // textura no responde a la luz de la escena).
        viewer.scene.highDynamicRange = true;
        const brightness = Cesium.PostProcessStageLibrary.createBrightnessStage();
        viewer.scene.postProcessStages.add(brightness);
        brightnessRef.current = brightness;
        viewer.clock.shouldAnimate = false;
        viewer.clock.currentTime = Cesium.JulianDate.fromDate(propsRef.current.dateTime);
        applyLighting(viewer, Cesium, brightness, propsRef.current.lighting);
        // Movilidad tipo MapLibre/Google Maps: un dedo desplaza el mapa
        // (paneо propio, ver abajo), pinza acerca/aleja e inclina, dos
        // dedos giran. El arrastre orbital por defecto de Cesium (un dedo
        // gira alrededor del centro) era lo que hacía difícil moverse.
        const controller = viewer.scene.screenSpaceCameraController;
        controller.minimumZoomDistance = 35;
        controller.maximumZoomDistance = 20000;
        controller.enableCollisionDetection = true;
        controller.inertiaSpin = 0.85;
        controller.inertiaTranslate = 0.85;
        controller.inertiaZoom = 0.8;
        controller.maximumMovementRatio = 0.25;
        controller.zoomFactor = 3.5;
        controller.maximumTiltAngle = Cesium.Math.toRadians(82);
        controller.rotateEventTypes = [
          { eventType: Cesium.CameraEventType.LEFT_DRAG, modifier: Cesium.KeyboardEventModifier.CTRL },
          { eventType: Cesium.CameraEventType.RIGHT_DRAG, modifier: Cesium.KeyboardEventModifier.CTRL }
        ];
        controller.tiltEventTypes = [
          Cesium.CameraEventType.MIDDLE_DRAG,
          Cesium.CameraEventType.PINCH,
          { eventType: Cesium.CameraEventType.LEFT_DRAG, modifier: Cesium.KeyboardEventModifier.CTRL }
        ];
        controller.zoomEventTypes = [
          Cesium.CameraEventType.PINCH,
          Cesium.CameraEventType.WHEEL,
          Cesium.CameraEventType.RIGHT_DRAG
        ];
        controller.lookEventTypes = [
          { eventType: Cesium.CameraEventType.LEFT_DRAG, modifier: Cesium.KeyboardEventModifier.SHIFT }
        ];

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
          if (entityId === "search-pin") { propsRef.current.onSearchPinTap(); return; }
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

        // Paneo con un dedo (o ratón) anclado al suelo, como MapLibre:
        // el punto tocado sigue bajo el dedo. Con dos dedos manda Cesium
        // (pinza = zoom/inclinación). Inercia suave al soltar.
        const canvas = viewer.scene.canvas;
        const activePointers = new Map<number, { x: number; y: number }>();
        let panAnchor: CesiumType.Cartesian3 | null = null;
        let panMoved = 0;
        let lastShift: CesiumType.Cartesian3 | null = null;
        let lastShiftAt = 0;
        let downAt = 0;
        let lastTapAt = 0;
        let lastTapPos = { x: 0, y: 0 };
        let inertiaFrame = 0;
        const groundAt = (x: number, y: number) => {
          const rect = canvas.getBoundingClientRect();
          const pos = new Cesium.Cartesian2(x - rect.left, y - rect.top);
          return viewer.scene.pickPosition(pos) ?? viewer.camera.pickEllipsoid(pos) ?? null;
        };
        const stopInertia = () => { if (inertiaFrame) cancelAnimationFrame(inertiaFrame); inertiaFrame = 0; };
        const onPointerDown = (event: PointerEvent) => {
          stopInertia();
          activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
          if (activePointers.size === 1 && event.button === 0 && !event.ctrlKey && !event.shiftKey) {
            downAt = performance.now();
            panAnchor = groundAt(event.clientX, event.clientY);
            panMoved = 0;
            lastShift = null;
            if (panAnchor) controller.enableInputs = false;
          } else {
            panAnchor = null;
            controller.enableInputs = true;
          }
        };
        const onPointerMove = (event: PointerEvent) => {
          if (!activePointers.has(event.pointerId)) return;
          const prev = activePointers.get(event.pointerId)!;
          activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
          if (!panAnchor || activePointers.size !== 1) return;
          panMoved += Math.hypot(event.clientX - prev.x, event.clientY - prev.y);
          if (panMoved < 3) return;
          const current = groundAt(event.clientX, event.clientY);
          if (!current) return;
          const shift = Cesium.Cartesian3.subtract(panAnchor, current, new Cesium.Cartesian3());
          // Sin componente vertical: deslizar, no hundir ni elevar.
          const up = Cesium.Cartesian3.normalize(viewer.camera.positionWC, new Cesium.Cartesian3());
          const vertical = Cesium.Cartesian3.multiplyByScalar(up, Cesium.Cartesian3.dot(shift, up), new Cesium.Cartesian3());
          Cesium.Cartesian3.subtract(shift, vertical, shift);
          viewer.camera.position = Cesium.Cartesian3.add(viewer.camera.position, shift, new Cesium.Cartesian3());
          lastShift = shift;
          lastShiftAt = performance.now();
        };
        const onPointerUp = (event: PointerEvent) => {
          activePointers.delete(event.pointerId);
          if (activePointers.size === 0) {
            controller.enableInputs = true;
            // Doble toque: acercar hacia el punto tocado, como Google Maps.
            const now = performance.now();
            if (panMoved < 8 && now - downAt < 300) {
              if (now - lastTapAt < 380 && Math.hypot(event.clientX - lastTapPos.x, event.clientY - lastTapPos.y) < 48) {
                const ground = groundAt(event.clientX, event.clientY);
                if (ground) {
                  const toGround = Cesium.Cartesian3.subtract(ground, viewer.camera.position, new Cesium.Cartesian3());
                  const distance = Cesium.Cartesian3.magnitude(toGround);
                  const step = Cesium.Cartesian3.multiplyByScalar(toGround, 0.45, new Cesium.Cartesian3());
                  if (distance > 90) {
                    viewer.camera.position = Cesium.Cartesian3.add(viewer.camera.position, step, new Cesium.Cartesian3());
                  }
                }
                lastTapAt = 0;
              } else {
                lastTapAt = now;
                lastTapPos = { x: event.clientX, y: event.clientY };
              }
            }
            // Inercia: sigue deslizando y frena, como el mapa anterior.
            if (panAnchor && lastShift && performance.now() - lastShiftAt < 90) {
              let velocity = Cesium.Cartesian3.clone(lastShift);
              const glide = () => {
                velocity = Cesium.Cartesian3.multiplyByScalar(velocity, 0.92, velocity);
                if (Cesium.Cartesian3.magnitude(velocity) < 0.15 || disposed) { inertiaFrame = 0; return; }
                viewer.camera.position = Cesium.Cartesian3.add(viewer.camera.position, velocity, new Cesium.Cartesian3());
                inertiaFrame = requestAnimationFrame(glide);
              };
              inertiaFrame = requestAnimationFrame(glide);
            }
            panAnchor = null;
            lastShift = null;
          }
        };
        canvas.addEventListener("pointerdown", onPointerDown);
        canvas.addEventListener("pointermove", onPointerMove);
        canvas.addEventListener("pointerup", onPointerUp);
        canvas.addEventListener("pointercancel", onPointerUp);
        panCleanupRef.current = () => {
          stopInertia();
          canvas.removeEventListener("pointerdown", onPointerDown);
          canvas.removeEventListener("pointermove", onPointerMove);
          canvas.removeEventListener("pointerup", onPointerUp);
          canvas.removeEventListener("pointercancel", onPointerUp);
        };

        // Malla fotorrealista de Google vía Cesium ion.
        const tileset = await Cesium.createGooglePhotorealistic3DTileset();
        if (disposed) return;
        tileset.shadows = Cesium.ShadowMode.ENABLED;
        tileset.maximumScreenSpaceError = mobile ? 28 : 16;
        tileset.dynamicScreenSpaceError = true;
        tileset.dynamicScreenSpaceErrorDensity = 0.00278;
        tileset.dynamicScreenSpaceErrorFactor = 4;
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
      panCleanupRef.current?.();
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

  // Banda solar → luz de la escena (noche oscura, atardecer cálido).
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!viewer || !Cesium) return;
    applyLighting(viewer, Cesium, brightnessRef.current, props.lighting);
  }, [props.lighting]);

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
        // Anclado a la malla (2 m sobre el suelo): a 28 m el marcador
        // flotaba y se desplazaba por parallax al mover la cámara.
        position: Cesium.Cartesian3.fromDegrees(result.longitude, result.latitude, 2),
        point: {
          heightReference: Cesium.HeightReference.RELATIVE_TO_GROUND,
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
      // Punto fijo en sus coordenadas reales: pegado al suelo de la
      // malla, no flotando a 20 m (parallax: parecía moverse con el
      // mapa). Halo con el radio de precisión del GPS.
      const accuracy = Math.max(10, Math.min(120, props.userLocation.accuracy ?? 15));
      viewer.entities.add({
        id: "user-location-halo",
        position: Cesium.Cartesian3.fromDegrees(props.userLocation.lng, props.userLocation.lat, 0),
        ellipse: {
          semiMajorAxis: accuracy,
          semiMinorAxis: accuracy,
          height: 0,
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          material: Cesium.Color.fromCssColorString("#1f6fe5").withAlpha(0.18)
        }
      });
      viewer.entities.add({
        id: "user-location",
        position: Cesium.Cartesian3.fromDegrees(props.userLocation.lng, props.userLocation.lat, 1),
        point: {
          heightReference: Cesium.HeightReference.RELATIVE_TO_GROUND,
          pixelSize: 14,
          color: Cesium.Color.fromCssColorString("#1f6fe5"),
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 3,
          disableDepthTestDistance: Number.POSITIVE_INFINITY
        }
      });
    }
    if (props.searchPin) {
      // Pin rojo estilo Google Maps, punta en las coordenadas exactas.
      const pinSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="68" height="88" viewBox="0 0 34 44"><path d="M17 43S3 29.6 3 17.2C3 8.9 9.3 2 17 2s14 6.9 14 15.2C31 29.6 17 43 17 43Z" fill="#ea4335" stroke="#b31412" stroke-width="1.5"/><circle cx="17" cy="17" r="6" fill="#7a0c0a"/></svg>';
      viewer.entities.add({
        id: "search-pin",
        name: props.searchPin.name,
        position: Cesium.Cartesian3.fromDegrees(props.searchPin.lng, props.searchPin.lat, 1),
        billboard: {
          image: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(pinSvg),
          width: 34,
          height: 44,
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
          heightReference: Cesium.HeightReference.RELATIVE_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY
        }
      });
    }
    viewer.scene.requestRender();
  }, [props.terraces, props.selectedTerraceId, props.userLocation, props.searchPin]);

  return (
    <div className="cesium-view" role="application" aria-label="Mapa fotorrealista 3D de Google vía Cesium">
      {/* Filtro sobre el canvas: oscurecimiento garantizado de noche y
          calidez al amanecer/atardecer, en cualquier GPU. */}
      <div
        ref={containerRef}
        className="cesium-canvas"
        style={{
          filter: `brightness(${1 - props.lighting.darkness * 0.66}) saturate(${1 + Math.min(1, props.lighting.warmth * 4) * 0.25 - props.lighting.darkness * 0.3}) sepia(${Math.min(1, props.lighting.warmth * 4) * 0.38})`
        }}
      />
      {/* Velo cálido de amanecer/atardecer; no intercepta gestos. */}
      <div
        className="cesium-warmth"
        aria-hidden="true"
        style={{ opacity: Math.min(1, props.lighting.warmth * 3.2) }}
      />
      <div ref={creditRef} className="cesium-credit" />
    </div>
  );
}
