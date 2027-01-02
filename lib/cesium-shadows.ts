/**
 * Sombras dinámicas de la vista Cesium.
 *
 * La Fase 0.4.12 las apagó del todo en móvil buscando fluidez, pero
 * eso rompió la función principal de Solaris: al cambiar la hora o
 * la fecha, las sombras de la malla ya no se movían (solo quedaban
 * las cocidas en la textura de Google, fijas). Javier lo detectó el
 * 2027-01-02: «ahora no se actualizan las sombras».
 *
 * Arreglo: sombras SIEMPRE activas de día, también en móvil, pero
 * baratas: shadow map de 1024, alcance corto y sin suavizado PCF.
 * El resto de ganancias de fluidez de la 0.4.12 se quedan
 * (resolución 1, sin HDR ni MSAA, teselas progresivas), así que el
 * coste neto sigue muy por debajo del de antes de esa fase, cuando
 * las sombras móviles ya funcionaban con estos mismos valores.
 */
export type CesiumShadowSettings = {
  /** viewer.shadows / tileset cast+receive: nunca apagar de día. */
  enabled: boolean;
  softShadows: boolean;
  size: number;
  maximumDistance: number;
};

export function cesiumShadowSettings(mobile: boolean): CesiumShadowSettings {
  return {
    enabled: true,
    softShadows: !mobile,
    size: mobile ? 1024 : 2048,
    maximumDistance: mobile ? 1200 : 2500
  };
}

/** De noche las sombras no se ven: apagarlas ahorra un pase entero. */
export function shadowsVisibleAtDarkness(darkness: number): boolean {
  return darkness < 0.6;
}
