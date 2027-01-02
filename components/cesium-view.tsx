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
 *
 * Fluidez tipo Google Maps (Fase 0.4.6): la luz día/noche va en un shader
 * de postproceso (antes filtro CSS + velo con mezcla sobre todo el canvas,
 * carísimo en móvil), calidad dinámica (resolución y detalle de teselas
 * bajan durante el gesto y se restauran al parar, con techo adaptativo
 * según fps), bucle de render propio que se duerme en reposo, sombras
 * baratas en móvil y apagadas de noche/a gran altura, pinza con zoom
 * proporcional a la distancia entre dedos y alejamiento hasta ver el
 * globo terráqueo completo.
 */
import { useEffect, useRef } from "react";
import type * as CesiumType from "cesium";
import { CESIUM_BASE_URL } from "@/lib/cesium-config";
import { terraceDisplayName, type TerraceResult } from "@/components/terrace-finder";

export type CesiumFocus = { lng: number; lat: number; height?: number; key: number };

type Lighting = { darkness: number; warmth: number; sunlight: number };

/**
 * Luz según la banda solar: la malla fotorrealista de Google es textura
 * sin iluminar, así que de noche se quedaba como de día. Todo va dentro
 * de la GPU: exposición HDR, un único shader de brillo/saturación/sepia
 * (sustituye al filtro CSS y al velo con mix-blend, que obligaban al
 * compositor a repintar la pantalla entera en cada frame) y cielo/niebla
 * teñidos. Amanecer/atardecer cálidos anaranjados, noche oscura.
 */
function applyLighting(
  viewer: CesiumType.Viewer,
  Cesium: typeof CesiumType,
  stage: CesiumType.PostProcessStage | null,
  lighting: Lighting
) {
  const darkness = Math.max(0, Math.min(1, lighting.darkness));
  const warmth = Math.max(0, Math.min(1, lighting.warmth * 4));
  viewer.scene.postProcessStages.exposure = 1 - darkness * 0.3;
  if (stage) {
    // Equivale al antiguo filtro CSS: brightness/saturate/sepia.
    stage.uniforms.u_brightness = 1 - darkness * 0.62;
    stage.uniforms.u_saturation = 1 + warmth * 0.25 - darkness * 0.3;
    stage.uniforms.u_sepia = warmth * 0.38;
    stage.enabled = darkness > 0.02 || warmth > 0.02;
  }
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
  // De noche las sombras no se ven: apagarlas ahorra un pase entero.
  viewer.shadows = darkness < 0.6;
}

const LIGHTING_SHADER = `
uniform sampler2D colorTexture;
in vec2 v_textureCoordinates;
uniform float u_brightness;
uniform float u_saturation;
uniform float u_sepia;
void main() {
  vec4 color = texture(colorTexture, v_textureCoordinates);
  float luma = dot(color.rgb, vec3(0.2126, 0.7152, 0.0722));
  color.rgb = mix(vec3(luma), color.rgb, u_saturation);
  vec3 sepia = vec3(
    dot(color.rgb, vec3(0.393, 0.769, 0.189)),
    dot(color.rgb, vec3(0.349, 0.686, 0.168)),
    dot(color.rgb, vec3(0.272, 0.534, 0.131)));
  color.rgb = mix(color.rgb, sepia, u_sepia) * u_brightness;
  out_FragColor = color;
}`;

