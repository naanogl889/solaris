#!/usr/bin/env python3
"""Build aligned 0.5 m COG shadow layers from a PNOA third-coverage NPC02 LAZ tile.

Requirements: PDAL with readers.las/filters.range/writers.gdal and GDAL with
the COG driver. No LAZ data is redistributed by this script.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

RESOLUTION = 0.5
NODATA = -9999.0
CRS = "EPSG:25830"
OFFICIAL_SOURCE = "https://centrodedescargas.cnig.es/CentroDescargas/catalogo.do?Serie=LIDA3"

LAYERS = {
    "dtm": ("Classification[2:2]", "idw", 2),
    "buildings": (
        "Classification[6:6],Classification[15:15],Classification[17:17],Classification[67:68]",
        "max",
        1,
    ),
    "vegetation": ("Classification[3:5]", "max", 1),
    "coverage": (
        "Classification[1:6],Classification[8:12],Classification[14:17],Classification[64:70]",
        "count",
        0,
    ),
}


def run(command: list[str], *, capture: bool = True) -> str:
    try:
        completed = subprocess.run(
            command,
            check=True,
            text=True,
            stdout=subprocess.PIPE if capture else None,
            stderr=subprocess.PIPE if capture else None,
        )
    except FileNotFoundError as exc:
        raise RuntimeError(f"No se encuentra el ejecutable requerido: {command[0]}") from exc
    except subprocess.CalledProcessError as exc:
        details = (exc.stderr or exc.stdout or "").strip()
        raise RuntimeError(f"Falló {' '.join(command[:3])}: {details}") from exc
    return completed.stdout or ""


def recursive_find_bounds(value: Any) -> dict[str, float] | None:
    if isinstance(value, dict):
        keys = {str(k).lower(): v for k, v in value.items()}
        group = ("minx", "miny", "maxx", "maxy")
        if all(key in keys for key in group):
            try:
                result = {key: float(keys[key]) for key in group}
                if result["minx"] < result["maxx"] and result["miny"] < result["maxy"]:
                    return result
            except (TypeError, ValueError):
                pass
        for nested in value.values():
            found = recursive_find_bounds(nested)
            if found:
                return found
    elif isinstance(value, list):
        for nested in value:
            found = recursive_find_bounds(nested)
            if found:
                return found
    return None

def recursive_strings(value: Any):
    if isinstance(value, dict):
        for key, nested in value.items():
            yield str(key)
            yield from recursive_strings(nested)
    elif isinstance(value, list):
        for nested in value:
            yield from recursive_strings(nested)
    elif isinstance(value, str):
        yield value


def inspect_source(path: Path) -> tuple[dict[str, float], dict[str, Any]]:
    raw = run(["pdal", "info", "--metadata", str(path)])
    try:
        info = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise RuntimeError("PDAL no devolvió un resumen JSON válido.") from exc

    bounds = recursive_find_bounds(info)
    if not bounds:
        raise RuntimeError("No se pudieron leer los límites espaciales del LAZ.")
    metadata_text = " ".join(recursive_strings(info)).lower()
    # PNOA serves each tile in its own UTM zone: Mairena/Tomares (west of
    # -6 degrees) arrive as EPSG:25829 and must be reprojected to the
    # EPSG:25830 grid SOLARIS consumes. Accept only those two CRS.
    if "25830" in metadata_text:
        source_crs = "EPSG:25830"
    elif "25829" in metadata_text:
        source_crs = "EPSG:25829"
    else:
        raise RuntimeError(
            "El LAZ no declara EPSG:25829 ni EPSG:25830 en sus metadatos. "
            "Verifica el CRS del bloque PNOA antes de procesarlo."
        )
    info["_solaris_source_crs"] = source_crs
    return bounds, info


def transform_bounds_to_25830(bounds, source_crs):
    if source_crs == CRS:
        return bounds
    try:
        from osgeo import osr
    except ImportError as exc:
        raise RuntimeError("Se necesita GDAL (osgeo) para reproyectar los límites H29 a H30.") from exc
    source = osr.SpatialReference(); source.ImportFromEPSG(int(source_crs.split(":")[1]))
    target = osr.SpatialReference(); target.ImportFromEPSG(25830)
    source.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    target.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    transform = osr.CoordinateTransformation(source, target)
    xs = [bounds["minx"], (bounds["minx"] + bounds["maxx"]) / 2, bounds["maxx"]]
    ys = [bounds["miny"], (bounds["miny"] + bounds["maxy"]) / 2, bounds["maxy"]]
    points = [transform.TransformPoint(x, y) for x in xs for y in ys]
    return {
        "minx": min(point[0] for point in points),
        "miny": min(point[1] for point in points),
        "maxx": max(point[0] for point in points),
        "maxy": max(point[1] for point in points),
    }


def snap_bounds(bounds: dict[str, float]) -> dict[str, float]:
    return {
        "minx": math.floor(bounds["minx"] / RESOLUTION) * RESOLUTION,
        "miny": math.floor(bounds["miny"] / RESOLUTION) * RESOLUTION,
        "maxx": math.ceil(bounds["maxx"] / RESOLUTION) * RESOLUTION,
        "maxy": math.ceil(bounds["maxy"] / RESOLUTION) * RESOLUTION,
    }


def pdal_pipeline(
    source: Path,
    output: Path,
    bounds: dict[str, float],
    classification_limits: str,
    output_type: str,
    window_size: int,
    source_crs: str = CRS,
) -> None:
    bounds_arg = (
        f"([{bounds['minx']:.2f},{bounds['maxx']:.2f}],"
        f"[{bounds['miny']:.2f},{bounds['maxy']:.2f}])"
    )
    stages = [{"type": "readers.las", "filename": str(source)}]
    if source_crs != CRS:
        stages.append({
            "type": "filters.reprojection",
            "in_srs": source_crs,
            "out_srs": CRS,
        })
    stages.append({"type": "filters.range", "limits": classification_limits})
    pipeline = {
        "pipeline": stages + [
            {
                "type": "writers.gdal",
                "filename": str(output),
                "gdaldriver": "GTiff",
                "dimension": "Z",
                "resolution": RESOLUTION,
                "radius": 0.75,
                "output_type": output_type,
                "data_type": "float",
                "nodata": NODATA,
                "bounds": bounds_arg,
                "window_size": window_size,
            },
        ]
    }
    pipeline_file = output.with_suffix(output.suffix + ".pipeline.json")
    pipeline_file.write_text(json.dumps(pipeline, indent=2), encoding="utf-8")
    try:
        run(["pdal", "pipeline", str(pipeline_file)], capture=False)
    finally:
        pipeline_file.unlink(missing_ok=True)


def gdal_metadata(path: Path) -> dict[str, Any]:
    raw = run(["gdalinfo", "-json", str(path)])
    try:
        info = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"gdalinfo no devolvió JSON válido para {path.name}.") from exc
    size = info.get("size")
    transform = info.get("geoTransform")
    wkt = str((info.get("coordinateSystem") or {}).get("wkt", ""))
    if not isinstance(size, list) or len(size) != 2 or not isinstance(transform, list) or len(transform) < 6:
        raise RuntimeError(f"Metadatos raster incompletos en {path.name}.")
    if "25830" not in wkt:
        raise RuntimeError(f"{path.name} no conserva EPSG:25830.")
    if abs(float(transform[1]) - RESOLUTION) > 0.001 or abs(float(transform[5]) + RESOLUTION) > 0.001:
        raise RuntimeError(f"{path.name} no tiene resolución de 0,5 m.")
    left = float(transform[0])
    top = float(transform[3])
    right = left + int(size[0]) * RESOLUTION
    bottom = top - int(size[1]) * RESOLUTION
    return {
        "size": size,
        "geoTransform": transform,
        "bounds": [left, bottom, right, top],
        "wkt": wkt,
    }


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def validate_aligned(metadata: dict[str, dict[str, Any]]) -> list[float]:
    first = metadata["dtm"]
    reference_size = first["size"]
    reference_bounds = first["bounds"]
    for name, info in metadata.items():
        if info["size"] != reference_size:
            raise RuntimeError(f"Las capas no tienen el mismo tamaño: {name}.")
        if any(abs(a - b) > 0.01 for a, b in zip(info["bounds"], reference_bounds)):
            raise RuntimeError(f"Las capas no están alineadas espacialmente: {name}.")
    return reference_bounds


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("laz", type=Path, help="Fichero LAZ PNOA de tercera cobertura.")
    parser.add_argument("--classification", choices=["NPC02"], required=True,
                        help="Confirma que el fichero descargado corresponde a la clasificación NPC02.")
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--public-base-url", required=True,
                        help="URL HTTPS pública del directorio donde se alojarán los COG.")
    parser.add_argument("--tile-id", help="Identificador estable del tile; por defecto, nombre del LAZ.")
    parser.add_argument("--acquisition-start")
    parser.add_argument("--acquisition-end")
    args = parser.parse_args()

    source = args.laz.expanduser().resolve()
    output_dir = args.output_dir.expanduser().resolve()
    if not source.is_file() or source.suffix.lower() != ".laz":
        parser.error("Indica un fichero .laz existente.")
    if not re.match(r"^https://", args.public_base_url, re.IGNORECASE):
        parser.error("--public-base-url debe ser HTTPS.")
    for executable in ("pdal", "gdalinfo", "gdal_translate"):
        if not shutil.which(executable):
            parser.error(f"No se encuentra {executable} en PATH.")

    tile_id = args.tile_id or source.stem
    if not re.fullmatch(r"[A-Za-z0-9._-]{3,100}", tile_id):
        parser.error("--tile-id sólo puede contener letras, números, punto, guion y guion bajo.")

    output_dir.mkdir(parents=True, exist_ok=True)
    temp_dir = output_dir / ".tmp" / tile_id
    temp_dir.mkdir(parents=True, exist_ok=True)
    public_base = args.public_base_url.rstrip("/")

    source_bounds, source_info = inspect_source(source)
    source_crs = source_info.get("_solaris_source_crs", CRS)
    snapped = snap_bounds(transform_bounds_to_25830(source_bounds, source_crs))
    source_hash = sha256(source)
    print(f"Tile: {tile_id}")
    print(f"Clasificación declarada: {args.classification}")
    print(f"CRS origen: {source_crs} · CRS salida: {CRS} · resolución de salida: {RESOLUTION} m")
    print(f"SHA-256 LAZ: {source_hash}")

    final_paths: dict[str, Path] = {}
    metadata: dict[str, dict[str, Any]] = {}

    for layer, (limits, output_type, window_size) in LAYERS.items():
        intermediate = temp_dir / f"{tile_id}.{layer}.tif"
        final = output_dir / f"{tile_id}.{layer}.cog.tif"
        print(f"Procesando {layer}: {limits} → {output_type}")
        pdal_pipeline(source, intermediate, snapped, limits, output_type, window_size, source_crs)
        translate = ["gdal_translate", "-q", "-of", "COG"]
        if layer == "coverage":
            # Point counts only need >0 semantics; Byte keeps COGs small
            # enough for free-tier object storage. Counts cap at 255.
            translate += ["-ot", "Byte", "-a_nodata", "0",
                          "-co", "PREDICTOR=2"]
        else:
            translate += ["-co", "PREDICTOR=FLOATING_POINT"]
        translate += [
            "-co", "COMPRESS=DEFLATE",
            "-co", "BLOCKSIZE=512",
            "-co", "RESAMPLING=AVERAGE",
            str(intermediate), str(final),
        ]
        run(translate)
        intermediate.unlink(missing_ok=True)
        metadata[layer] = gdal_metadata(final)
        final_paths[layer] = final

    bounds = validate_aligned(metadata)
    urls = {
        layer: f"{public_base}/{final_paths[layer].name}"
        for layer in LAYERS
    }
    tile = {
        "id": tile_id,
        "bounds": bounds,
        "crs": CRS,
        "resolutionMeters": RESOLUTION,
        "classification": args.classification,
        "acquisitionStart": args.acquisition_start,
        "acquisitionEnd": args.acquisition_end,
        "sourceFile": source.name,
        "sourceSha256": source_hash,
        "sourceCrs": source_crs,
        "cogSha256": {layer: sha256(final_paths[layer]) for layer in LAYERS},
        "urls": urls,
    }

    manifest_path = output_dir / "manifest.json"
    if manifest_path.exists():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if (
            manifest.get("dataset") != "PNOA-LiDAR-3" or
            manifest.get("classification") != "NPC02" or
            manifest.get("crs") != CRS or
            manifest.get("resolutionMeters") != RESOLUTION
        ):
            raise RuntimeError("El manifiesto existente tiene un esquema o procedencia incompatible.")
        manifest["tiles"] = [old for old in manifest.get("tiles", []) if old.get("id") != tile_id]
    else:
        manifest = {
            "schemaVersion": 1,
            "dataset": "PNOA-LiDAR-3",
            "coverageYears": "2022-2025",
            "classification": "NPC02",
            "crs": CRS,
            "resolutionMeters": RESOLUTION,
            "verticalDatum": "orthometric",
            "source": OFFICIAL_SOURCE,
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "tiles": [],
        }

    manifest["generatedAt"] = datetime.now(timezone.utc).isoformat()
    manifest["tiles"].append(tile)
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    shutil.rmtree(temp_dir, ignore_errors=True)

    print("\nCapas COG generadas y alineadas:")
    for layer, path in final_paths.items():
        print(f"  {layer}: {path} ({path.stat().st_size / (1024 * 1024):.1f} MiB)")
    print(f"  manifest: {manifest_path}")
    print("\nPublica los cuatro COG y el manifiesto en el almacenamiento indicado.")
    print("No se ha descargado ni publicado ningún dato original de PNOA.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (RuntimeError, ValueError, OSError, json.JSONDecodeError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        raise SystemExit(2)
