import assert from "node:assert/strict";
import {describe,it} from "node:test";
import {analyseAreaSunExposure} from "../lib/area-analysis";
import {lonLatToUtm30} from "../lib/elevation";
import {getSolarMetrics} from "../lib/solar";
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
  assert.ok(result.terrainRayCoveragePercent<100,"a 600 m raster can cover every sample point but not every 400 m solar ray");
 });
 it("lets a complete LiDAR surface ray override an over-conservative OSM height shadow",()=>{
  const centreLng=-5.9920,centreLat=37.3880;
  const metresLng=111320*Math.cos(centreLat*Math.PI/180),metresLat=110574;
  const coord=(east:number,north:number)=>[centreLng+east/metresLng,centreLat+north/metresLat];
  const date=new Date("2026-06-21T10:00:00.000Z");
  const solar=getSolarMetrics(date,centreLat,centreLng);
  const east=Math.sin(solar.azimuth*Math.PI/180);
  const north=Math.cos(solar.azimuth*Math.PI/180);
  const side=3;
  const cx=east*20,cy=north*20;
  const building:BuildingFeature={
    type:"Feature",id:2,properties:{height:12,heightSource:"tag"},
    geometry:{type:"Polygon",coordinates:[[
      coord(cx-side,cy-side),coord(cx+side,cy-side),coord(cx+side,cy+side),
      coord(cx-side,cy+side),coord(cx-side,cy-side)
    ]]}
  };
  const area=[coord(-15,-15),coord(15,-15),coord(15,15),coord(-15,15)];
  const projected=lonLatToUtm30(centreLng,centreLat);
  const grid={ncols:240,nrows:240,xllcorner:projected.x-600,yllcorner:projected.y-600,cellsize:5,nodata:-9999,values:new Array(240*240).fill(0)};
  const withoutTerrain=analyseAreaSunExposure(area,[building],date);
  const withTerrain=analyseAreaSunExposure(area,[building],date,{dtm:grid,dsm:grid});
  assert.ok(withoutTerrain);
  assert.ok(withTerrain);
  assert.ok(withoutTerrain.sunlitNowPercent<100,"OSM geometry should conservatively mark at least part of the area shaded");
  assert.equal(withTerrain.sunlitNowPercent,100,"complete, clear LiDAR surface rays override the simplified OSM prism");
  assert.equal(withTerrain.terrainCoveragePercent,100);
  assert.equal(withTerrain.terrainRayCoveragePercent,100);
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

 it("reports vegetation canopy potential separately from solid building shade",()=>{
  const centreLng=-5.9920,centreLat=37.3880;
  const metresLng=111320*Math.cos(centreLat*Math.PI/180),metresLat=110574;
  const coord=(east:number,north:number)=>[centreLng+east/metresLng,centreLat+north/metresLat];
  const ring=[coord(-8,-8),coord(8,-8),coord(8,8),coord(-8,8)];
  const projected=lonLatToUtm30(centreLng,centreLat);
  const grid={ncols:200,nrows:200,xllcorner:projected.x-50,yllcorner:projected.y-50,cellsize:0.5,nodata:-9999,values:new Float32Array(40000).fill(0)};
  const buildings={...grid,values:new Float32Array(40000).fill(-9999)};
  const vegetation={...grid,values:new Float32Array(40000).fill(5)};
  const coverage={...grid,values:new Float32Array(40000).fill(1)};
  const result=analyseAreaSunExposure(
   ring,[],new Date("2026-06-21T10:00:00.000Z"),
   {dtm:grid,dsm:buildings,dsmVegetation:vegetation,coverage}
  );
  assert.ok(result);
  assert.equal(result.terrainResolutionMeters,0.5);
  assert.equal(result.terrainCoveragePercent,100);
  assert.equal(result.sunlitNowPercent,100,"vegetation must not be treated as an opaque building wall");
  assert.ok(result.vegetationShadeNowPercent>0,"canopy interception is reported separately as potential filtered shade");
  assert.equal(result.vegetationRayCoveragePercent,100,"the test vegetation rays have complete LiDAR coverage");
  assert.equal(result.vegetationShadeNowPercent,100,"the vegetation shade percentage uses complete vegetation rays as its denominator");
 });
});