/** Punto de marcador nítido con borde blanco y sombra, como Google Maps. */
const dotImageCache = new Map<string, string>();
function dotImage(fill: string, ring: string): string {
  const key = fill + ring;
  const cached = dotImageCache.get(key);
  if (cached) return cached;
  const size = 96;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.beginPath();
  ctx.ellipse(size / 2, size / 2 + 7, 26, 24, 0, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(0,0,0,0.35)";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, 27, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, 21, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = ring;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(size / 2 - 7, size / 2 - 8, 6, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255,255,255,0.55)";
  ctx.fill();
  const url = canvas.toDataURL();
  dotImageCache.set(key, url);
  return url;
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
  const lightingStageRef = useRef<CesiumType.PostProcessStage | null>(null);
  const panCleanupRef = useRef<(() => void) | null>(null);
  const lastFocusKeyRef = useRef(-1);
  const markActiveRef = useRef<((ms?: number) => void) | null>(null);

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

        const mobile = window.innerWidth <= 760;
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
          // Bucle propio (abajo): render continuo mientras hay gesto,
          // inercia, vuelo o teselas cargando, y dormido en reposo para
          // no calentar el móvil (el calor baja los fps sostenidos).
          useDefaultRenderLoop: false,
          requestRenderMode: false,
          creditContainer: creditRef.current ?? undefined,
          // Globo terráqueo para poder alejar hasta ver la bola del
          // mundo; a ras de suelo manda la malla de Google y el globo
          // se apaga (ver modo por altura).
          baseLayer: Cesium.ImageryLayer.fromProviderAsync(
            Cesium.TileMapServiceImageryProvider.fromUrl(
              Cesium.buildModuleUrl("Assets/Textures/NaturalEarthII")
            ),
            {}
          )
        });
        viewerRef.current = viewer;

        // Calidad dinámica: en reposo nítido, durante el gesto ligero
        // (como Google Maps), con techo adaptativo según los fps reales.
        const idleScaleBase = Math.min(window.devicePixelRatio || 1, mobile ? 1.25 : 2);
        const movingScale = mobile ? 0.85 : 1.25;
        let idleScaleCeiling = idleScaleBase;
        let moving = false;
        let tileset: CesiumType.Cesium3DTileset | null = null;
        const idleSse = mobile ? 24 : 16;
        const movingSse = mobile ? 48 : 32;
        const applyQuality = () => {
          viewer.resolutionScale = moving ? Math.min(movingScale, idleScaleCeiling) : idleScaleCeiling;
          if (tileset) tileset.maximumScreenSpaceError = moving ? movingSse : idleSse;
        };
        viewer.resolutionScale = idleScaleCeiling;
        viewer.scene.globe.show = false;
        viewer.scene.globe.enableLighting = true;
        viewer.scene.skyAtmosphere.show = true;
        viewer.scene.fog.enabled = true;
        // Sombras baratas en móvil: sin suavizado PCF (carísimo) y
        // alcance corto; el aspecto apenas cambia a escala de calle.
        viewer.scene.shadowMap.softShadows = !mobile;
        viewer.scene.shadowMap.size = mobile ? 1024 : 2048;
        viewer.scene.shadowMap.maximumDistance = mobile ? 1500 : 2500;
        if (mobile) viewer.scene.postProcessStages.fxaa.enabled = false;
        // HDR + exposición + shader: oscurece la malla de noche (su
        // textura no responde a la luz de la escena).
        viewer.scene.highDynamicRange = true;
        const lightingStage = new Cesium.PostProcessStage({
          fragmentShader: LIGHTING_SHADER,
          uniforms: { u_brightness: 1, u_saturation: 1, u_sepia: 0 }
        });
        viewer.scene.postProcessStages.add(lightingStage);
        lightingStageRef.current = lightingStage;
        viewer.clock.shouldAnimate = false;
        viewer.clock.currentTime = Cesium.JulianDate.fromDate(propsRef.current.dateTime);
        applyLighting(viewer, Cesium, lightingStage, propsRef.current.lighting);
        // Movilidad tipo Google Maps: un dedo desplaza el mapa (paneo
        // propio), pinza propia con zoom proporcional a la distancia
        // entre dedos, dos dedos giran e inclinan, doble toque acerca.
        const controller = viewer.scene.screenSpaceCameraController;
        controller.minimumZoomDistance = 35;
        // Alejar hasta ver el globo completo (~25.000 km de altura).
        controller.maximumZoomDistance = 32000000;
        controller.enableCollisionDetection = true;
        controller.inertiaSpin = 0.85;
        controller.inertiaTranslate = 0.85;
        controller.inertiaZoom = 0.8;
        controller.maximumMovementRatio = 0.25;
        controller.zoomFactor = 6;
        controller.maximumTiltAngle = Cesium.Math.toRadians(82);
        controller.rotateEventTypes = [
          { eventType: Cesium.CameraEventType.LEFT_DRAG, modifier: Cesium.KeyboardEventModifier.CTRL },
          { eventType: Cesium.CameraEventType.RIGHT_DRAG, modifier: Cesium.KeyboardEventModifier.CTRL }
        ];
        controller.tiltEventTypes = [
          Cesium.CameraEventType.MIDDLE_DRAG,
          { eventType: Cesium.CameraEventType.LEFT_DRAG, modifier: Cesium.KeyboardEventModifier.CTRL }
        ];
        controller.zoomEventTypes = [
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

        // --- Bucle de render propio con sueño en reposo ---
        let activeUntil = performance.now() + 4000;
        let tilesLoading = true;
        let interacting = false;
        const markActive = (ms = 1500) => {
          activeUntil = Math.max(activeUntil, performance.now() + ms);
        };
        markActiveRef.current = markActive;
        let frame = 0;
        let lastRenderAt = 0;
        let frameMsEma = 16;
        let lastAdaptAt = performance.now();
        const loop = (now: number) => {
          frame = requestAnimationFrame(loop);
          if (disposed) return;
          if (!interacting && !tilesLoading && now > activeUntil) return;
          const dt = lastRenderAt ? now - lastRenderAt : 16;
          lastRenderAt = now;
          if (interacting && dt < 250) frameMsEma = frameMsEma * 0.9 + dt * 0.1;
          viewer.render();
          // Techo adaptativo: si el gesto va a tirones, baja la
          // resolución en reposo; si sobra, la recupera poco a poco.
          if (interacting && now - lastAdaptAt > 2000) {
            lastAdaptAt = now;
            if (frameMsEma > 26 && idleScaleCeiling > 0.9) {
              idleScaleCeiling = Math.max(0.9, idleScaleCeiling - 0.15);
              applyQuality();
            } else if (frameMsEma < 15 && idleScaleCeiling < idleScaleBase) {
              idleScaleCeiling = Math.min(idleScaleBase, idleScaleCeiling + 0.1);
              applyQuality();
            }
          }
        };
        frame = requestAnimationFrame(loop);
        const resizeObserver = new ResizeObserver(() => {
          viewer.resize();
          markActive(600);
        });
        if (containerRef.current) resizeObserver.observe(containerRef.current);

        // Modo por altura: globo a gran altura, malla a ras de suelo;
        // sombras y niebla solo donde se ven.
        let altitudeMode = "";
        const applyAltitudeMode = () => {
          const height = Cesium.Cartographic.fromCartesian(viewer.camera.positionWC).height;
          const mode = height > 300000 ? "globe" : height > 60000 ? "high" : "street";
          if (mode === altitudeMode) return;
          altitudeMode = mode;
          viewer.scene.globe.show = mode !== "street";
          if (tileset) tileset.show = mode !== "globe";
          viewer.scene.fog.enabled = mode === "street";
          if (mode !== "street") viewer.shadows = false;
          else applyLighting(viewer, Cesium, lightingStage, propsRef.current.lighting);
          markActive(1200);
        };
        let lastCameraCheck = 0;
        viewer.camera.changed.addEventListener(() => {
          markActive(900);
          const now = performance.now();
          if (now - lastCameraCheck > 150) {
            lastCameraCheck = now;
            applyAltitudeMode();
          }
        });
        viewer.camera.moveEnd.addEventListener(() => {
          if (disposed) return;
          applyAltitudeMode();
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

        // Gestos propios: paneo con un dedo anclado al suelo y pinza
        // con dos dedos (zoom proporcional, giro e inclinación), como
        // Google Maps. La pinza de Cesium acercaba muy poco por gesto.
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
        let pinch: {
          dist: number;
          angle: number;
          midY: number;
          anchor: CesiumType.Cartesian3 | null;
        } | null = null;
        let qualityTimer = 0;
        const setMoving = (value: boolean) => {
          if (value) {
            window.clearTimeout(qualityTimer);
            if (!moving) { moving = true; applyQuality(); }
          } else {
            window.clearTimeout(qualityTimer);
            qualityTimer = window.setTimeout(() => {
              moving = false;
              applyQuality();
              markActive(900);
            }, 280);
          }
        };
        const groundAt = (x: number, y: number) => {
          const rect = canvas.getBoundingClientRect();
          const pos = new Cesium.Cartesian2(x - rect.left, y - rect.top);
          return viewer.scene.pickPosition(pos) ?? viewer.camera.pickEllipsoid(pos) ?? null;
        };
        const stopInertia = () => { if (inertiaFrame) cancelAnimationFrame(inertiaFrame); inertiaFrame = 0; };
        const pinchState = () => {
          const [a, b] = [...activePointers.values()];
          return {
            dist: Math.hypot(a.x - b.x, a.y - b.y),
            angle: Math.atan2(b.y - a.y, b.x - a.x),
            midX: (a.x + b.x) / 2,
            midY: (a.y + b.y) / 2
          };
        };
        const onPointerDown = (event: PointerEvent) => {
          stopInertia();
          interacting = true;
          markActive();
          activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
          if (activePointers.size === 1 && event.button === 0 && !event.ctrlKey && !event.shiftKey) {
            downAt = performance.now();
            panAnchor = groundAt(event.clientX, event.clientY);
            panMoved = 0;
            lastShift = null;
            if (panAnchor) controller.enableInputs = false;
          } else if (activePointers.size === 2) {
            panAnchor = null;
            controller.enableInputs = false;
            const state = pinchState();
            pinch = { ...state, anchor: groundAt(state.midX, state.midY) };
            setMoving(true);
          } else {
            panAnchor = null;
            pinch = null;
            controller.enableInputs = true;
          }
        };
        const onPointerMove = (event: PointerEvent) => {
          if (!activePointers.has(event.pointerId)) return;
          const prev = activePointers.get(event.pointerId)!;
          activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
          markActive(700);
          if (pinch && activePointers.size === 2) {
            const state = pinchState();
            const ratio = state.dist / Math.max(1, pinch.dist);
            // Zoom proporcional a la pinza, amplificado como Google
            // Maps: separar los dedos al doble acerca mucho más que
            // antes; cerca del suelo el ancla mantiene la precisión.
            const anchor = pinch.anchor ?? groundAt(state.midX, state.midY);
            if (anchor && Math.abs(ratio - 1) > 0.001) {
              const offset = Cesium.Cartesian3.subtract(viewer.camera.position, anchor, new Cesium.Cartesian3());
              const distance = Cesium.Cartesian3.magnitude(offset);
              const target = Math.max(45, Math.min(32000000, distance / Math.pow(ratio, 1.7)));
              Cesium.Cartesian3.multiplyByScalar(offset, target / distance, offset);
              viewer.camera.position = Cesium.Cartesian3.add(anchor, offset, new Cesium.Cartesian3());
            }
            // Giro con dos dedos e inclinación al desplazarlos en vertical.
            let angleDelta = state.angle - pinch.angle;
            if (angleDelta > Math.PI) angleDelta -= Math.PI * 2;
            if (angleDelta < -Math.PI) angleDelta += Math.PI * 2;
            const heading = viewer.camera.heading - angleDelta;
            const pitch = Math.max(
              Cesium.Math.toRadians(-88),
              Math.min(Cesium.Math.toRadians(-12), viewer.camera.pitch + (state.midY - pinch.midY) * 0.004)
            );
            if (Math.abs(angleDelta) > 0.0005 || Math.abs(state.midY - pinch.midY) > 0.5) {
              viewer.camera.setView({
                destination: viewer.camera.position,
                orientation: { heading, pitch, roll: 0 }
              });
            }
            pinch = { ...state, anchor };
            return;
          }
          if (!panAnchor || activePointers.size !== 1) return;
          panMoved += Math.hypot(event.clientX - prev.x, event.clientY - prev.y);
          if (panMoved < 3) return;
          setMoving(true);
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
          if (activePointers.size < 2) pinch = null;
          if (activePointers.size === 0) {
            interacting = false;
            controller.enableInputs = true;
            setMoving(false);
            markActive(1200);
            // Doble toque: acercar al doble hacia el punto, como Google.
            const now = performance.now();
            if (panMoved < 8 && now - downAt < 300) {
              if (now - lastTapAt < 380 && Math.hypot(event.clientX - lastTapPos.x, event.clientY - lastTapPos.y) < 48) {
                const ground = groundAt(event.clientX, event.clientY);
                if (ground) {
                  const toGround = Cesium.Cartesian3.subtract(ground, viewer.camera.position, new Cesium.Cartesian3());
                  const distance = Cesium.Cartesian3.magnitude(toGround);
                  if (distance > 90) {
                    const step = Cesium.Cartesian3.multiplyByScalar(toGround, 0.62, new Cesium.Cartesian3());
                    viewer.camera.position = Cesium.Cartesian3.add(viewer.camera.position, step, new Cesium.Cartesian3());
                  }
                }
                lastTapAt = 0;
              } else {
                lastTapAt = now;
                lastTapPos = { x: event.clientX, y: event.clientY };
              }
            }
            // Inercia: sigue deslizando y frena, como Google Maps.
            if (panAnchor && lastShift && performance.now() - lastShiftAt < 90) {
              interacting = true;
              setMoving(true);
              let velocity = Cesium.Cartesian3.clone(lastShift);
              const glide = () => {
                velocity = Cesium.Cartesian3.multiplyByScalar(velocity, 0.92, velocity);
                if (Cesium.Cartesian3.magnitude(velocity) < 0.15 || disposed) {
                  inertiaFrame = 0;
                  interacting = false;
                  setMoving(false);
                  return;
                }
                viewer.camera.position = Cesium.Cartesian3.add(viewer.camera.position, velocity, new Cesium.Cartesian3());
                markActive(400);
                inertiaFrame = requestAnimationFrame(glide);
              };
              inertiaFrame = requestAnimationFrame(glide);
            }
            panAnchor = null;
            lastShift = null;
          }
        };
        const onWheel = () => { setMoving(true); markActive(900); window.setTimeout(() => setMoving(false), 350); };
        canvas.addEventListener("pointerdown", onPointerDown);
        canvas.addEventListener("pointermove", onPointerMove);
        canvas.addEventListener("pointerup", onPointerUp);
        canvas.addEventListener("pointercancel", onPointerUp);
        canvas.addEventListener("wheel", onWheel, { passive: true });
        panCleanupRef.current = () => {
          stopInertia();
          cancelAnimationFrame(frame);
          resizeObserver.disconnect();
          window.clearTimeout(qualityTimer);
          canvas.removeEventListener("pointerdown", onPointerDown);
          canvas.removeEventListener("pointermove", onPointerMove);
          canvas.removeEventListener("pointerup", onPointerUp);
          canvas.removeEventListener("pointercancel", onPointerUp);
          canvas.removeEventListener("wheel", onWheel);
        };

        // Malla fotorrealista de Google vía Cesium ion.
        tileset = await Cesium.createGooglePhotorealistic3DTileset();
        if (disposed) return;
        tileset.shadows = Cesium.ShadowMode.ENABLED;
        tileset.maximumScreenSpaceError = idleSse;
        tileset.dynamicScreenSpaceError = true;
        tileset.dynamicScreenSpaceErrorDensity = 0.00278;
        tileset.dynamicScreenSpaceErrorFactor = 4;
        // Saltar niveles de detalle: llega antes a la tesela buena sin
        // descargar todas las intermedias (clave al acercar/alejar).
        tileset.skipLevelOfDetail = true;
        tileset.baseScreenSpaceError = 1024;
        tileset.skipScreenSpaceErrorFactor = 16;
        tileset.skipLevels = 1;
        tileset.cullRequestsWhileMoving = true;
        tileset.foveatedScreenSpaceError = true;
        tileset.foveatedConeSize = 0.1;
        if (mobile) {
          // Caché contenida: menos presión de memoria en el móvil.
          tileset.cacheBytes = 268435456;
          tileset.maximumCacheOverflowBytes = 134217728;
        }
        tileset.loadProgress.addEventListener((pending: number, processing: number) => {
          tilesLoading = pending + processing > 0;
          if (tilesLoading) markActive(1200);
        });
        viewer.scene.primitives.add(tileset);
        applyAltitudeMode();
        markActive(3000);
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
    markActiveRef.current?.(900);
  }, [props.dateTime]);

  // Banda solar → luz de la escena (noche oscura, atardecer cálido).
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!viewer || !Cesium) return;
    applyLighting(viewer, Cesium, lightingStageRef.current, props.lighting);
    markActiveRef.current?.(700);
  }, [props.lighting]);

  // Búsqueda, ubicación o terraza elegida → vuelo de cámara.
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!viewer || !Cesium || props.focus.key === lastFocusKeyRef.current) return;
    lastFocusKeyRef.current = props.focus.key;
    markActiveRef.current?.(2400);
    // Búsqueda: altura mínima práctica (150 m) con el pin en cuadro;
    // ubicación/terraza: vista de barrio (520 m).
    const height = props.focus.height ?? 520;
    const latOffset = height < 300 ? 0.0012 : 0.0035;
    viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(props.focus.lng, props.focus.lat - latOffset, height),
      orientation: { heading: 0, pitch: Cesium.Math.toRadians(height < 300 ? -52 : -48), roll: 0 },
      duration: 1.4
    });
  }, [props.focus]);

  // Marcadores de terrazas + ubicación del teléfono + pin de búsqueda.
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!viewer || !Cesium) return;
    viewer.entities.removeAll();
    for (const result of props.terraces) {
      const selected = result.id === props.selectedTerraceId;
      const fill = result.exposure === "sun" ? "#f2b544" : result.exposure === "shade" ? "#5b8aa0" : "#c2a15c";
      const ring = result.exposure === "sun" ? "#b97e14" : result.exposure === "shade" ? "#375d6e" : "#8a6d2f";
      viewer.entities.add({
        id: `terrace:${result.id}`,
        name: terraceDisplayName(result),
        // Anclado a la malla (2 m sobre el suelo): a 28 m el marcador
        // flotaba y se desplazaba por parallax al mover la cámara.
        position: Cesium.Cartesian3.fromDegrees(result.longitude, result.latitude, 2),
        billboard: {
          image: dotImage(fill, ring),
          width: selected ? 34 : 26,
          height: selected ? 34 : 26,
          heightReference: Cesium.HeightReference.RELATIVE_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY
        }
      });
    }
    if (props.userLocation) {
      // Punto fijo en sus coordenadas reales, estilo Google Maps:
      // azul con borde blanco y sombra, pegado al suelo de la malla.
      const accuracy = Math.max(10, Math.min(120, props.userLocation.accuracy ?? 15));
      viewer.entities.add({
        id: "user-location-halo",
        position: Cesium.Cartesian3.fromDegrees(props.userLocation.lng, props.userLocation.lat, 0),
        ellipse: {
          semiMajorAxis: accuracy,
          semiMinorAxis: accuracy,
          height: 0,
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
          material: Cesium.Color.fromCssColorString("#1a73e8").withAlpha(0.16),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString("#1a73e8").withAlpha(0.45),
          outlineWidth: 1.5
        }
      });
      viewer.entities.add({
        id: "user-location",
        position: Cesium.Cartesian3.fromDegrees(props.userLocation.lng, props.userLocation.lat, 1),
        billboard: {
          image: dotImage("#1a73e8", "#1557b0"),
          width: 30,
          height: 30,
          heightReference: Cesium.HeightReference.RELATIVE_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY
        }
      });
    }
    if (props.searchPin) {
      // Pin rojo estilo Google Maps, punta en las coordenadas exactas,
      // con sombra suave y centro oscuro; SVG nítido a cualquier zoom.
      const pinSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="102" height="132" viewBox="0 0 34 44"><ellipse cx="17" cy="42.4" rx="6.5" ry="1.6" fill="rgba(0,0,0,0.35)"/><path d="M17 43S3 29.6 3 17.2C3 8.9 9.3 2 17 2s14 6.9 14 15.2C31 29.6 17 43 17 43Z" fill="#ea4335" stroke="#b31412" stroke-width="1.5"/><circle cx="17" cy="17" r="6" fill="#7a0c0a"/></svg>';
      viewer.entities.add({
        id: "search-pin",
        name: props.searchPin.name,
        position: Cesium.Cartesian3.fromDegrees(props.searchPin.lng, props.searchPin.lat, 1),
        billboard: {
          image: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(pinSvg),
          width: 36,
          height: 47,
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
          heightReference: Cesium.HeightReference.RELATIVE_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY
        }
      });
    }
    markActiveRef.current?.(700);
  }, [props.terraces, props.selectedTerraceId, props.userLocation, props.searchPin]);

  return (
    <div className="cesium-view" role="application" aria-label="Mapa fotorrealista 3D de Google vía Cesium">
      <div ref={containerRef} className="cesium-canvas" />
      <div ref={creditRef} className="cesium-credit" />
    </div>
  );
}
