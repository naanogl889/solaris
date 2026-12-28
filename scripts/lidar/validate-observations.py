#!/usr/bin/env python3
"""Score SOLARIS direct-sun predictions against manually observed field labels.

Input CSV columns:
observed_at,longitude,latitude,observed_direct_sun,predicted_direct_sun,
prediction_source,resolution_m,observer_note
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import sys
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path
from typing import Any


def parse_bool(value: str) -> bool:
    normalized = value.strip().lower()
    if normalized in {"1", "true", "yes", "y", "sun", "sol", "sunny", "direct"}:
        return True
    if normalized in {"0", "false", "no", "n", "shade", "sombra", "shaded"}:
        return False
    raise ValueError(f"Etiqueta booleana no reconocida: {value!r}")


def validate_datetime(value: str) -> None:
    try:
        parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError(f"Fecha/hora inválida: {value!r}") from exc
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise ValueError(f"La fecha debe incluir zona horaria: {value!r}")


def safe_ratio(numerator: int, denominator: int) -> float | None:
    return numerator / denominator if denominator else None


def score(rows: list[dict[str, Any]]) -> dict[str, Any]:
    tp = sum(row["observed"] and row["predicted"] for row in rows)
    tn = sum(not row["observed"] and not row["predicted"] for row in rows)
    fp = sum(not row["observed"] and row["predicted"] for row in rows)
    fn = sum(row["observed"] and not row["predicted"] for row in rows)
    accuracy = safe_ratio(tp + tn, len(rows))
    precision = safe_ratio(tp, tp + fp)
    recall = safe_ratio(tp, tp + fn)
    specificity = safe_ratio(tn, tn + fp)
    balanced = (
        (recall + specificity) / 2
        if recall is not None and specificity is not None else None
    )
    return {
        "observations": len(rows),
        "confusion_matrix": {
            "true_sun": tp,
            "true_shade": tn,
            "false_sun": fp,
            "false_shade": fn,
        },
        "accuracy": accuracy,
        "precision_sun": precision,
        "recall_sun": recall,
        "specificity_shade": specificity,
        "balanced_accuracy": balanced,
        "false_sun_rate_on_shaded_points": safe_ratio(fp, fp + tn),
        "false_shade_rate_on_sunny_points": safe_ratio(fn, fn + tp),
        "minimum_recommended_observations": 30,
        "sample_status": "sufficient_for_initial_review" if len(rows) >= 30 else "insufficient_sample",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True, help="CSV export from SOLARIS field observations.")
    parser.add_argument("--output", type=Path, help="Optional JSON report path.")
    args = parser.parse_args()
    if not args.input.is_file():
        parser.error(f"No existe el CSV: {args.input}")

    with args.input.open("r", encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        required = {
            "observed_at", "longitude", "latitude", "observed_direct_sun",
            "predicted_direct_sun", "prediction_source", "resolution_m",
        }
        missing = required - set(reader.fieldnames or [])
        if missing:
            parser.error("Faltan columnas: " + ", ".join(sorted(missing)))
        rows: list[dict[str, Any]] = []
        for line, item in enumerate(reader, start=2):
            try:
                validate_datetime(item["observed_at"])
                longitude = float(item["longitude"])
                latitude = float(item["latitude"])
                resolution = float(item["resolution_m"])
                if not all(map(math.isfinite, (longitude, latitude, resolution))):
                    raise ValueError("Coordenadas/resolución no finitas.")
                if not (-180 <= longitude <= 180 and -90 <= latitude <= 90 and resolution > 0):
                    raise ValueError("Coordenadas/resolución fuera de rango.")
                rows.append({
                    "observed": parse_bool(item["observed_direct_sun"]),
                    "predicted": parse_bool(item["predicted_direct_sun"]),
                    "source": (item.get("prediction_source") or "unknown").strip(),
                    "resolution_m": resolution,
                    "vegetation_potential": parse_bool(item.get("vegetation_potential", "false")),
                })
            except (TypeError, ValueError, KeyError) as exc:
                raise SystemExit(f"Fila {line}: {exc}") from exc

    if not rows:
        raise SystemExit("El CSV no contiene observaciones válidas.")

    eligible_rows = [row for row in rows if not row["vegetation_potential"]]
    report: dict[str, Any] = {
        "generated_at": datetime.now().astimezone().isoformat(),
        "observations_total": len(rows),
        "observations_excluded_for_potential_vegetation": len(rows) - len(eligible_rows),
        "overall_building_model_score": score(eligible_rows),
        "by_source": {},
        "by_resolution_m": {},
        "note": (
            "Las observaciones de campo son etiquetas humanas. "
            "Revisar la hora, ubicación, cielo despejado y cambios temporales antes de "
            "atribuir errores al modelo. Un mínimo de 30 muestras es sólo un umbral "
            "inicial, no una validación estadística definitiva."
        ),
    }
    by_source: dict[str, list[dict[str, Any]]] = defaultdict(list)
    by_resolution: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in eligible_rows:
        by_source[row["source"]].append(row)
        key = f'{row["resolution_m"]:.2f} m'
        by_resolution[key].append(row)
    report["by_source"] = {key: score(values) for key, values in sorted(by_source.items())}
    report["by_resolution_m"] = {key: score(values) for key, values in sorted(by_resolution.items())}

    rendered = json.dumps(report, indent=2, ensure_ascii=False)
    if args.output:
        args.output.write_text(rendered + "\n", encoding="utf-8")
    print(rendered)
    if len(eligible_rows) < 30:
        print("\nAVISO: muestra insuficiente para una validación inicial del modelo de edificios (menos de 30 observaciones válidas tras excluir oclusión vegetal).", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
