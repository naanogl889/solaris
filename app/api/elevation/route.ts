import { NextRequest, NextResponse } from "next/server";
import { lonLatToUtm30, parseArcGrid } from "@/lib/elevation";
export const revalidate=86400;
function coordinate(value:string|null):number|null {if(value===null||value.trim()==="")return null;const n=Number(value);return Number.isFinite(n)?n:null;}
async function fetchGrid(endpoint:string,coverage:string,bbox:[number,number,number,number],width:number,height:number){
  const url=new URL(endpoint);const p=url.searchParams;
  p.set("SERVICE","WCS");p.set("VERSION","1.0.0");p.set("REQUEST","GetCoverage");p.set("COVERAGE",coverage);
  p.set("CRS","EPSG:25830");p.set("BBOX",bbox.map(v=>v.toFixed(2)).join(","));p.set("WIDTH",String(width));p.set("HEIGHT",String(height));p.set("FORMAT","ArcGrid");
  const response=await fetch(url.toString(),{headers:{Accept:"text/plain,application/arcgrid,*/*"},next:{revalidate:86400},signal:AbortSignal.timeout(20000)});
  if(!response.ok)throw new Error("WCS HTTP "+response.status);
  const body=await response.text();
  if(/ServiceException|ExceptionReport|ows:Exception/i.test(body.slice(0,1200)))throw new Error("WCS devolvió una excepción de cobertura.");
  return parseArcGrid(body);
}
export async function GET(request:NextRequest){
  const p=request.nextUrl.searchParams;
  const west=coordinate(p.get("west")),south=coordinate(p.get("south")),east=coordinate(p.get("east")),north=coordinate(p.get("north"));
  const buffer=coordinate(p.get("buffer"))??450;
  if([west,south,east,north].some(v=>v===null))return NextResponse.json({error:"Faltan coordenadas del área."},{status:400});
  if((west as number)<-9.5||(east as number)>4.5||(south as number)<35||(north as number)>44.5||(east as number)<=(west as number)||(north as number)<=(south as number)||(east as number)-(west as number)>0.02||(north as number)-(south as number)>0.02||buffer<100||buffer>600){
    return NextResponse.json({error:"La consulta de terreno está limitada a España peninsular y áreas urbanas pequeñas."},{status:400});
  }
  try{
    const a=lonLatToUtm30(west as number,south as number),b=lonLatToUtm30(east as number,north as number);
    const minX=Math.min(a.x,b.x)-buffer,maxX=Math.max(a.x,b.x)+buffer,minY=Math.min(a.y,b.y)-buffer,maxY=Math.max(a.y,b.y)+buffer;
    const cell=5,width=Math.ceil((maxX-minX)/cell),height=Math.ceil((maxY-minY)/cell);
    if(width<2||height<2||width>320||height>320)return NextResponse.json({error:"El área supera el tamaño máximo de análisis LiDAR."},{status:413});
    const bbox:[number,number,number,number]=[minX,minY,maxX,maxY];
    const [dtm,dsm]=await Promise.all([
      fetchGrid("https://servicios.idee.es/wcs-inspire/mdt","Elevacion25830_5",bbox,width,height),
      fetchGrid("https://wcs-mds.idee.es/mds","mds05",bbox,width,height)
    ]);
    if(dtm.cellsize>6||dsm.cellsize>6)throw new Error("El servicio devolvió una resolución inesperada.");
    return NextResponse.json({dtm,dsm,resolutionMeters:5,source:"IGN/CNIG · PNOA-LiDAR primera cobertura"},{headers:{"Cache-Control":"public, s-maxage=86400, stale-while-revalidate=604800"}});
  }catch(error){
    console.error("SOLARIS elevation WCS error:",error);
    return NextResponse.json({error:"Los servicios oficiales de terreno/LiDAR no están disponibles en este momento."},{status:503,headers:{"Retry-After":"30"}});
  }
}
