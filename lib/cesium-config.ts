/**
 * Vista fotorrealista (CesiumJS + Google Photorealistic 3D Tiles vía
 * Cesium ion), como el mapa de Solana que vio Javier.
 *
 * Es el mapa principal cuando hay token; sin token, si falla la carga o si
 * se agota la cuota gratuita, Solaris usa el mapa MapLibre/OpenStreetMap
 * como sustituto, sin pantallas rotas.
 *
 * El token es público de navegador (NEXT_PUBLIC_*): se crea gratis en
 * cesium.com (cuenta Community, uso personal no comercial, 1.000 sesiones
 * de tiles al mes) y conviene restringirlo por dominio en Cesium ion.
 * Nunca se escribe en el código: va en Vercel → Environment Variables.
 */
export const CESIUM_ION_TOKEN = (
  process.env.NEXT_PUBLIC_CESIUM_ION_TOKEN ?? ""
).trim();

export function hasCesiumToken(token: string = CESIUM_ION_TOKEN): boolean {
  return token.trim().length > 0;
}

/** Versión fijada del paquete cesium; los Workers/Assets se sirven del CDN
 *  oficial del paquete para no copiar megabytes al repositorio. */
export const CESIUM_VERSION = "1.124.0";
export const CESIUM_BASE_URL = `https://cdn.jsdelivr.net/npm/cesium@${CESIUM_VERSION}/Build/Cesium/`;

export const CESIUM_SIGNUP_URL = "https://cesium.com/ion/";
