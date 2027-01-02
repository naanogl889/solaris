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
 * Fluidez tipo Google Maps (Fase 0.4.7): gestos matemáticos 1:1 sin
 * pick de GPU (lib/cesium-gestures), calidad constante (cambiar la
 * resolución al tocar redimensionaba el canvas y daba un tirón), luz
 * día/noche en shader de postproceso, bucle de render que se duerme en
 * reposo y alejamiento hasta ver el globo. Fase 0.4.12 (tirones en
 * el iPhone de Javier): sin HDR
 * ni MSAA, resolución 1, brújula imperativa sin re-render React por
 * frame, y teselas progresivas sin saltar niveles ni cancelar
 * peticiones al mover (eso era el popping al parar). La 0.4.12
 * apagó además las sombras dinámicas en móvil y eso rompió la
 * función principal (las sombras dejaron de moverse al cambiar la
 * hora, Javier 2027-01-02): vuelven activas pero baratas
 * (lib/cesium-shadows).
 */
import { useEffect, useRef, useState } from "react";
import type * as CesiumType from "cesium";
import { CESIUM_BASE_URL } from "@/lib/cesium-config";
import { cesiumShadowSettings, shadowsVisibleAtDarkness } from "@/lib/cesium-shadows";
import { attachCesiumGestures } from "@/lib/cesium-gestures";
import { terraceDisplayName, type TerraceResult } from "@/components/terrace-finder";

