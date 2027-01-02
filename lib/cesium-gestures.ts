/**
 * Gestos táctiles tipo Google Maps para la vista Cesium (Fase 0.4.7).
 *
 * Por qué existe: el paneo anterior hacía scene.pickPosition() en cada
 * pointermove. Eso obliga a renderizar la escena de picking y leer la GPU
 * (readback) por evento: en el móvil es un tirón por dedo, y como anclaba
 * en tejados/paredes según lo que hubiera bajo el dedo, el mapa saltaba.
 * Medido en harness: error de ancla medio 14 px con saltos de 11,7 px, y
 * la pinza (ratio^1,7 mezclada con giro e inclinación en cada evento)
 * acercaba ×7 separando los dedos ×3,1 y derivaba 7 px del centro.
 *
 * Este motor es matemático y absoluto, como Google Maps:
 * - Un dedo: el punto del suelo bajo el dedo sigue al dedo 1:1. El ancla
 *   vive en un plano tangente al elipsoide y cada movimiento intersecta el
 *   rayo del dedo con ese plano (sin tocar la GPU). Al ser absoluto
 *   (ancla contra dedo, no incrementos), da igual la frecuencia de
 *   eventos: no acumula deriva ni lag.
 * - Dos dedos (Fase 0.4.9): modelo Google Maps simultáneo, sin
 *   clasificación ni bloqueo de modo (el bloqueo de la 0.4.8 se sentía
 *   distinto: en un gesto combinado ganaba un modo y los demás se
 *   perdían, y no se podía pasar de inclinar a pinzar sin soltar).
 *   Cada frame se descompone el movimiento de los dedos en zoom
 *   (distancia entre dedos, 1:1), giro (ángulo entre dedos, 1:1),
 *   inclinación (desplazamiento vertical conjunto de ambos dedos,
 *   arriba 3D y abajo cenital) y paneo (punto medio), y todo se aplica
 *   a la vez, proporcional, orbitando sobre el ancla: ningún
 *   componente mete zoom, giro o deriva más allá de lo que piden los
 *   dedos. Solo hay un filtrado suave del ruido: los deltas diminutos
 *   se acumulan hasta superar un umbral mínimo, sin perder recorrido.
 *   Al soltar con velocidad, la inercia continúa zoom/giro/
 *   inclinación/paneo con frenado exponencial, como Google Maps.
 * - Inclinación con el punto fijo (Fase 0.4.11): el ancla de dos
 *   dedos es el punto de la malla visible bajo el punto medio entre
 *   dedos (tejado incluido), no el del elipsoide a altura 0. Orbitar
 *   sobre el elipsoide dejaba el ancla matemática fija pero la casa
 *   se desplazaba por parallax (medido: tejado a 15 m, 16 px a 500 m
 *   de distancia y 61 px a 150 m al inclinar de −48° a −16°). Un
 *   único pickPosition al empezar el gesto (nunca por movimiento)
 *   ancla en la superficie real y el punto entre dedos no se mueve:
 *   la componente vertical conjunta es solo inclinación, cero paneo.
 * - Inercia por velocidad real (px/s) con frenado exponencial por
 *   tiempo, no por frame: igual a 60 que a 120 Hz.
 * - Doble toque y toque con dos dedos: zoom animado suave, sin salto.
 * - A gran altura, arrastrar gira el globo (rotación sobre el centro de
 *   la Tierra) en vez de trasladar la cámara.
 */
import type * as CesiumType from "cesium";

type CesiumNS = typeof CesiumType;

export type CesiumGestureOptions = {
  /** true mientras hay dedo, inercia o animación de zoom en curso. */
  onInteractionChange?: (active: boolean) => void;
  /** Toque limpio (sin arrastre ni doble toque) o pulsación larga. */
  onTap?: (x: number, y: number, longPress: boolean) => void;
};

export type CesiumGestureHandle = {
  detach: () => void;
  /** Brújula: vuelve al norte orbitando sobre el centro, como Google. */
  resetNorth: () => void;
  /** Botones +/− de escritorio: zoom animado sobre el centro. */
  zoomBy: (factor: number) => void;
};

const MIN_DISTANCE = 40; // m al ancla: máximo acercamiento útil
const MAX_DISTANCE = 32_000_000; // ver la bola del mundo entera
const GLOBE_HEIGHT = 150_000; // por encima, arrastrar gira el globo
// Gesto de dos dedos simultáneo (Fase 0.4.9): sin umbrales de modo.
// Solo deadband mínima contra el ruido del sensor, con acumulación:
// lo que no supera el umbral en un frame se suma al siguiente, así el
// recorrido no se pierde y el movimiento lento sigue siendo 1:1.
const DEADBAND_LOG_ZOOM = 0.0012;
const DEADBAND_ANGLE = 0.0012; // rad
const DEADBAND_TILT_PX = 0.4;
const TILT_PER_PX = 0.0048; // rad/px (~0,28°/px, como Google Maps)
const PITCH_MIN = -88; // grados: casi cenital
const PITCH_MAX = -16; // grados: inclinado 3D sin meterse en el horizonte

