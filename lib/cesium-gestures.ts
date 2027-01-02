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
 * - Pinza: zoom 1:1 con la distancia entre dedos, calculado desde la
 *   foto inicial del gesto, con el ancla bajo el punto medio.
 * - Dos dedos (Fase 0.4.8): el gesto se procesa una vez por frame
 *   (los eventos llegan dedo a dedo y el estado intermedio parece un
 *   giro), se clasifica pronto en zoom/giro/inclinación/combinado y el
 *   modo queda bloqueado. Girar sigue el ángulo entre dedos 1:1,
 *   arrastrar en vertical inclina (arriba 3D, abajo cenital) y todo
 *   orbita sobre el ancla, sin zoom parásito ni deriva del centro.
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
// Reconocimiento del gesto de dos dedos (Fase 0.4.8): umbrales cortos
// para que el modo se decida pronto y luego quede bloqueado, como Google
// Maps. Sin bloqueo, girar los dedos cierra la pinza y mete zoom, e
// inclinar separaba los dedos y también; medido: giro de 40° cerrando la
// pinza un 15 % alejaba ×1,18, e inclinar 160 px cambiaba la distancia
// ×0,76 y arrastraba el centro 160 px con los dedos.
const ZOOM_LOCK = 0.035; // |ln ratio| para decidir zoom
const ROTATE_LOCK = 0.03; // rad (~1,7°) para decidir giro
const TILT_LOCK_PX = 10; // desplazamiento vertical para decidir inclinación
const COMBINED_ZOOM = 0.1; // zoom+giro claros a la vez: gesto combinado
const COMBINED_ROTATE = 0.09;
const ESCAPE_ZOOM = 0.07; // en modo giro, zoom claro pasa a combinado
const ESCAPE_ROTATE = 0.07; // en modo zoom, giro claro pasa a combinado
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
  type PinchMode = "undecided" | "zoom" | "rotate" | "tilt" | "zoom-rotate";
  let pinch: {
    anchor: Anchor;
    /** Dónde estaba el ancla en pantalla al empezar: la inclinación lo
     *  mantiene ahí en vez de seguir a los dedos (si no, panea). */
    anchorScreen: { x: number; y: number };
    dist0: number;
    angle0: number;
    mid0: { x: number; y: number };
    camPos0: CesiumType.Cartesian3;
    camDist0: number;
    camRight0: CesiumType.Cartesian3;
    heading0: number;
    pitch0: number;
    startAt: number;
    mode: PinchMode;
  } | null = null;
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
    pinch = {
      anchor,
      anchorScreen: mid,
      dist0: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      angle0: Math.atan2(b.y - a.y, b.x - a.x),
      mid0: mid,
      camPos0: Cesium.Cartesian3.clone(camera.position),
      camDist0: Cesium.Cartesian3.distance(camera.position, anchor.point),
      camRight0: Cesium.Cartesian3.clone(camera.right),
      heading0: camera.heading,
      pitch0: camera.pitch,
      startAt: performance.now(),
      mode: "undecided"
    };
    pan = null;
  };
  /**
   * Al decidir (o cambiar) el modo, la foto inicial pasa a ser el estado
   * actual de cámara y dedos: lo bloqueado se queda como está y lo activo
   * sigue 1:1 desde ahí, sin salto ni arrastre de lo ya recorrido.
   */
  const rebasePinch = (
    dist: number,
    angle: number,
    mid: { x: number; y: number },
    mode: PinchMode
  ) => {
    if (!pinch) return;
    pinch.mode = mode;
    pinch.dist0 = Math.max(1, dist);
    pinch.angle0 = angle;
    pinch.mid0 = mid;
    pinch.camPos0 = Cesium.Cartesian3.clone(camera.position);
    pinch.camDist0 = Cesium.Cartesian3.distance(camera.position, pinch.anchor.point);
    pinch.camRight0 = Cesium.Cartesian3.clone(camera.right);
    pinch.heading0 = camera.heading;
    pinch.pitch0 = camera.pitch;
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (event.ctrlKey || event.shiftKey) return; // escritorio: controles nativos
    cancelAnim();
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
  const processPinch = () => {
    if (!pinch || pointers.size !== 2 || disposed) return;
    const [a, b] = [...pointers.values()];
    const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const ratio = dist / pinch.dist0;
    let angleDelta = angle - pinch.angle0;
    if (angleDelta > Math.PI) angleDelta -= Math.PI * 2;
    if (angleDelta < -Math.PI) angleDelta += Math.PI * 2;
    const dx = mid.x - pinch.mid0.x;
    const dy = mid.y - pinch.mid0.y;
    const zoomPx = Math.abs(dist - pinch.dist0);
    const arcPx = Math.abs(angleDelta) * pinch.dist0;

    const apply = (zooming: boolean, rotating: boolean, tilting: boolean) => {
      if (!pinch) return;
      // Zoom 1:1 desde la foto inicial: separar los dedos al doble
      // acerca el doble, como Google Maps, sin deriva acumulada.
      const targetDist = zooming
        ? Math.max(MIN_DISTANCE, Math.min(MAX_DISTANCE, pinch.camDist0 / ratio))
        : pinch.camDist0;
      // Girar los dedos en sentido horario gira el mapa con ellos 1:1:
      // el rumbo baja lo mismo que sube el ángulo entre dedos.
      const heading = rotating ? pinch.heading0 - angleDelta : pinch.heading0;
      // Dos dedos hacia arriba inclinan a 3D, hacia abajo a cenital.
      const pitch = tilting
        ? Math.max(
            Cesium.Math.toRadians(PITCH_MIN),
            Math.min(
              Cesium.Math.toRadians(PITCH_MAX),
              pinch.pitch0 - dy * TILT_PER_PX
            )
          )
        : pinch.pitch0;
      // Órbita sobre el ancla, no rotación sobre la cámara seguida de
      // traslación: girar/inclinar no cambia la distancia al ancla, así
      // que no aparece zoom parásito ni el centro se escapa.
      const offset = Cesium.Cartesian3.subtract(
        pinch.camPos0,
        pinch.anchor.point,
        new Cesium.Cartesian3()
      );
      const pitchDelta = pitch - pinch.pitch0;
      if (pitchDelta !== 0) {
        const tilt = Cesium.Matrix3.fromQuaternion(
          Cesium.Quaternion.fromAxisAngle(pinch.camRight0, pitchDelta)
        );
        Cesium.Matrix3.multiplyByVector(tilt, offset, offset);
      }
      const headingDelta = heading - pinch.heading0;
      if (headingDelta !== 0) {
        const spin = Cesium.Matrix3.fromQuaternion(
          Cesium.Quaternion.fromAxisAngle(pinch.anchor.normal, -headingDelta)
        );
        Cesium.Matrix3.multiplyByVector(spin, offset, offset);
      }
      Cesium.Cartesian3.multiplyByScalar(
        offset,
        targetDist / pinch.camDist0,
        offset
      );
      camera.setView({
        destination: Cesium.Cartesian3.add(
          pinch.anchor.point,
          offset,
          new Cesium.Cartesian3()
        ),
        orientation: { heading, pitch, roll: 0 }
      });
      // El ancla queda bajo el punto medio de los dedos; al inclinar se
      // queda donde estaba, porque si sigue a los dedos el mapa panea
      // en vez de inclinarse.
      const target = tilting ? pinch.anchorScreen : mid;
      if (cameraHeight() > GLOBE_HEIGHT) rotateGlobeTo(pinch.anchor, target.x, target.y);
      else shiftAnchorTo(pinch.anchor, target.x, target.y);
    };

    // Decidir el modo pronto y bloquearlo: cada gesto hace solo lo
    // suyo. Girar no mete zoom aunque la pinza se cierre, inclinar no
    // mete zoom ni giro aunque los dedos se separen, y la pinza no
    // tuerce el mapa. Zoom+giro claros a la vez sí combinan.
    if (pinch.mode === "undecided") {
      const tiltPx = Math.abs(dy);
      let mode: PinchMode | null = null;
      if (
        tiltPx >= TILT_LOCK_PX &&
        tiltPx >= zoomPx * 1.4 &&
        tiltPx >= arcPx * 1.4 &&
        tiltPx >= Math.abs(dx) * 1.2
      ) {
        mode = "tilt";
      } else if (
        Math.abs(Math.log(ratio)) >= COMBINED_ZOOM &&
        Math.abs(angleDelta) >= COMBINED_ROTATE
      ) {
        mode = "zoom-rotate";
      } else if (Math.abs(angleDelta) >= ROTATE_LOCK && arcPx >= zoomPx * 1.3) {
        mode = "rotate";
      } else if (Math.abs(Math.log(ratio)) >= ZOOM_LOCK && zoomPx >= arcPx * 2) {
        mode = "zoom";
      }
      if (!mode) {
        // Tramo inicial aún sin decidir: se aplica solo lo que va en
        // cabeza, para que no haya salto al bloquear ni se meta lo
        // parásito. Si manda el desplazamiento vertical (inclinación
        // en camino) no se aplica nada: el centro no sigue a los dedos.
        const tiltPx2 = Math.abs(dy);
        apply(
          zoomPx >= arcPx * 0.7 && zoomPx >= tiltPx2 * 0.7,
          arcPx >= zoomPx * 0.7 && arcPx >= tiltPx2 * 0.7,
          false
        );
        return;
      }
      // Aplicar el gesto completo hasta aquí y luego rebasar: así no
      // se pierde el tramo que hizo saltar el bloqueo.
      apply(
        mode === "zoom" || mode === "zoom-rotate",
        mode === "rotate" || mode === "zoom-rotate",
        mode === "tilt"
      );
      rebasePinch(dist, angle, mid, mode);
      return;
    }
    // Salida a combinado solo si el otro gesto es comparable al que
    // manda, no por el cierre natural de la pinza al girar.
    if (
      (pinch.mode === "rotate" &&
        Math.abs(Math.log(ratio)) > ESCAPE_ZOOM &&
        Math.abs(Math.log(ratio)) >= Math.abs(angleDelta) * 0.8) ||
      (pinch.mode === "zoom" &&
        Math.abs(angleDelta) > ESCAPE_ROTATE &&
        Math.abs(angleDelta) >= Math.abs(Math.log(ratio)) * 0.8)
    ) {
      apply(true, true, false);
      rebasePinch(dist, angle, mid, "zoom-rotate");
      return;
    }
    apply(
      pinch.mode === "zoom" || pinch.mode === "zoom-rotate",
      pinch.mode === "rotate" || pinch.mode === "zoom-rotate",
      pinch.mode === "tilt"
    );
  };

  const onPointerMove = (event: PointerEvent) => {
    const prev = pointers.get(event.pointerId);
    if (!prev) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (pinch && pointers.size === 2) {
      // Los eventos llegan dedo a dedo: el estado intermedio con un
      // solo dedo movido parece un giro (2,7° al inclinar) y bloquearía
      // el modo equivocado. Se procesa una vez por frame, con los dos
      // dedos ya actualizados, como hace Google Maps.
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
    if (pinchFrame) cancelAnimationFrame(pinchFrame);
    pinchFrame = 0;
    const wasPinch = pinch;
    const wasPan = pan;
    pointers.delete(event.pointerId);
    if (pointers.size === 1) {
      // De pinza a un dedo: reanclar sin salto donde está el dedo que queda.
      const [rest] = [...pointers.values()];
      beginPan(rest.x, rest.y);
      if (pan) pan.moved = 99; // no es un toque
      return;
    }
    if (pointers.size > 0) return;
    pan = null;
    pinch = null;
    const now = performance.now();

    // Toque con dos dedos: alejar al doble, como Google Maps.
    if (
      wasPinch &&
      now - wasPinch.startAt < 300 &&
      Math.hypot(event.clientX - wasPinch.mid0.x, event.clientY - wasPinch.mid0.y) < 40
    ) {
      animateZoom(wasPinch.mid0.x, wasPinch.mid0.y, 2);
      return;
    }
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
