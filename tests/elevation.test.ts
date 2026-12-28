import assert from "node:assert/strict";
import { describe,it } from "node:test";
import {isSurfaceShadowedAtUtm,lonLatToUtm30,parseArcGrid,sampleElevation} from "../lib/elevation";
describe("IGN elevation grid utilities",()=>{
 it("parses ESRI ASCII Grid and samples its north-to-south rows",()=>{
  const grid=parseArcGrid(["ncols 3","nrows 2","xllcorner 100","yllcorner 200","cellsize 5","NODATA_value -9999","10 11 12","20 21 22"].join("\n"));
  assert.equal(sampleElevation(grid,102,207),10);assert.equal(sampleElevation(grid,112,202),22);assert.equal(sampleElevation(grid,99,202),null);
 });
 it("extracts the first raster from an IGN multipart WCS response",()=>{
  const grid=parseArcGrid(["--wcs","Content-Type: application/asc","Content-Disposition: INLINE; filename=out.asc","","ncols 2","nrows 2","xllcorner 100","yllcorner 200","cellsize 5","NODATA_value -9999","1 2","3 4","--wcs","Content-Type: application/octet-stream"].join("\n"));
  assert.deepEqual(grid.values,[1,2,3,4]);
 });
 it("supports center-based ESRI grid origins",()=>{
  const grid=parseArcGrid(["NCOLS 2","NROWS 2","xllcenter 102.5","yllcenter 202.5","cellsize 5","NODATA_value -32768","1 2","3 4"].join("\n"));
  assert.equal(grid.xllcorner,100);assert.equal(grid.yllcorner,200);assert.equal(sampleElevation(grid,101,206),1);
 });
 it("projects Sevilla into ETRS89 / UTM zone 30",()=>{const p=lonLatToUtm30(-5.9915,37.3886);assert.ok(p.x>200000&&p.x<300000);assert.ok(p.y>4100000&&p.y<4200000);});
 it("detects a raised LiDAR surface between a sample and the Sun",()=>{
  const dtm={ncols:5,nrows:5,xllcorner:0,yllcorner:0,cellsize:5,nodata:-9999,values:new Array(25).fill(10)};
  const vals=new Array(25).fill(10);vals[2*5+3]=24;const dsm={...dtm,values:vals};
  assert.equal(isSurfaceShadowedAtUtm(2,12,90,30,dtm,dsm,20),true);
  assert.equal(isSurfaceShadowedAtUtm(2,12,90,30,dtm,dtm,20),false);
  assert.equal(isSurfaceShadowedAtUtm(100,100,90,30,dtm,dsm,20),null);
 });
 it("does not automatically shade a point under an isolated raised surface cell when the high sun ray clears it",()=>{
  const dtm={ncols:8,nrows:5,xllcorner:0,yllcorner:0,cellsize:5,nodata:-9999,values:new Array(40).fill(0)};
  const vals=new Array(40).fill(0);vals[2*8+2]=12;
  const dsm={...dtm,values:vals};
  assert.equal(isSurfaceShadowedAtUtm(12,12,90,70,dtm,dsm,20),false);
 });
 it("returns unknown instead of clear sun when the raster ray leaves its coverage",()=>{
  const dtm={ncols:5,nrows:5,xllcorner:0,yllcorner:0,cellsize:5,nodata:-9999,values:new Array(25).fill(0)};
  const dsm={...dtm,values:new Array(25).fill(0)};
  assert.equal(isSurfaceShadowedAtUtm(17,12,90,30,dtm,dsm,20),null);
 });
 it("treats a known empty building pixel as clear when the observation mask confirms coverage",()=>{
  const dtm={ncols:9,nrows:5,xllcorner:0,yllcorner:0,cellsize:0.5,nodata:-9999,values:new Float32Array(45).fill(10)};
  const buildings={...dtm,values:new Float32Array(45).fill(-9999)};
  const coverage={...dtm,values:new Float32Array(45).fill(1)};
  assert.equal(isSurfaceShadowedAtUtm(0.75,1.25,90,30,dtm,buildings,2,coverage),false);
 });
 it("does not treat missing NPC02 coverage as an open sky ray",()=>{
  const dtm={ncols:9,nrows:5,xllcorner:0,yllcorner:0,cellsize:0.5,nodata:-9999,values:new Float32Array(45).fill(10)};
  const buildings={...dtm,values:new Float32Array(45).fill(-9999)};
  const coverage={...dtm,values:new Float32Array(45).fill(1)};
  coverage.values[2*9+5]=-9999;
  assert.equal(isSurfaceShadowedAtUtm(0.75,1.25,90,30,dtm,buildings,2,coverage),null);
 });
 it("detects a half-metre building obstruction at native NPC02 resolution",()=>{
  const dtm={ncols:9,nrows:5,xllcorner:0,yllcorner:0,cellsize:0.5,nodata:-9999,values:new Float32Array(45).fill(10)};
  const vals=new Float32Array(45).fill(-9999);
  vals[2*9+4]=30;
  const buildings={...dtm,values:vals};
  const coverage={...dtm,values:new Float32Array(45).fill(1)};
  assert.equal(isSurfaceShadowedAtUtm(0.75,1.25,90,30,dtm,buildings,2,coverage),true);
 });
});
