import assert from "node:assert/strict";
import {describe,it} from "node:test";
import {analyseAreaSunExposure} from "../lib/area-analysis";
import type {BuildingFeature} from "../lib/solar";
const building:BuildingFeature={type:"Feature",id:1,properties:{height:12,heightSource:"tag"},geometry:{type:"Polygon",coordinates:[[[-5.9920,37.3880],[-5.9919,37.3880],[-5.9919,37.3881],[-5.9920,37.3881],[-5.9920,37.3880]]]}};
describe("area sunlight analysis",()=>{
 it("estimates direct sun now and average daily sun over ground samples",()=>{
  const result=analyseAreaSunExposure([[-5.9924,37.3878],[-5.9915,37.3878],[-5.9915,37.3885],[-5.9924,37.3885]],[building],new Date("2026-06-21T12:00:00Z"));
  assert.ok(result);assert.ok(result.areaM2>1000);assert.ok(result.groundSampleCount>10);
  assert.ok(result.sunlitNowPercent>=0&&result.sunlitNowPercent<=100);assert.ok(result.averageSunHours>=0&&result.averageSunHours<=16);
  assert.ok(result.fourPlusHoursPercent>=0&&result.fourPlusHoursPercent<=100);assert.equal(result.terrainUsed,false);
 });
 it("rejects polygons too small or too large to analyse reliably",()=>{
  assert.equal(analyseAreaSunExposure([[-5.99,37.38],[-5.98999,37.38],[-5.98999,37.38001]],[],new Date("2026-06-21T12:00:00Z")),null);
  assert.equal(analyseAreaSunExposure([[-5.99,37.38],[-5.98,37.38],[-5.98,37.39],[-5.99,37.39]],[],new Date("2026-06-21T12:00:00Z")),null);
 });
});
