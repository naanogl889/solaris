import {
  createLocalBuildingShadowIndex,
  getSolarMetrics,
  isLocalPointInsideBuildingFootprint,
  isLocalPointInBuildingShadow,
  type BuildingFeature
} from "@/lib/solar";
import { isSurfaceShadowedAtUtm, lonLatToUtm30, sampleElevation, type ElevationGrid } from "@/lib/elevation";

export type AreaExposureResult = {
  areaM2: number;
  groundCoveragePercent: number;
  sunlitNowPercent: number;
  averageSunHours: number;
  fourPlusHoursPercent: number;
  groundSampleCount: number;
  sampleSpacingMeters: number;
  terrainUsed: boolean;
  /** Ground cells with DTM/DSM values at the sample coordinate. */
  terrainSampleCount: number;
  terrainCoveragePercent: number;
  /** Percentage of evaluated solar rays with complete DSM/coverage support. */
  terrainRayCoveragePercent: number;
  /** Samples with a separate vegetation canopy that may attenuate direct sunlight, among complete vegetation rays. */
  vegetationShadeNowPercent: number;
  /** Percentage of evaluated vegetation rays with complete LiDAR coverage. */
  vegetationRayCoveragePercent: number;
  /** Resolution of the numeric surface used by the analysis. */
  terrainResolutionMeters: number;
};
export type AreaExposureSurface = {
  dtm: ElevationGrid;
  /** Solid buildings and engineered structures only. */
  dsm: ElevationGrid;
  /** Vegetation canopy is reported separately, not treated as a solid wall. */
  dsmVegetation?: ElevationGrid;
  /** Count/sampling mask distinguishing clear pixels from missing LiDAR coverage. */
  coverage?: ElevationGrid;
};

function localPoint(point: number[], originLng: number, originLat: number) {
  return { x: (point[0] - originLng) * 111320 * Math.cos(originLat * Math.PI / 180), y: (point[1] - originLat) * 110574 };
}
function inside(x: number, y: number, ring: Array<{x:number;y:number}>): boolean {
  let result = false;
  for (let i=0,j=ring.length-1;i<ring.length;j=i++) {
    const a=ring[i], b=ring[j];
    if ((a.y>y)!==(b.y>y)) { const crossing=(b.x-a.x)*(y-a.y)/(b.y-a.y)+a.x; if (x<crossing) result=!result; }
  }
  return result;
}
function areaOf(ring: Array<{x:number;y:number}>): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const next = (i + 1) % ring.length;
    sum += ring[i].x * ring[next].y - ring[next].x * ring[i].y;
  }
  return Math.abs(sum) / 2;
}

function orientation(a: {x:number;y:number}, b: {x:number;y:number}, c: {x:number;y:number}): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function pointOnSegment(a: {x:number;y:number}, b: {x:number;y:number}, p: {x:number;y:number}): boolean {
  const epsilon = 1e-7;
  return Math.abs(orientation(a, b, p)) <= epsilon &&
    p.x >= Math.min(a.x, b.x) - epsilon && p.x <= Math.max(a.x, b.x) + epsilon &&
    p.y >= Math.min(a.y, b.y) - epsilon && p.y <= Math.max(a.y, b.y) + epsilon;
}

function segmentsIntersect(a: {x:number;y:number}, b: {x:number;y:number}, c: {x:number;y:number}, d: {x:number;y:number}): boolean {
  const o1 = orientation(a, b, c);
  const o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a);
  const o4 = orientation(c, d, b);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
      ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return true;
  return pointOnSegment(a, b, c) || pointOnSegment(a, b, d) ||
    pointOnSegment(c, d, a) || pointOnSegment(c, d, b);
}

