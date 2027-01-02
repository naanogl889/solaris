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
): () => void {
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
  /** Mueve la cámara para que el ancla quede exactamente bajo (x, y). */
  const shiftAnchorTo = (anchor: Anchor, x: number, y: number): boolean => {
    const rect = canvas.getBoundingClientRect();
    const ray = camera.getPickRay(
      new Cesium.Cartesian2(x - rect.left, y - rect.top)
    );
    if (!ray) return false;
    const denom = Cesium.Cartesian3.dot(ray.direction, anchor.normal);
    if (denom > -0.04) return false; // rayo casi rasante: no fiarse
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
    let lastAt = performance.now();
    const step = (now: number) => {
      if (disposed) return;
      const dt = Math.min(50, now - lastAt) / 1000;
      lastAt = now;
      const decay = Math.exp(-dt / 0.3); // frenado tipo Google Maps
      vx *= decay;
      vy *= decay;
      px += vx * dt;
      py += vy * dt;
      const ok = globe
        ? rotateGlobeTo(anchor, px, py)
        : shiftAnchorTo(anchor, px, py);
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
    const anchor = anchorAt(mid.x, mid.y);
    if (!anchor) {
      pinch = null;
      return;
    }
    const now = performance.now();
    pinch = {
      anchor,
      anchorScreen: { ...mid },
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
    const pitch = Math.max(
      Cesium.Math.toRadians(PITCH_MIN),
      Math.min(
        Cesium.Math.toRadians(PITCH_MAX),
        state.pitch - tiltDyPx * TILT_PER_PX
      )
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
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (event.ctrlKey || event.shiftKey) return; // escritorio: controles nativos
    cancelAnim();
    pendingPinchRelease = null;
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      /* sin captura: los eventos siguen llegando al canvas */
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    setInteracting(true);
    if (pointers.size === 1) beginPan(event.clientX, event.clientY);
    else if (pointers.size === 2) beginPinch();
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
      (state.anchorScreen.x < -80 ||
        state.anchorScreen.x > rect.width + 80 ||
        state.anchorScreen.y < -80 ||
        state.anchorScreen.y > rect.height + 80)
    ) {
      const anchor = anchorAt(mid.x, mid.y);
      if (anchor) {
        state.anchor = anchor;
        state.anchorScreen = { ...mid };
      }
    }
  };

  const onPointerMove = (event: PointerEvent) => {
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
    const now = performance.now();
    pan.samples.push({ t: now, x: event.clientX, y: event.clientY });
    while (pan.samples.length > 2 && now - pan.samples[0].t > 120) {
      pan.samples.shift();
    }
    if (pan.moved < 2) return; // toque, no arrastre: no mover nada
    if (pan.globe) rotateGlobeTo(pan.anchor, event.clientX, event.clientY);
    else shiftAnchorTo(pan.anchor, event.clientX, event.clientY);
  };

  const onPointerUp = (event: PointerEvent) => {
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
    if (wasPan && wasPan.moved < 10 && now - wasPan.startAt < 300) {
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
      return;
    }
    // Inercia con la velocidad real del dedo al soltar.
    if (wasPan && wasPan.samples.length >= 2) {
      const first = wasPan.samples[0];
      const last = wasPan.samples[wasPan.samples.length - 1];
      const dt = (last.t - first.t) / 1000;
      if (dt > 0.03 && now - last.t < 80) {
        let vx = (last.x - first.x) / dt;
        let vy = (last.y - first.y) / dt;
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
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("contextmenu", onContextMenu);
  return () => {
    disposed = true;
    cancelAnim();
    canvas.removeEventListener("pointerdown", onPointerDown);
    canvas.removeEventListener("pointermove", onPointerMove);
    canvas.removeEventListener("pointerup", onPointerUp);
    canvas.removeEventListener("pointercancel", onPointerUp);
    canvas.removeEventListener("contextmenu", onContextMenu);
  };
}
