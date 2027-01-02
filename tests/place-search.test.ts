import assert from "node:assert/strict";
import test from "node:test";
import { distanceMeters, formatDistance } from "../lib/place-search";

test("distanceMeters Sevilla centro a Triana ~1,3 km", () => {
  const d = distanceMeters(37.3886, -5.9915, 37.383, -6.0035);
  assert.ok(d > 1000 && d < 1600, String(d));
});
test("formatDistance", () => {
  assert.equal(formatDistance(430), "430 m");
  assert.equal(formatDistance(2340), "2,3 km");
  assert.equal(formatDistance(undefined), "");
});
