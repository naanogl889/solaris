import assert from "node:assert/strict";
import test from "node:test";
import { CESIUM_BASE_URL, CESIUM_VERSION, hasCesiumToken } from "../lib/cesium-config";

test("sin token no hay vista fotorrealista y manda el sustituto MapLibre", () => {
  assert.equal(hasCesiumToken(""), false);
  assert.equal(hasCesiumToken("   "), false);
  assert.equal(hasCesiumToken("token-de-ejemplo"), true);
});

test("la base de Cesium apunta a la versión fijada del paquete", () => {
  assert.ok(CESIUM_BASE_URL.includes(`cesium@${CESIUM_VERSION}`));
  assert.ok(CESIUM_BASE_URL.endsWith("/Build/Cesium/"));
});
