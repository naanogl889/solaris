import assert from "node:assert/strict";
import {describe,it} from "node:test";
import {analyseAreaSunExposure} from "../lib/area-analysis";
import {lonLatToUtm30} from "../lib/elevation";
import type {BuildingFeature} from "../lib/solar";
const building:BuildingFeature={type:"Feature",id:1,properties:{height:12,heightSource:"tag"},geometry:{type:"Polygon",coordinates:[[[-5.9920,37.3880],[-5.9919,37.3880],[-5.9919,37.3881],[-5.9920,37.3881],[-5.9920,37.3880]]]}};
describe("area sunlight analysis",()=>{
 it("estimates direct sun now and average daily sun over ground samples",()=>{
  const result=analyseAreaSunExposure([[-5.9924,37.3878],[-5.9915,37.3878],[-5.9915,37.3885],[-5.9924,37.3885]],[building],new Date("2026-06-21T12:00:00Z"));
  assert.ok(result);assert.ok(result.areaM2>1000);assert.ok(result.groundSampleCount>10);
  assert.ok(result.sunlitNowPercent>=0&&result.sunlitNowPercent<=100);assert.ok(result.averageSunHours>=0&&result.averageSunHours<=16);
  assert.ok(result.fourPlusHoursPercent>=0&&result.fourPlusHoursPercent<=100);assert.equal(result.terrainUsed,false);
 });
 it("reports actual LiDAR raster coverage across the sampled area",()=>{
  const ring=[[-5.9924,37.3878],[-5.9915,37.3878],[-5.9915,37.3885],[-5.9924,37.3885]];
  const projected=lonLatToUtm30(-5.9920,37.3881);
  const grid={ncols:120,nrows:120,xllcorner:projected.x-300,yllcorner:projected.y-300,cellsize:5,nodata:-9999,values:new Array(14400).fill(15)};
  const result=analyseAreaSunExposure(ring,[building],new Date("2026-06-21T12:00:00Z"),{dtm:grid,dsm:grid});
  assert.ok(result);
  assert.equal(result.terrainUsed,true);
  assert.equal(result.terrainSampleCount,result.groundSampleCount);
  assert.equal(result.terrainCoveragePercent,100);
 });
 it("rejects self-crossing polygons rather than reporting false exposure",()=>{
  const originLng=-5.9920,originLat=37.3880;
  const metresPerDegreeLng=111320*Math.cos(originLat*Math.PI/180),metresPerDegreeLat=110574;
  const point=(x:number,y:number)=>[originLng+x/metresPerDegreeLng,originLat+y/metresPerDegreeLat];
  const crossing=[point(0,0),point(40,40),point(0,40),point(30,0)];
  assert.equal(analyseAreaSunExposure(crossing,[],new Date("2026-06-21T12:00:00Z")),null);
 });
 it("rejects polygons too small or too large to analyse reliably",()=>{
  assert.equal(analyseAreaSunExposure([[-5.99,37.38],[-5.98999,37.38],[-5.98999,37.38001]],[],new Date("2026-06-21T12:00:00Z")),null);
  assert.equal(analyseAreaSunExposure([[-5.99,37.38],[-5.98,37.38],[-5.98,37.39],[-5.99,37.39]],[],new Date("2026-06-21T12:00:00Z")),null);
 });
});