export type CesiumFocus = { lng: number; lat: number; height?: number | "keep"; key: number };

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
  lighting: Lighting,
  shadowsOn = true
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
  // Sombras dinámicas siempre de día, también en móvil: son la
  // función principal y deben seguir al reloj (hora/fecha). De
  // noche no se ven y apagarlas ahorra un pase entero. El coste en
  // móvil se contiene con el shadow map barato de cesium-shadows,
  // no apagándolas (eso las dejó fijas, regresión 0.4.12).
  viewer.shadows = shadowsOn && shadowsVisibleAtDarkness(darkness);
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
  /** Interruptor «Sombras» de capas: también manda en Cesium. */
  showShadows: boolean;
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
  const gestureHandleRef = useRef<{ resetNorth: () => void; zoomBy: (factor: number) => void } | null>(null);
  // Brújula imperativa: actualizarla con setState en cada cambio de
  // cámara re-renderizaba React en cada frame al girar (tirones).
  const compassRef = useRef<HTMLButtonElement | null>(null);
  const compassNeedleRef = useRef<SVGSVGElement | null>(null);
  const lastFocusKeyRef = useRef(-1);
  const markActiveRef = useRef<((ms?: number) => void) | null>(null);
  // Altura real de la malla bajo la ubicación, muestreada una vez por
  // coordenada (ver marcador de ubicación): sin ella el punto azul
  // quedaba pegado al elipsoide, bajo la casa/calle, y se desplazaba
  // por parallax al mover el mapa (Javier, 2027-01-02).
  const locationSurfaceHeightRef = useRef(new Map<string, number>());
  const [viewerReady, setViewerReady] = useState(false);

  // Arranque único del visor.
  useEffect(() => {
    let disposed = false;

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
          contextOptions: {
            // MSAA a pantalla completa es carísimo en la GPU del
            // iPhone; sin él y a resolución 1 el mapa va fluido.
            webgl: { antialias: !mobile, powerPreference: "high-performance" }
          },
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
        viewer.scene.canvas.tabIndex = 0;
        viewer.scene.canvas.setAttribute("aria-label", "Mapa fotorrealista. Flechas para mover, + y − para zoom, 0 para volver al norte.");

        // Calidad CONSTANTE (Fase 0.4.7): la "dinámica" anterior cambiaba
        // resolutionScale y el detalle de teselas al empezar y acabar cada
        // gesto; redimensionar el canvas y recargar teselas en cada toque
        // se sentía como un tirón. Google Maps no cambia de resolución.
        let tileset: CesiumType.Cesium3DTileset | null = null;
        // Móvil a resolución CSS 1 (antes 1,25 = +56 % píxeles por
        // frame). Google Maps prioriza fluidez sobre nitidez retina.
        viewer.resolutionScale = Math.min(window.devicePixelRatio || 1, mobile ? 1 : 2);
        if (mobile) viewer.scene.msaaSamples = 1;
        viewer.scene.globe.show = false;
        viewer.scene.globe.enableLighting = true;
        viewer.scene.skyAtmosphere.show = true;
        viewer.scene.fog.enabled = true;
        // Sombras baratas en móvil: sin suavizado PCF (carísimo) y
        // alcance corto; el aspecto apenas cambia a escala de calle.
        const shadowSettings = cesiumShadowSettings(mobile);
        viewer.scene.shadowMap.softShadows = shadowSettings.softShadows;
        viewer.scene.shadowMap.size = shadowSettings.size;
        viewer.scene.shadowMap.maximumDistance = shadowSettings.maximumDistance;
        if (mobile) viewer.scene.postProcessStages.fxaa.enabled = false;
        // HDR + exposición + shader: oscurece la malla de noche (su
        // textura no responde a la luz de la escena).
        // HDR exige render targets de 16 bits y un pase extra; en
        // móvil el shader de luz hace el mismo trabajo sin HDR.
        viewer.scene.highDynamicRange = !mobile;
        const lightingStage = new Cesium.PostProcessStage({
          fragmentShader: LIGHTING_SHADER,
          uniforms: { u_brightness: 1, u_saturation: 1, u_sepia: 0 }
        });
        viewer.scene.postProcessStages.add(lightingStage);
        lightingStageRef.current = lightingStage;
        viewer.clock.shouldAnimate = false;
        viewer.clock.currentTime = Cesium.JulianDate.fromDate(propsRef.current.dateTime);
        applyLighting(viewer, Cesium, lightingStage, propsRef.current.lighting, propsRef.current.showShadows);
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
        // Todo el gesto lo lleva lib/cesium-gestures (táctil, rueda al
        // cursor, botón derecho girar/inclinar, teclado): los controles
        // nativos peleaban con él (rueda a saltos, vuelo sin interrumpir).
        controller.rotateEventTypes = [];
        controller.tiltEventTypes = [];
        controller.zoomEventTypes = [];
        controller.lookEventTypes = [];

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
        const loop = (now: number) => {
          frame = requestAnimationFrame(loop);
          if (disposed) return;
          if (!interacting && !tilesLoading && now > activeUntil) return;
          viewer.render();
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
          else applyLighting(viewer, Cesium, lightingStage, propsRef.current.lighting, propsRef.current.showShadows);
          markActive(1200);
        };
        let lastCameraCheck = 0;
        let lastHeadingShown = 0;
        viewer.camera.changed.addEventListener(() => {
          markActive(900);
          const heading = Cesium.Math.toDegrees(viewer.camera.heading);
          if (Math.abs(heading - lastHeadingShown) > 0.5) {
            lastHeadingShown = heading;
            const compass = compassRef.current;
            if (compass) {
              const turned = Math.abs(((heading + 180) % 360) - 180) > 2;
              compass.style.display = turned ? "" : "none";
              if (compassNeedleRef.current) {
                compassNeedleRef.current.style.transform = `rotate(${-heading}deg)`;
              }
            }
          }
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

        // Toque limpio desde lib/cesium-gestures (diferido: el doble
        // toque ya no selecciona punto). Tolerancia de pick amplia
        // para marcadores pequeños, como Google Maps.
        const detachGestures = attachCesiumGestures(Cesium, viewer, {
          onInteractionChange: (active) => {
            interacting = active;
            markActive(active ? 1500 : 900);
          },
          onTap: (clientX, clientY) => {
            const rect = viewer.scene.canvas.getBoundingClientRect();
            const position = new Cesium.Cartesian2(clientX - rect.left, clientY - rect.top);
            const picked = viewer.scene.pick(position, 28, 28);
            const entityId = (picked as { id?: { id?: string } } | undefined)?.id?.id;
            if (entityId === "search-pin") { propsRef.current.onSearchPinTap(); return; }
            if (entityId?.startsWith("terrace:")) {
              const result = propsRef.current.terraces.find((item) => item.id === entityId.slice(8));
              if (result) { propsRef.current.onTerraceTap(result); return; }
            }
            if (entityId === "user-location" || entityId === "user-location-halo") return;
            const point = viewer.scene.pickPosition(position);
            if (point) {
              const carto = Cesium.Cartographic.fromCartesian(point);
              propsRef.current.onSelectPoint({
                lng: Cesium.Math.toDegrees(carto.longitude),
                lat: Cesium.Math.toDegrees(carto.latitude)
              });
            }
          }
        });
        gestureHandleRef.current = detachGestures;
        panCleanupRef.current = () => {
          detachGestures.detach();
          cancelAnimationFrame(frame);
          resizeObserver.disconnect();
        };

        // Malla fotorrealista de Google vía Cesium ion.
        tileset = await Cesium.createGooglePhotorealistic3DTileset();
        if (disposed) return;
        // La malla proyecta y recibe sombras dinámicas también en
        // móvil (si no, no se mueven al cambiar la hora).
        tileset.shadows = Cesium.ShadowMode.ENABLED;
        // El presupuesto ahorrado en HDR/resolución se gasta
        // en detalle: SSE 20 en vez de 32 (antes la malla se veía
        // tosca y el detalle saltaba de golpe al parar).
        tileset.maximumScreenSpaceError = mobile ? 20 : 16;
        tileset.dynamicScreenSpaceError = false;
        // Sin saltar niveles: skipLevelOfDetail + cullRequestsWhileMoving
        // hacían que al mover no cargara nada y al parar apareciera
        // todo de golpe (el popping del vídeo de Javier). Ahora el
        // detalle entra progresivo también en movimiento, como Google.
        tileset.skipLevelOfDetail = false;
        tileset.cullRequestsWhileMoving = false;
        // (Sin skip, los ancestros ya se cargan siempre: detalle
        // progresivo en vez de salto.)
        // Foveado: detalle completo en el centro, menos en la
        // periferia; ahorra teselas sin que se note al mirar.
        tileset.foveatedScreenSpaceError = mobile;
        if (mobile) {
          // Caché amplia: con 256 MB las teselas se expulsaban y
          // había que recargarlas al volver (más popping).
          tileset.cacheBytes = 536870912;
          tileset.maximumCacheOverflowBytes = 268435456;
        }
        tileset.loadProgress.addEventListener((pending: number, processing: number) => {
          tilesLoading = pending + processing > 0;
          if (tilesLoading) markActive(1200);
        });
        viewer.scene.primitives.add(tileset);
        applyAltitudeMode();
        markActive(3000);
        // Los marcadores pueden haberse fijado antes de que Cesium
        // cargara: al estar listo se sincronizan de nuevo.
        if (!disposed) setViewerReady(true);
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
    applyLighting(viewer, Cesium, lightingStageRef.current, props.lighting, props.showShadows);
    markActiveRef.current?.(700);
  }, [props.lighting, props.showShadows]);

  // Búsqueda, ubicación o terraza elegida → vuelo de cámara.
  useEffect(() => {
    const viewer = viewerRef.current;
    const Cesium = cesiumRef.current;
    if (!viewer || !Cesium || props.focus.key === lastFocusKeyRef.current) return;
    lastFocusKeyRef.current = props.focus.key;
    markActiveRef.current?.(2400);
    // Búsqueda: altura mínima práctica (150 m) con el pin en cuadro;
    // ubicación/terraza: vista de barrio (520 m).
    // "keep" (ubicación/terraza): conserva zoom y orientación actuales
    // acotados, como Google Maps; búsqueda va a máximo zoom y norte.
    const currentHeight = Cesium.Cartographic.fromCartesian(viewer.camera.positionWC).height;
    const keep = props.focus.height === "keep";
    const height: number = keep
      ? Math.max(280, Math.min(900, currentHeight))
      : typeof props.focus.height === "number" ? props.focus.height : 520;
    const latOffset = height < 300 ? 0.0012 : 0.0035;
    viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(props.focus.lng, props.focus.lat - latOffset, height),
      orientation: {
        heading: keep ? viewer.camera.heading : 0,
        pitch: keep ? viewer.camera.pitch : Cesium.Math.toRadians(height < 300 ? -52 : -48),
        roll: 0
      },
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
      // azul con borde blanco y sombra, pegado a la superficie de la
      // malla. OJO: RELATIVE_TO_GROUND pega al elipsoide/terreno del
      // globo, NO a la malla fotorrealista de Google: el punto
      // quedaba bajo la casa/calle real (10-20 m por debajo) y, con
      // el depth test desactivado, se veía a través de los edificios
      // desplazándose por parallax al panear/girar/inclinar, como si
      // no estuviera fijo (Javier, 2027-01-02). La altura de la
      // superficie se muestrea una vez por coordenada con
      // clampToHeightMostDetailed y el marcador va en posición
      // absoluta a esa altura: anclado al punto exacto, coste cero
      // por frame.
      // Radio acotado y discreto: con la precisión real (60 m+) la
      // elipse tapaba varias casas como una mancha azul enorme.
      const { lng, lat } = props.userLocation;
      const accuracy = Math.max(8, Math.min(22, props.userLocation.accuracy ?? 15));
      const key = `${lng.toFixed(6)},${lat.toFixed(6)}`;
      const surfaceHeight = locationSurfaceHeightRef.current.get(key);
      const baseHeight = surfaceHeight ?? 0;
      viewer.entities.add({
        id: "user-location-halo",
        position: Cesium.Cartesian3.fromDegrees(lng, lat, baseHeight + 0.15),
        ellipse: {
          semiMajorAxis: accuracy,
          semiMinorAxis: accuracy,
          height: baseHeight + 0.15,
          heightReference: Cesium.HeightReference.NONE,
          material: Cesium.Color.fromCssColorString("#1a73e8").withAlpha(0.1),
          outline: true,
          outlineColor: Cesium.Color.fromCssColorString("#1a73e8").withAlpha(0.35),
          outlineWidth: 1.5
        }
      });
      viewer.entities.add({
        id: "user-location",
        position: Cesium.Cartesian3.fromDegrees(lng, lat, baseHeight + 0.2),
        billboard: {
          image: dotImage("#1a73e8", "#1557b0"),
          width: 30,
          height: 30,
          heightReference: Cesium.HeightReference.NONE,
          disableDepthTestDistance: Number.POSITIVE_INFINITY
        }
      });
      if (surfaceHeight === undefined && viewer.scene.clampToHeightSupported) {
        // Muestreo único (con reintentos mientras las teselas de la
        // zona aún cargan: si la malla no está, el clamp devuelve el
        // elipsoide, altura ~0). No se cancela si el efecto se
        // repite por terrazas: se valida contra la ubicación actual
        // antes de aplicar, y el resultado queda en caché.
        const sample = async (attempt: number): Promise<void> => {
          if (viewer.isDestroyed()) return;
          try {
            const [clamped] = await viewer.scene.clampToHeightMostDetailed([
              Cesium.Cartesian3.fromDegrees(lng, lat, 0)
            ]);
            if (viewer.isDestroyed() || !clamped) return;
            const height = Cesium.Cartographic.fromCartesian(clamped).height;
            if (!Number.isFinite(height) || height < -50 || height > 1000) return;
            if (Math.abs(height) < 0.5 && attempt < 6) {
              window.setTimeout(() => void sample(attempt + 1), 1500);
              return;
            }
            locationSurfaceHeightRef.current.set(key, height);
            const current = propsRef.current.userLocation;
            if (!current || `${current.lng.toFixed(6)},${current.lat.toFixed(6)}` !== key) return;
            const dot = viewer.entities.getById("user-location");
            if (dot) {
              dot.position = new Cesium.ConstantPositionProperty(
                Cesium.Cartesian3.fromDegrees(lng, lat, height + 0.2)
              );
            }
            const halo = viewer.entities.getById("user-location-halo");
            if (halo?.ellipse) {
              halo.position = new Cesium.ConstantPositionProperty(
                Cesium.Cartesian3.fromDegrees(lng, lat, height + 0.15)
              );
              halo.ellipse.height = new Cesium.ConstantProperty(height + 0.15);
            }
            markActiveRef.current?.(700);
          } catch {
            if (attempt < 6 && !viewer.isDestroyed()) {
              window.setTimeout(() => void sample(attempt + 1), 1500);
            }
          }
        };
        void sample(0);
      }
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
  }, [props.terraces, props.selectedTerraceId, props.userLocation, props.searchPin, viewerReady]);

  return (
    <div className="cesium-view" role="application" aria-label="Mapa fotorrealista 3D de Google vía Cesium">
      <div ref={containerRef} className="cesium-canvas" />
      <button ref={compassRef} type="button" className="cesium-compass glass-panel"
        aria-label="Volver al norte" title="Volver al norte" style={{ display: "none" }}
        onClick={() => gestureHandleRef.current?.resetNorth()}>
        <svg ref={compassNeedleRef} width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 2 L15 12 L12 10 L9 12 Z" fill="#ea4335" />
          <path d="M12 22 L9 12 L12 14 L15 12 Z" fill="#9aa0a6" />
        </svg>
      </button>
      <div className="cesium-zoom-buttons glass-panel" aria-label="Zoom">
        <button type="button" aria-label="Acercar" onClick={() => gestureHandleRef.current?.zoomBy(0.5)}>+</button>
        <button type="button" aria-label="Alejar" onClick={() => gestureHandleRef.current?.zoomBy(2)}>−</button>
      </div>
      <div ref={creditRef} className="cesium-credit" />
    </div>
  );
}