export function attachCesiumGestures(
  Cesium: CesiumNS,
  viewer: CesiumType.Viewer,
  options: CesiumGestureOptions = {}
): CesiumGestureHandle {
  const canvas = viewer.scene.canvas;
  const camera = viewer.camera;
  const pointers = new Map<number, { x: number; y: number }>();

  let disposed = false;
  let interacting = false;
  const setInteracting = (value: boolean) => {
    if (interacting === value) return;
    interacting = value;
    options.onInteractionChange?.(value);
  };

  // --- Geometría del ancla (plano tangente, sin pick de GPU) ---
  type Anchor = { point: CesiumType.Cartesian3; normal: CesiumType.Cartesian3 };
  const anchorAt = (x: number, y: number): Anchor | null => {
    const rect = canvas.getBoundingClientRect();
    const pos = new Cesium.Cartesian2(x - rect.left, y - rect.top);
    const point =
      camera.pickEllipsoid(pos) ??
      camera.pickEllipsoid(
        new Cesium.Cartesian2(rect.width / 2, rect.height / 2)
      );
    if (!point) return null;
    return {
      point,
      normal: Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(
        point,
        new Cesium.Cartesian3()
      )
    };
  };
  /**
   * Ancla en la superficie visible bajo (x, y): el punto de la malla
   * que el usuario tiene entre los dedos, tejado incluido. Orbitar
   * sobre el elipsoide (altura 0) dejaba ese punto fijo solo en el
   * papel: la casa se desplazaba por parallax al inclinar. Un único
   * pickPosition al empezar el gesto de dos dedos (nunca por
   * movimiento, que era el tirón de la Fase 0.4.7); si no hay malla
   * fiable bajo el punto (cielo, globo, fondo lejano), elipsoide.
   * Devuelve también dónde queda el ancla en pantalla: si el rayo
   * apunta al cielo y se ancla en el centro, el ancla en pantalla es
   * el centro, no el punto medio (si no, el primer frame saltaría).
   */
  const anchorAtSurface = (
    x: number,
    y: number
  ): { anchor: Anchor; screen: { x: number; y: number } } | null => {
    const rect = canvas.getBoundingClientRect();
    const pos = new Cesium.Cartesian2(x - rect.left, y - rect.top);
    const ellipsoidPoint = camera.pickEllipsoid(pos);
    if (cameraHeight() <= GLOBE_HEIGHT && viewer.scene.pickPositionSupported) {
      let surface: CesiumType.Cartesian3 | undefined;
      try {
        surface = viewer.scene.pickPosition(pos);
      } catch {
        surface = undefined;
      }
      if (surface && Cesium.Cartesian3.magnitude(surface) > 0) {
        const dist = Cesium.Cartesian3.distance(camera.positionWC, surface);
        const height = Cesium.Cartographic.fromCartesian(surface).height;
        const ellipsoidDist = ellipsoidPoint
          ? Cesium.Cartesian3.distance(camera.positionWC, ellipsoidPoint)
          : null;
        // Fondo lejano tras el cielo no es el punto entre dedos.
        const plausible =
          dist >= MIN_DISTANCE * 0.5 &&
          height > -100 &&
          height < 2000 &&
          (ellipsoidDist === null || dist <= ellipsoidDist * 1.25 + 50);
        if (plausible) {
          return {
            anchor: {
              point: surface,
              normal: Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(
                surface,
                new Cesium.Cartesian3()
              )
            },
            screen: { x, y }
          };
        }
      }
    }
    if (ellipsoidPoint) {
      return {
        anchor: {
          point: ellipsoidPoint,
          normal: Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(
            ellipsoidPoint,
            new Cesium.Cartesian3()
          )
        },
        screen: { x, y }
      };
    }
    const center = {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2
    };
    const anchor = anchorAt(center.x, center.y);
    return anchor ? { anchor, screen: center } : null;
  };
  /** Mueve la cámara para que el ancla quede exactamente bajo (x, y). */
  const shiftAnchorTo = (anchor: Anchor, x: number, y: number): boolean => {
    const rect = canvas.getBoundingClientRect();
    const ray = camera.getPickRay(
      new Cesium.Cartesian2(x - rect.left, y - rect.top)
    );
    if (!ray) return false;
    const denom = Cesium.Cartesian3.dot(ray.direction, anchor.normal);
    // Rayo casi rasante: no fiarse. El margen es estrecho porque al
    // inclinar con el ancla alta en pantalla el rayo a su píxel va
    // poco inclinado y la corrección debe seguir aplicándose para
    // que el punto entre dedos no se desplace; la guardia de
    // magnitud de abajo protege de desplazamientos absurdos.
    if (denom > -0.008) return false;
    const toAnchor = Cesium.Cartesian3.subtract(
      anchor.point,
      ray.origin,
      new Cesium.Cartesian3()
    );
    const t = Cesium.Cartesian3.dot(toAnchor, anchor.normal) / denom;
    if (t <= 0) return false;
    const hit = Cesium.Cartesian3.add(
      ray.origin,
      Cesium.Cartesian3.multiplyByScalar(ray.direction, t, new Cesium.Cartesian3()),
      new Cesium.Cartesian3()
    );
    const shift = Cesium.Cartesian3.subtract(
      anchor.point,
      hit,
      new Cesium.Cartesian3()
    );
    // Guardia: un desplazamiento absurdo (horizonte) no debe teletransportar.
    const height = Cesium.Cartographic.fromCartesian(camera.positionWC).height;
    if (Cesium.Cartesian3.magnitude(shift) > Math.max(2_000, height * 3)) {
      return false;
    }
    camera.position = Cesium.Cartesian3.add(
      camera.position,
      shift,
      new Cesium.Cartesian3()
    );
    return true;
  };
  /** Arrastrar el globo: rota cámara y orientación sobre el centro terrestre. */
  const rotateGlobeTo = (anchor: Anchor, x: number, y: number): boolean => {
    const rect = canvas.getBoundingClientRect();
    const current = camera.pickEllipsoid(
      new Cesium.Cartesian2(x - rect.left, y - rect.top)
    );
    if (!current) return false;
    const from = Cesium.Cartesian3.normalize(current, new Cesium.Cartesian3());
    const to = Cesium.Cartesian3.normalize(anchor.point, new Cesium.Cartesian3());
    const axis = Cesium.Cartesian3.cross(from, to, new Cesium.Cartesian3());
    const sin = Cesium.Cartesian3.magnitude(axis);
    if (sin < 1e-9) return true;
    Cesium.Cartesian3.divideByScalar(axis, sin, axis);
    const angle = Math.asin(Math.min(1, sin));
    const rotation = Cesium.Matrix3.fromQuaternion(
      Cesium.Quaternion.fromAxisAngle(axis, angle)
    );
    camera.position = Cesium.Matrix3.multiplyByVector(
      rotation,
      camera.position,
      new Cesium.Cartesian3()
    );
    camera.direction = Cesium.Matrix3.multiplyByVector(
      rotation,
      camera.direction,
      new Cesium.Cartesian3()
    );
    camera.up = Cesium.Matrix3.multiplyByVector(
      rotation,
      camera.up,
      new Cesium.Cartesian3()
    );
    camera.right = Cesium.Cartesian3.cross(
      camera.direction,
      camera.up,
      new Cesium.Cartesian3()
    );
    Cesium.Cartesian3.normalize(camera.right, camera.right);
    return true;
  };
  const cameraHeight = () =>
    Cesium.Cartographic.fromCartesian(camera.positionWC).height;

  // --- Estado del gesto ---
  let pan: {
    anchor: Anchor;
    globe: boolean;
    startX: number;
    startY: number;
    startAt: number;
    moved: number;
    samples: { t: number; x: number; y: number }[];
  } | null = null;
  type PinchState = {
    anchor: Anchor;
    /** Dónde está el ancla en pantalla: sigue al punto medio en paneo,
     *  pero la parte vertical que se convierte en inclinación no lo
     *  mueve (si no, inclinar también panearía). */
    anchorScreen: { x: number; y: number };
    prevA: { x: number; y: number };
    prevB: { x: number; y: number };
    prevDist: number;
    prevAngle: number;
    heading: number;
    pitch: number;
    mid0: { x: number; y: number };
    dist0: number;
    startAt: number;
    lastFrameAt: number;
    // Deadband con acumulación (recorrido no perdido).
    accLogZoom: number;
    accAngle: number;
    accTiltPx: number;
    // Velocidades al soltar, para la inercia de dos dedos.
    vel: { panX: number; panY: number; heading: number; pitch: number; logDist: number };
  };
  let pinch: PinchState | null = null;
  /** Pinza recién soltada a la espera del segundo dedo (inercia/tap). */
  let pendingPinchRelease: { at: number; state: PinchState } | null = null;
  let lastTapAt = 0;
  let lastTapPos = { x: 0, y: 0 };
  let animFrame = 0;
  // Toque diferido: si llega un segundo toque es doble toque (zoom) y
  // no debe seleccionar punto ni abrir panel, como en Google Maps.
  let tapTimer = 0;
  let longPressTimer = 0;
  let longPressFired = false;
  // Doble toque + arrastrar vertical: zoom a una mano de Google Maps.
  let oneHandZoom: { anchor: Anchor; startY: number; startDist: number; active: boolean } | null = null;
  // Arrastrar con botón derecho o Ctrl: girar/inclinar (escritorio).
  let orbitDrag: { anchor: Anchor; heading: number; pitch: number; lastX: number; lastY: number } | null = null;

  const cancelAnim = () => {
    if (animFrame) cancelAnimationFrame(animFrame);
    animFrame = 0;
  };
  /** Zoom animado hacia/desde un punto de pantalla (doble toque). */
  const animateZoom = (x: number, y: number, factor: number) => {
    const anchor = anchorAt(x, y);
    if (!anchor) return;
    cancelAnim();
    setInteracting(true);
    const from = Cesium.Cartesian3.clone(camera.position);
    const offset = Cesium.Cartesian3.subtract(from, anchor.point, new Cesium.Cartesian3());
    const dist = Cesium.Cartesian3.magnitude(offset);
    const target = Math.max(MIN_DISTANCE, Math.min(MAX_DISTANCE, dist * factor));
    const to = Cesium.Cartesian3.add(
      anchor.point,
      Cesium.Cartesian3.multiplyByScalar(offset, target / dist, new Cesium.Cartesian3()),
      new Cesium.Cartesian3()
    );
    const startAt = performance.now();
    const duration = 300;
    const step = (now: number) => {
      if (disposed) return;
      const k = Math.min(1, (now - startAt) / duration);
      const eased = 1 - Math.pow(1 - k, 3);
      camera.position = Cesium.Cartesian3.lerp(from, to, eased, new Cesium.Cartesian3());
      // El punto tocado se queda bajo el dedo durante todo el zoom.
      shiftAnchorTo(anchor, x, y);
      if (k < 1) {
        animFrame = requestAnimationFrame(step);
      } else {
        animFrame = 0;
        if (pointers.size === 0) setInteracting(false);
      }
    };
    animFrame = requestAnimationFrame(step);
  };

  /** Inercia: el dedo virtual sigue con la velocidad al soltar y frena. */
  const startInertia = (
    anchor: Anchor,
    globe: boolean,
    x: number,
    y: number,
    vx: number,
    vy: number
  ) => {
    cancelAnim();
    setInteracting(true);
    let px = x;
    let py = y;
    // Inercia en espacio suelo: el dedo virtual acercándose al
    // horizonte hacía que el suelo se acelerara (medido: un flick
    // recorría 5,6 km). En metros/segundo frena como Google Maps.
    const rect = canvas.getBoundingClientRect();
    const fovy = (camera as unknown as { frustum?: { fovy?: number } }).frustum?.fovy ?? Cesium.Math.toRadians(60);
    const dist = Cesium.Cartesian3.distance(camera.position, anchor.point);
    const metresPerPixel = (2 * dist * Math.tan(fovy / 2)) / Math.max(1, rect.height);
    const right = Cesium.Cartesian3.clone(camera.right);
    const upGround = Cesium.Cartesian3.cross(anchor.normal, right, new Cesium.Cartesian3());
    Cesium.Cartesian3.normalize(upGround, upGround);
    let lastAt = performance.now();
    const step = (now: number) => {
      if (disposed) return;
      const dt = Math.min(50, now - lastAt) / 1000;
      lastAt = now;
      const decay = Math.exp(-dt / 0.3); // frenado tipo Google Maps
      vx *= decay;
      vy *= decay;
      let ok = true;
      if (globe) {
        px += vx * dt;
        py += vy * dt;
        ok = rotateGlobeTo(anchor, px, py);
      } else {
        const move = Cesium.Cartesian3.add(
          Cesium.Cartesian3.multiplyByScalar(right, -vx * metresPerPixel * dt, new Cesium.Cartesian3()),
          Cesium.Cartesian3.multiplyByScalar(upGround, vy * metresPerPixel * dt, new Cesium.Cartesian3()),
          new Cesium.Cartesian3()
        );
        camera.position = Cesium.Cartesian3.add(camera.position, move, new Cesium.Cartesian3());
      }
      if (!ok || Math.hypot(vx, vy) < 15) {
        animFrame = 0;
        if (pointers.size === 0) setInteracting(false);
        return;
      }
      animFrame = requestAnimationFrame(step);
    };
    animFrame = requestAnimationFrame(step);
  };

  const beginPan = (x: number, y: number) => {
    const anchor = anchorAt(x, y);
    pan = anchor
      ? {
          anchor,
          globe: cameraHeight() > GLOBE_HEIGHT,
          startX: x,
          startY: y,
          startAt: performance.now(),
          moved: 0,
          samples: [{ t: performance.now(), x, y }]
        }
      : null;
    pinch = null;
  };
  const beginPinch = () => {
    const [a, b] = [...pointers.values()];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    // Ancla en la superficie visible entre los dedos (la casa, no el
    // elipsoide bajo ella): inclinar orbita sobre ese punto y no se
    // desplaza en pantalla.
    const anchored = anchorAtSurface(mid.x, mid.y);
    if (!anchored) {
      pinch = null;
      return;
    }
    const now = performance.now();
    pinch = {
      anchor: anchored.anchor,
      anchorScreen: { ...anchored.screen },
      prevA: { ...a },
      prevB: { ...b },
      prevDist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      prevAngle: Math.atan2(b.y - a.y, b.x - a.x),
      heading: camera.heading,
      pitch: camera.pitch,
      mid0: mid,
      dist0: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      startAt: now,
      lastFrameAt: now,
      accLogZoom: 0,
      accAngle: 0,
      accTiltPx: 0,
      vel: { panX: 0, panY: 0, heading: 0, pitch: 0, logDist: 0 }
    };
    pan = null;
    pendingPinchRelease = null;
  };

  /**
   * Aplica un delta de dos dedos ya descompuesto, todo a la vez:
   * zoom (logDistDelta), giro (angleDelta entre dedos), inclinación
   * (tiltDyPx vertical conjunto) y paneo (anchorDx/Dy). Órbita sobre
   * el ancla: girar/inclinar no cambia la distancia, y la distancia
   * solo cambia lo que pide la separación entre dedos. Sin zoom,
   * giro ni deriva parásitos.
   */
  const applyPinchDelta = (
    state: PinchState,
    logDistDelta: number,
    angleDelta: number,
    tiltDyPx: number,
    anchorDx: number,
    anchorDy: number
  ) => {
    const headingDelta = -angleDelta; // giro horario de dedos = mapa con ellos
    // Techo de inclinación con el ancla fija en su píxel: si el punto
    // entre dedos está alto en pantalla, inclinar hasta PITCH_MAX
    // pondría la cámara a la altura del ancla o por debajo (el rayo
    // a ese píxel iría horizontal o hacia arriba) y el mapa se
    // metería bajo la malla. El techo es el pitch al que ese rayo
    // aún baja ~1°; con el ancla en el centro no recorta nada, y si
    // ya se estaba por encima del techo no se salta hacia abajo.
    const rect = canvas.getBoundingClientRect();
    const fovy =
      (camera as unknown as { frustum?: { fovy?: number } }).frustum?.fovy ??
      Cesium.Math.toRadians(60);
    const focalPx = rect.height / 2 / Math.tan(fovy / 2);
    const aboveCenter = Math.atan(
      (rect.top + rect.height / 2 - state.anchorScreen.y) / focalPx
    );
    const pitchCeiling = Math.max(
      Math.min(Cesium.Math.toRadians(PITCH_MAX), -aboveCenter - 0.02),
      Math.min(state.pitch, Cesium.Math.toRadians(PITCH_MAX))
    );
    const pitch = Math.max(
      Cesium.Math.toRadians(PITCH_MIN),
      Math.min(pitchCeiling, state.pitch - tiltDyPx * TILT_PER_PX)
    );
    const pitchDelta = pitch - state.pitch;
    const offset = Cesium.Cartesian3.subtract(
      camera.position,
      state.anchor.point,
      new Cesium.Cartesian3()
    );
    const dist = Cesium.Cartesian3.magnitude(offset);
    if (pitchDelta !== 0) {
      const tilt = Cesium.Matrix3.fromQuaternion(
        Cesium.Quaternion.fromAxisAngle(camera.right, pitchDelta)
      );
      Cesium.Matrix3.multiplyByVector(tilt, offset, offset);
    }
    if (headingDelta !== 0) {
      const spin = Cesium.Matrix3.fromQuaternion(
        Cesium.Quaternion.fromAxisAngle(state.anchor.normal, -headingDelta)
      );
      Cesium.Matrix3.multiplyByVector(spin, offset, offset);
    }
    const targetDist = Math.max(
      MIN_DISTANCE,
      Math.min(MAX_DISTANCE, dist * Math.exp(logDistDelta))
    );
    Cesium.Cartesian3.multiplyByScalar(offset, targetDist / dist, offset);
    state.heading += headingDelta;
    state.pitch = pitch;
    camera.setView({
      destination: Cesium.Cartesian3.add(
        state.anchor.point,
        offset,
        new Cesium.Cartesian3()
      ),
      orientation: { heading: state.heading, pitch: state.pitch, roll: 0 }
    });
    state.anchorScreen.x += anchorDx;
    state.anchorScreen.y += anchorDy;
    if (cameraHeight() > GLOBE_HEIGHT) {
      rotateGlobeTo(state.anchor, state.anchorScreen.x, state.anchorScreen.y);
    } else {
      shiftAnchorTo(state.anchor, state.anchorScreen.x, state.anchorScreen.y);
    }
  };

  /** Al soltar, aplica lo acumulado en la deadband: recorrido no perdido. */
  const flushPinchDeadband = (state: PinchState) => {
    if (state.accLogZoom || state.accAngle || state.accTiltPx) {
      applyPinchDelta(
        state,
        -state.accLogZoom,
        state.accAngle,
        state.accTiltPx,
        0,
        0
      );
      state.accLogZoom = 0;
      state.accAngle = 0;
      state.accTiltPx = 0;
    }
  };

  /** Órbita animada sobre el centro: brújula y teclado. */
  const animateOrbit = (headingDelta: number, pitchTarget?: number) => {
    const rect = canvas.getBoundingClientRect();
    const anchored = anchorAtSurface(rect.left + rect.width / 2, rect.top + rect.height / 2);
    if (!anchored) return;
    const state: PinchState = {
      anchor: anchored.anchor, anchorScreen: { ...anchored.screen },
      prevA: { x: 0, y: 0 }, prevB: { x: 0, y: 0 }, prevDist: 1, prevAngle: 0,
      heading: camera.heading, pitch: camera.pitch,
      mid0: { x: 0, y: 0 }, dist0: 1, startAt: performance.now(), lastFrameAt: performance.now(),
      accLogZoom: 0, accAngle: 0, accTiltPx: 0,
      vel: { panX: 0, panY: 0, heading: 0, pitch: 0, logDist: 0 }
    };
    const pitchDelta = pitchTarget === undefined ? 0 : pitchTarget - state.pitch;
    cancelAnim();
    setInteracting(true);
    let appliedHeading = 0;
    let appliedPitchPx = 0;
    const startAt = performance.now();
    const step = (now: number) => {
      if (disposed) return;
      const k = Math.min(1, (now - startAt) / 350);
      const eased = 1 - Math.pow(1 - k, 3);
      const wantHeading = headingDelta * eased;
      const wantPitchPx = (-pitchDelta * eased) / TILT_PER_PX;
      applyPinchDelta(state, 0, -(wantHeading - appliedHeading), wantPitchPx - appliedPitchPx, 0, 0);
      appliedHeading = wantHeading;
      appliedPitchPx = wantPitchPx;
      if (k < 1) animFrame = requestAnimationFrame(step);
      else { animFrame = 0; if (pointers.size === 0) setInteracting(false); }
    };
    animFrame = requestAnimationFrame(step);
  };
  const resetNorth = () => {
    let delta = -camera.heading;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    if (Math.abs(delta) < 0.001) return;
    camera.cancelFlight?.();
    animateOrbit(delta);
  };
  const zoomBy = (factor: number) => {
    const rect = canvas.getBoundingClientRect();
    camera.cancelFlight?.();
    animateZoom(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
  };

  /**
   * Inercia de dos dedos al soltar con velocidad, como Google Maps:
   * paneo, zoom, giro e inclinación continúan y frenan con decaimiento
   * exponencial por tiempo (igual a 60 que a 120 Hz).
   */
  const startPinchInertia = (state: PinchState): boolean => {
    const heldMs = performance.now() - state.lastFrameAt;
    const stale = Math.exp(-heldMs / 90); // dedos quietos antes de soltar: sin inercia
    const vel = {
      panX: state.vel.panX * stale,
      panY: state.vel.panY * stale,
      heading: state.vel.heading * stale,
      pitch: state.vel.pitch * stale,
      logDist: state.vel.logDist * stale
    };
    const panSpeed = Math.hypot(vel.panX, vel.panY);
    if (
      panSpeed < 120 &&
      Math.abs(vel.heading) < 0.35 &&
      Math.abs(vel.pitch) < 0.35 &&
      Math.abs(vel.logDist) < 0.35
    ) {
      return false;
    }
    const capPan = Math.min(1, 2600 / Math.max(1, panSpeed));
    vel.panX *= capPan;
    vel.panY *= capPan;
    vel.heading = Math.max(-3, Math.min(3, vel.heading));
    vel.pitch = Math.max(-3, Math.min(3, vel.pitch));
    vel.logDist = Math.max(-3, Math.min(3, vel.logDist));
    cancelAnim();
    setInteracting(true);
    let lastAt = performance.now();
    const step = (now: number) => {
      if (disposed) return;
      const dt = Math.min(50, Math.max(0, now - lastAt)) / 1000;
      lastAt = now;
      const decay = Math.exp(-dt / 0.3);
      vel.panX *= decay;
      vel.panY *= decay;
      vel.heading *= decay;
      vel.pitch *= decay;
      vel.logDist *= decay;
      applyPinchDelta(
        state,
        vel.logDist * dt,
        -vel.heading * dt,
        (-vel.pitch * dt) / TILT_PER_PX,
        vel.panX * dt,
        vel.panY * dt
      );
      if (
        Math.hypot(vel.panX, vel.panY) < 15 &&
        Math.abs(vel.heading) < 0.05 &&
        Math.abs(vel.pitch) < 0.05 &&
        Math.abs(vel.logDist) < 0.05
      ) {
        animFrame = 0;
        if (pointers.size === 0) setInteracting(false);
        return;
      }
      animFrame = requestAnimationFrame(step);
    };
    animFrame = requestAnimationFrame(step);
    return true;
  };

  const onPointerDown = (event: PointerEvent) => {
    const orbitButton = event.pointerType === "mouse" && (event.button === 2 || (event.button === 0 && event.ctrlKey));
    if (event.pointerType === "mouse" && event.button !== 0 && !orbitButton) return;
    if (event.shiftKey) return;
    cancelAnim();
    // Un gesto interrumpe cualquier vuelo (búsqueda/ubicación), como
    // en Google Maps: el dedo manda, el vuelo no pelea con él.
    camera.cancelFlight?.();
    if (tapTimer) { clearTimeout(tapTimer); tapTimer = 0; }
    pendingPinchRelease = null;
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      /* sin captura: los eventos siguen llegando al canvas */
    }
    if (orbitButton) {
      const rect = canvas.getBoundingClientRect();
      const anchored = anchorAtSurface(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (anchored) orbitDrag = { anchor: anchored.anchor, heading: camera.heading, pitch: camera.pitch, lastX: event.clientX, lastY: event.clientY };
      setInteracting(true);
      return;
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    setInteracting(true);
    if (pointers.size === 1) {
      beginPan(event.clientX, event.clientY);
      longPressFired = false;
      const now = performance.now();
      if (now - lastTapAt < 350 && Math.hypot(event.clientX - lastTapPos.x, event.clientY - lastTapPos.y) < 48 && pan) {
        const offset = Cesium.Cartesian3.subtract(camera.position, pan.anchor.point, new Cesium.Cartesian3());
        oneHandZoom = { anchor: pan.anchor, startY: event.clientY, startDist: Cesium.Cartesian3.magnitude(offset), active: false };
      } else {
        oneHandZoom = null;
        if (longPressTimer) clearTimeout(longPressTimer);
        longPressTimer = window.setTimeout(() => {
          longPressTimer = 0;
          if (pan && pan.moved < 8 && pointers.size === 1) {
            longPressFired = true;
            options.onTap?.(event.clientX, event.clientY, true);
          }
        }, 550);
      }
    } else if (pointers.size === 2) {
      oneHandZoom = null;
      if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = 0; }
      beginPinch();
    }
  };

  let pinchFrame = 0;
  /**
   * Descomposición simultánea tipo Google Maps, una vez por frame con
   * ambos dedos actualizados (los eventos llegan dedo a dedo y el
   * estado intermedio parece un giro). Sin clasificación ni bloqueo:
   * zoom, giro, inclinación y paneo se aplican a la vez, cada uno
   * proporcional a lo que hacen los dedos en ese frame, así se puede
   * pasar de inclinar a pinzar a girar sin soltar, como en el vídeo.
   */
  const processPinch = () => {
    if (!pinch || pointers.size !== 2 || disposed) return;
    const state = pinch;
    const [a, b] = [...pointers.values()];
    const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const dMid = {
      x: mid.x - (state.prevA.x + state.prevB.x) / 2,
      y: mid.y - (state.prevA.y + state.prevB.y) / 2
    };
    let angleDelta = angle - state.prevAngle;
    if (angleDelta > Math.PI) angleDelta -= Math.PI * 2;
    if (angleDelta < -Math.PI) angleDelta += Math.PI * 2;
    const logZoomDelta = Math.log(dist / state.prevDist);

    // Descomposición del centroide, como Google Maps: el desplazamiento
    // vertical conjunto de los dos dedos es inclinación (arriba 3D,
    // abajo cenital) y el horizontal es paneo. Es la descomposición
    // exacta del movimiento común de los dedos, así que zoom, giro,
    // inclinación y paneo conviven sin suprimirse entre sí: pinzar,
    // girar y subir los dedos a la vez hace las tres cosas a la vez.
    const tiltDy = dMid.y;
    const anchorDx = dMid.x;
    const anchorDy = 0;

    // Deadband mínima con acumulación contra el ruido del sensor.
    state.accLogZoom += logZoomDelta;
    state.accAngle += angleDelta;
    state.accTiltPx += tiltDy;
    const applyLogZoom =
      Math.abs(state.accLogZoom) >= DEADBAND_LOG_ZOOM ? state.accLogZoom : 0;
    const applyAngle =
      Math.abs(state.accAngle) >= DEADBAND_ANGLE ? state.accAngle : 0;
    const applyTilt =
      Math.abs(state.accTiltPx) >= DEADBAND_TILT_PX ? state.accTiltPx : 0;
    if (applyLogZoom) state.accLogZoom = 0;
    if (applyAngle) state.accAngle = 0;
    if (applyTilt) state.accTiltPx = 0;

    applyPinchDelta(
      state,
      -applyLogZoom,
      applyAngle,
      applyTilt,
      anchorDx,
      anchorDy
    );

    // Velocidades suavizadas para la inercia al soltar.
    const now = performance.now();
    const dt = Math.max(1, now - state.lastFrameAt) / 1000;
    const keep = Math.exp(-dt / 0.08);
    const mix = (prev: number, inst: number) => prev * keep + inst * (1 - keep);
    state.vel.panX = mix(state.vel.panX, anchorDx / dt);
    state.vel.panY = mix(state.vel.panY, anchorDy / dt);
    state.vel.heading = mix(state.vel.heading, -angleDelta / dt);
    state.vel.pitch = mix(state.vel.pitch, (-tiltDy * TILT_PER_PX) / dt);
    state.vel.logDist = mix(state.vel.logDist, -logZoomDelta / dt);
    state.lastFrameAt = now;

    state.prevA = { ...a };
    state.prevB = { ...b };
    state.prevDist = dist;
    state.prevAngle = angle;

    // Si el ancla se sale de pantalla paneando, reanclar bajo el punto
    // medio sin salto: la cámara no se mueve, solo cambia el pivote.
    const rect = canvas.getBoundingClientRect();
    if (
      cameraHeight() <= GLOBE_HEIGHT &&
      (state.anchorScreen.x < rect.left - 80 ||
        state.anchorScreen.x > rect.left + rect.width + 80 ||
        state.anchorScreen.y < rect.top - 80 ||
        state.anchorScreen.y > rect.top + rect.height + 80)
    ) {
      const anchored = anchorAtSurface(mid.x, mid.y);
      if (anchored) {
        state.anchor = anchored.anchor;
        state.anchorScreen = { ...anchored.screen };
      }
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    if (orbitDrag) {
      const dx = event.clientX - orbitDrag.lastX;
      const dy = event.clientY - orbitDrag.lastY;
      orbitDrag.lastX = event.clientX;
      orbitDrag.lastY = event.clientY;
      const rect = canvas.getBoundingClientRect();
      const state: PinchState = {
        anchor: orbitDrag.anchor,
        anchorScreen: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
        prevA: { x: 0, y: 0 }, prevB: { x: 0, y: 0 }, prevDist: 1, prevAngle: 0,
        heading: orbitDrag.heading, pitch: orbitDrag.pitch,
        mid0: { x: 0, y: 0 }, dist0: 1, startAt: performance.now(), lastFrameAt: performance.now(),
        accLogZoom: 0, accAngle: 0, accTiltPx: 0,
        vel: { panX: 0, panY: 0, heading: 0, pitch: 0, logDist: 0 }
      };
      applyPinchDelta(state, 0, dx * 0.005, dy, 0, 0);
      orbitDrag.heading = state.heading;
      orbitDrag.pitch = state.pitch;
      return;
    }
    const prev = pointers.get(event.pointerId);
    if (!prev) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (pinch && pointers.size === 2) {
      // Los eventos llegan dedo a dedo: el estado intermedio con un
      // solo dedo movido parece un giro. Se procesa una vez por frame,
      // con los dos dedos ya actualizados, como hace Google Maps.
      if (!pinchFrame) {
        pinchFrame = requestAnimationFrame(() => {
          pinchFrame = 0;
          processPinch();
        });
      }
      return;
    }

    if (!pan || pointers.size !== 1) return;
    pan.moved += Math.hypot(event.clientX - prev.x, event.clientY - prev.y);
    if (pan.moved >= 8 && longPressTimer) { clearTimeout(longPressTimer); longPressTimer = 0; }
    if (pendingPinchRelease && pan.moved > 24) pendingPinchRelease = null;
    if (oneHandZoom) {
      const dy = event.clientY - oneHandZoom.startY;
      if (!oneHandZoom.active && Math.abs(dy) < 6) return;
      oneHandZoom.active = true;
      const target = Math.max(MIN_DISTANCE, Math.min(MAX_DISTANCE, oneHandZoom.startDist * Math.exp(dy * 0.0045)));
      const offset = Cesium.Cartesian3.subtract(camera.position, oneHandZoom.anchor.point, new Cesium.Cartesian3());
      const dist = Cesium.Cartesian3.magnitude(offset);
      camera.position = Cesium.Cartesian3.add(
        oneHandZoom.anchor.point,
        Cesium.Cartesian3.multiplyByScalar(offset, target / dist, new Cesium.Cartesian3()),
        new Cesium.Cartesian3()
      );
      shiftAnchorTo(oneHandZoom.anchor, pan.startX, pan.startY);
      return;
    }
    const now = performance.now();
    pan.samples.push({ t: now, x: event.clientX, y: event.clientY });
    while (pan.samples.length > 2 && now - pan.samples[0].t > 120) {
      pan.samples.shift();
    }
    if (pan.moved < 2) return; // toque, no arrastre: no mover nada
    if (pan.globe) rotateGlobeTo(pan.anchor, event.clientX, event.clientY);
    else shiftAnchorTo(pan.anchor, event.clientX, event.clientY);
  };

  const onPointerUp = (event: PointerEvent, cancelled = false) => {
    if (orbitDrag) {
      orbitDrag = null;
      if (pointers.size === 0) setInteracting(false);
      return;
    }
    if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = 0; }
    // No perder el último frame de la pinza ni lo acumulado en deadband.
    if (pinchFrame && pinch && pointers.size === 2) processPinch();
    if (pinchFrame) cancelAnimationFrame(pinchFrame);
    pinchFrame = 0;
    const wasPinch = pinch;
    const wasPan = pan;
    if (wasPinch) flushPinchDeadband(wasPinch);
    pointers.delete(event.pointerId);
    const now = performance.now();
    if (pointers.size === 1) {
      // De pinza a un dedo: reanclar sin salto donde está el dedo que
      // queda. Si el segundo dedo se levanta enseguida, era soltar la
      // pinza: inercia o toque con dos dedos, como Google Maps.
      if (wasPinch) pendingPinchRelease = { at: now, state: wasPinch };
      const [rest] = [...pointers.values()];
      beginPan(rest.x, rest.y);
      if (pan) pan.moved = 99; // no es un toque
      return;
    }
    if (pointers.size > 0) return;
    pan = null;
    pinch = null;

    if (pendingPinchRelease && now - pendingPinchRelease.at < 150) {
      const state = pendingPinchRelease.state;
      pendingPinchRelease = null;
      // Toque con dos dedos: alejar al doble, como Google Maps.
      if (
        state.startAt > now - 300 &&
        Math.hypot(state.anchorScreen.x - state.mid0.x, state.anchorScreen.y - state.mid0.y) < 40 &&
        Math.abs(Math.log(state.prevDist / state.dist0)) < 0.1
      ) {
        animateZoom(state.mid0.x, state.mid0.y, 2);
        return;
      }
      // Inercia de dos dedos con la velocidad al soltar.
      if (startPinchInertia(state)) return;
      setInteracting(false);
      return;
    }
    pendingPinchRelease = null;
    if (oneHandZoom?.active) {
      oneHandZoom = null;
      lastTapAt = 0;
      setInteracting(false);
      return;
    }
    oneHandZoom = null;
    if (longPressFired) { longPressFired = false; setInteracting(false); return; }
    if (!cancelled && wasPan && wasPan.moved < 10 && now - wasPan.startAt < 300) {
      // Doble toque: acercar al doble hacia el punto tocado.
      if (
        now - lastTapAt < 350 &&
        Math.hypot(event.clientX - lastTapPos.x, event.clientY - lastTapPos.y) < 48
      ) {
        lastTapAt = 0;
        animateZoom(event.clientX, event.clientY, 0.5);
        return;
      }
      lastTapAt = now;
      lastTapPos = { x: event.clientX, y: event.clientY };
      setInteracting(false);
      const tapX = event.clientX;
      const tapY = event.clientY;
      tapTimer = window.setTimeout(() => {
        tapTimer = 0;
        options.onTap?.(tapX, tapY, false);
      }, 240);
      return;
    }
    // Inercia con la velocidad real del dedo al soltar.
    if (!cancelled && wasPan && wasPan.samples.length >= 2) {
      const last = wasPan.samples[wasPan.samples.length - 1];
      const n = wasPan.samples.length;
      const meanT = wasPan.samples.reduce((acc, s2) => acc + s2.t, 0) / n;
      const meanX = wasPan.samples.reduce((acc, s2) => acc + s2.x, 0) / n;
      const meanY = wasPan.samples.reduce((acc, s2) => acc + s2.y, 0) / n;
      let covX = 0; let covY = 0; let varT = 0;
      for (const s2 of wasPan.samples) {
        covX += (s2.t - meanT) * (s2.x - meanX);
        covY += (s2.t - meanT) * (s2.y - meanY);
        varT += (s2.t - meanT) * (s2.t - meanT);
      }
      const dt = (last.t - wasPan.samples[0].t) / 1000;
      if (dt > 0.03 && varT > 0 && now - last.t < 80) {
        let vx = (covX / varT) * 1000;
        let vy = (covY / varT) * 1000;
        const speed = Math.hypot(vx, vy);
        if (speed > 120) {
          const cap = Math.min(1, 2600 / speed);
          vx *= cap;
          vy *= cap;
          startInertia(wasPan.anchor, wasPan.globe, last.x, last.y, vx, vy);
          return;
        }
      }
    }
    setInteracting(false);
  };

  const onContextMenu = (event: Event) => event.preventDefault();
  const onPointerCancel = (event: PointerEvent) => onPointerUp(event, true);
  /** Rueda/trackpad: zoom proporcional hacia el cursor, como Google. */
  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    cancelAnim();
    camera.cancelFlight?.();
    const unit = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? canvas.clientHeight : 1;
    const factor = Math.exp(event.deltaY * unit * (event.ctrlKey ? 0.01 : 0.0016));
    const anchor = anchorAt(event.clientX, event.clientY);
    if (!anchor) return;
    const offset = Cesium.Cartesian3.subtract(camera.position, anchor.point, new Cesium.Cartesian3());
    const dist = Cesium.Cartesian3.magnitude(offset);
    const target = Math.max(MIN_DISTANCE, Math.min(MAX_DISTANCE, dist * factor));
    camera.position = Cesium.Cartesian3.add(
      anchor.point,
      Cesium.Cartesian3.multiplyByScalar(offset, target / dist, new Cesium.Cartesian3()),
      new Cesium.Cartesian3()
    );
    shiftAnchorTo(anchor, event.clientX, event.clientY);
    setInteracting(true);
    window.setTimeout(() => { if (pointers.size === 0) setInteracting(false); }, 250);
  };
  /** Teclado con el mapa enfocado: flechas panean, +/− zoom, 0 norte. */
  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.shiftKey ? 400 : 120;
    const rect = canvas.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    if (event.key === "+" || event.key === "=") { event.preventDefault(); zoomBy(0.5); }
    else if (event.key === "-") { event.preventDefault(); zoomBy(2); }
    else if (event.key === "0") { event.preventDefault(); resetNorth(); }
    else if (event.key.startsWith("Arrow")) {
      event.preventDefault();
      camera.cancelFlight?.();
      const anchor = anchorAt(cx, cy);
      if (!anchor) return;
      const dx = event.key === "ArrowLeft" ? step : event.key === "ArrowRight" ? -step : 0;
      const dy = event.key === "ArrowUp" ? step : event.key === "ArrowDown" ? -step : 0;
      if (cameraHeight() > GLOBE_HEIGHT) rotateGlobeTo(anchor, cx + dx, cy + dy);
      else shiftAnchorTo(anchor, cx + dx, cy + dy);
      setInteracting(true);
      window.setTimeout(() => { if (pointers.size === 0) setInteracting(false); }, 250);
    }
  };
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerCancel);
  canvas.addEventListener("contextmenu", onContextMenu);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("keydown", onKeyDown);
  return {
    detach: () => {
      disposed = true;
      cancelAnim();
      if (tapTimer) clearTimeout(tapTimer);
      if (longPressTimer) clearTimeout(longPressTimer);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerCancel);
      canvas.removeEventListener("contextmenu", onContextMenu);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("keydown", onKeyDown);
    },
    resetNorth,
    zoomBy
  };
}
