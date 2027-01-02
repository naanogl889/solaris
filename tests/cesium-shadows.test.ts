import assert from "node:assert/strict";
import test from "node:test";
import { cesiumShadowSettings, shadowsVisibleAtDarkness } from "../lib/cesium-shadows";

test("las sombras dinámicas están activas también en móvil (regresión 0.4.12)", () => {
  // Apagarlas en móvil dejó las sombras fijas al cambiar hora/fecha.
  assert.equal(cesiumShadowSettings(true).enabled, true);
  assert.equal(cesiumShadowSettings(false).enabled, true);
});

test("en móvil el shadow map es barato: 1024, alcance corto, sin PCF", () => {
  const mobile = cesiumShadowSettings(true);
  assert.equal(mobile.size, 1024);
  assert.equal(mobile.maximumDistance, 1200);
  assert.equal(mobile.softShadows, false);
  const desktop = cesiumShadowSettings(false);
  assert.equal(desktop.size, 2048);
  assert.equal(desktop.maximumDistance, 2500);
  assert.equal(desktop.softShadows, true);
});

test("de noche se apagan, de día y al atardecer se ven", () => {
  assert.equal(shadowsVisibleAtDarkness(0), true);
  assert.equal(shadowsVisibleAtDarkness(0.59), true);
  assert.equal(shadowsVisibleAtDarkness(0.6), false);
  assert.equal(shadowsVisibleAtDarkness(1), false);
});