/** Reject self-crossing perimeters instead of returning misleading sun ratios. */
function hasSelfIntersection(ring: Array<{x:number;y:number}>): boolean {
  const count = ring.length;
  for (let i = 0; i < count; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % count];
    for (let j = i + 1; j < count; j++) {
      if (j === (i + 1) % count || (j + 1) % count === i) continue;
      if (segmentsIntersect(a, b, ring[j], ring[(j + 1) % count])) return true;
    }
  }
  return false;
}
export function getAreaBounds(ring:number[][]) {
  const points=ring.filter(p=>Array.isArray(p)&&p.length>=2&&Number.isFinite(p[0])&&Number.isFinite(p[1]));
  if(points.length<3)return null;
  return {west:Math.min(...points.map(p=>p[0])),south:Math.min(...points.map(p=>p[1])),east:Math.max(...points.map(p=>p[0])),north:Math.max(...points.map(p=>p[1]))};
}

/** Sample a ground polygon and estimate direct-sun exposure over the civil day. */
export function analyseAreaSunExposure(inputRing:number[][],buildings:BuildingFeature[],dateTime:Date,surface?:AreaExposureSurface|null):AreaExposureResult|null {
  if(!Number.isFinite(dateTime.getTime())||inputRing.length<3)return null;
  const open=inputRing.length>3&&inputRing[0][0]===inputRing[inputRing.length-1][0]&&inputRing[0][1]===inputRing[inputRing.length-1][1]?inputRing.slice(0,-1):inputRing.slice();
  if(open.length<3||open.some(p=>!Number.isFinite(p[0])||!Number.isFinite(p[1])||Math.abs(p[0])>180||Math.abs(p[1])>85))return null;
  const originLng=open.reduce((s,p)=>s+p[0],0)/open.length, originLat=open.reduce((s,p)=>s+p[1],0)/open.length;
  const ring=open.map(p=>localPoint(p,originLng,originLat));
  if (hasSelfIntersection(ring)) return null;
  const areaM2=areaOf(ring);
  if(!Number.isFinite(areaM2)||areaM2<8||areaM2>25000)return null;
  const xs=ring.map(p=>p.x),ys=ring.map(p=>p.y);
  const minX=Math.min(...xs),maxX=Math.max(...xs),minY=Math.min(...ys),maxY=Math.max(...ys);
  if(maxX-minX>600||maxY-minY>600)return null;
  const nativeLidar = Boolean(surface && surface.dsm.cellsize <= 1);
  // Keep the sample budget bounded for 50 cm ray casting: each sample can
  // require hundreds of line-of-sight reads for every half-hour interval.
  const targetSamples = 360;
  const minSpacing = nativeLidar ? 1 : 2;
  const spacing=Math.max(minSpacing,Math.sqrt(((maxX-minX)*(maxY-minY))/targetSamples));
  const maxSamples = 450;
  const buildingIndex=createLocalBuildingShadowIndex(buildings,originLng,originLat);
  const samples:Array<{lng:number;lat:number;x:number;y:number;localX:number;localY:number;terrainAvailable:boolean}>=[];
  for(let y=minY+spacing/2;y<maxY;y+=spacing){
    for(let x=minX+spacing/2;x<maxX;x+=spacing){
      if(!inside(x,y,ring))continue;
      const lng=originLng+x/(111320*Math.cos(originLat*Math.PI/180)),lat=originLat+y/110574;
      if(isLocalPointInsideBuildingFootprint(x,y,buildingIndex))continue;
      const utm=surface?lonLatToUtm30(lng,lat):{x:0,y:0};
      const terrainAvailable = Boolean(surface &&
        sampleElevation(surface.dtm, utm.x, utm.y) !== null &&
        (!surface.coverage || (sampleElevation(surface.coverage, utm.x, utm.y) ?? 0) > 0));
      samples.push({lng,lat,x:utm.x,y:utm.y,localX:x,localY:y,terrainAvailable});
      if(samples.length>=maxSamples)break;
    }
    if(samples.length>=maxSamples)break;
  }
  if(!samples.length)return null;
  const centre=getSolarMetrics(dateTime,originLat,originLng);
  let terrainRayEvaluations=0;
  let terrainRayCoveredEvaluations=0;
  let vegetationRayEvaluations=0;
  let vegetationRayCoveredEvaluations=0;
  let vegetationShadeNow=0;
  const shaded=(sample:typeof samples[number],metrics:ReturnType<typeof getSolarMetrics>)=>{
    const raster=surface?isSurfaceShadowedAtUtm(
      sample.x,sample.y,metrics.azimuth,metrics.elevation,surface.dtm,surface.dsm,400,surface.coverage
    ):null;
    if(surface){
      terrainRayEvaluations++;
      if(raster!==null)terrainRayCoveredEvaluations++;
    }
    // A complete NPC02 building/structure ray is authoritative. Where its
    // coverage is incomplete, use the OSM prism model for that sample.
    return raster !== null
      ? raster
      : isLocalPointInBuildingShadow(sample.localX,sample.localY,buildingIndex,metrics,400);
  };
  const vegetationPotential=(sample:typeof samples[number],metrics:ReturnType<typeof getSolarMetrics>)=>{
    if(!surface?.dsmVegetation)return false;
    const raster=isSurfaceShadowedAtUtm(
      sample.x,sample.y,metrics.azimuth,metrics.elevation,surface.dtm,surface.dsmVegetation,400,surface.coverage
    );
    vegetationRayEvaluations++;
    if(raster!==null)vegetationRayCoveredEvaluations++;
    return raster===true;
  };
  let sunlit=0;
  if(centre.elevation>0){
    for(const sample of samples){
      if(!shaded(sample,centre))sunlit++;
      if(vegetationPotential(sample,centre))vegetationShadeNow++;
    }
  }
  const hours=new Array(samples.length).fill(0) as number[];
  if(centre.sunrise&&centre.sunset&&centre.sunset.getTime()>centre.sunrise.getTime()){
    const stepMs=30*60*1000;
    for(let start=centre.sunrise.getTime();start<centre.sunset.getTime();start+=stepMs){
      const duration=Math.min(stepMs,centre.sunset.getTime()-start)/3600000;
      const instant=new Date(Math.min(start+stepMs/2,centre.sunset.getTime()));
      const metrics=getSolarMetrics(instant,originLat,originLng);
      if(metrics.elevation<=0)continue;
      for(let i=0;i<samples.length;i++)if(!shaded(samples[i],metrics))hours[i]+=duration;
    }
  }
  const averageSunHours=hours.reduce((s,v)=>s+v,0)/hours.length;
  const fourPlus=hours.filter(v=>v>=4).length;
  const terrainSampleCount=samples.filter(sample=>sample.terrainAvailable).length;
  return {
    areaM2,
    groundCoveragePercent:Math.min(100,(samples.length*spacing*spacing/areaM2)*100),
    sunlitNowPercent:(sunlit/samples.length)*100,
    averageSunHours,
    fourPlusHoursPercent:(fourPlus/samples.length)*100,
    groundSampleCount:samples.length,
    sampleSpacingMeters:spacing,
    terrainUsed:terrainSampleCount>0,
    terrainSampleCount,
    terrainCoveragePercent:(terrainSampleCount/samples.length)*100,
    terrainRayCoveragePercent:terrainRayEvaluations>0
      ? (terrainRayCoveredEvaluations/terrainRayEvaluations)*100
      : 0,
    vegetationShadeNowPercent:vegetationRayCoveredEvaluations>0
      ? (vegetationShadeNow/vegetationRayCoveredEvaluations)*100
      : 0,
    vegetationRayCoveragePercent:vegetationRayEvaluations>0
      ? (vegetationRayCoveredEvaluations/vegetationRayEvaluations)*100
      : 0,
    terrainResolutionMeters:surface?.dsm.cellsize ?? 0
  };
}
