import {
  createLocalBuildingShadowIndex,
  getSolarMetrics,
  isLocalPointInsideBuildingFootprint,
  isLocalPointInBuildingShadow,
  type BuildingFeature
} from "@/lib/solar";
import { isSurfaceShadowedAtUtm, lonLatToUtm30, type ElevationGrid } from "@/lib/elevation";

export type AreaExposureResult = {
  areaM2: number;
  groundCoveragePercent: number;
  sunlitNowPercent: number;
  averageSunHours: number;
  fourPlusHoursPercent: number;
  groundSampleCount: number;
  sampleSpacingMeters: number;
  terrainUsed: boolean;
};
export type AreaExposureSurface = { dtm: ElevationGrid; dsm: ElevationGrid };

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
  let sum=0;
  for(let i=0;i<ring.length;i++){const n=(i+1)%ring.length;sum+=ring[i].x*ring[n].y-ring[n].x*ring[i].y;}
  return Math.abs(sum)/2;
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
  const areaM2=areaOf(ring);
  if(!Number.isFinite(areaM2)||areaM2<8||areaM2>25000)return null;
  const xs=ring.map(p=>p.x),ys=ring.map(p=>p.y);
  const minX=Math.min(...xs),maxX=Math.max(...xs),minY=Math.min(...ys),maxY=Math.max(...ys);
  if(maxX-minX>600||maxY-minY>600)return null;
  const spacing=Math.max(2,Math.sqrt(((maxX-minX)*(maxY-minY))/360));
  const buildingIndex=createLocalBuildingShadowIndex(buildings,originLng,originLat);
  const samples:Array<{lng:number;lat:number;x:number;y:number;localX:number;localY:number}>=[];
  for(let y=minY+spacing/2;y<maxY;y+=spacing){
    for(let x=minX+spacing/2;x<maxX;x+=spacing){
      if(!inside(x,y,ring))continue;
      const lng=originLng+x/(111320*Math.cos(originLat*Math.PI/180)),lat=originLat+y/110574;
      if(isLocalPointInsideBuildingFootprint(x,y,buildingIndex))continue;
      const utm=surface?lonLatToUtm30(lng,lat):{x:0,y:0};
      samples.push({lng,lat,x:utm.x,y:utm.y,localX:x,localY:y});
      if(samples.length>=450)break;
    }
    if(samples.length>=450)break;
  }
  if(!samples.length)return null;
  const centre=getSolarMetrics(dateTime,originLat,originLng);
  const shaded=(sample:typeof samples[number],metrics:ReturnType<typeof getSolarMetrics>)=>{
    const raster=surface?isSurfaceShadowedAtUtm(sample.x,sample.y,metrics.azimuth,metrics.elevation,surface.dtm,surface.dsm,400):null;
    return raster===true||isLocalPointInBuildingShadow(sample.localX,sample.localY,buildingIndex,metrics,400);
  };
  let sunlit=0;
  if(centre.elevation>0)for(const sample of samples)if(!shaded(sample,centre))sunlit++;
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
  return {
    areaM2,
    groundCoveragePercent:Math.min(100,(samples.length*spacing*spacing/areaM2)*100),
    sunlitNowPercent:(sunlit/samples.length)*100,
    averageSunHours,
    fourPlusHoursPercent:(fourPlus/samples.length)*100,
    groundSampleCount:samples.length,
    sampleSpacingMeters:spacing,
    terrainUsed:Boolean(surface)
  };
}
