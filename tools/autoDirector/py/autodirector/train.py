"""Training: the detector from the role labels, the scorer from the moments.

The detector is Ultralytics YOLO fine-tuned from ``yolo11m.pt`` on the ten
baseball classes, with RF-DETR (Apache-2.0) trained on the same split as a
baseline for the licensing decision. YOLO is then exported to a TensorRT FP16
engine for the RTX 4000 Ada.

The scorer is trained on feature rows the fine-tuned detector makes around
every labeled moment — the same rows ``direct`` makes for a whole game.
"""

from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Iterable

import numpy as np

from .ballpath import read_paths
from .features import angle_features, window
from .frames import BatchDetector
from .scorer import Example
from .timing import media_sec

YOLO_BASE = "yolo11m.pt"
IMGSZ = 1280
EPOCHS = 120
PATIENCE = 20


def moments_of(path: Path) -> list[dict[str, Any]]:
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def examples(
    moments: Iterable[dict[str, Any]],
    manifest: dict[str, Any],
    rows_for: Callable[[dict[str, Any], float], np.ndarray],
) -> list[Example]:
    """One example per moment, each angle's row made by ``rows_for(angle, media_sec)``."""
    angles = {angle["videoId"]: angle for game in manifest["games"] for angle in game["angles"]}
    out = []
    for moment in moments:
        present = [angles[video] for video in moment["angles"] if video in angles]
        rows = {angle["videoId"]: rows_for(angle, media_sec(angle, moment["wallMs"])) for angle in present}
        out.append(
            Example(
                moment_id=moment["id"],
                game_id=moment["gameId"],
                split=moment["split"],
                rows=rows,
                slots={angle["videoId"]: angle["slot"] for angle in present},
                state=moment["state"],
                zone=moment["ballZone"],
                action=list(moment["actionAngles"]),
                pick=moment["pick"],
            )
        )
    return out


def detector_rows(
    detector: BatchDetector,
    frames_at: Callable[[Path, float, BatchDetector], list[Any]],
    angles_dir: Path,
    paths_dir: Path | None = None,
) -> Callable[[dict[str, Any], float], np.ndarray]:
    """Rows from the fine-tuned detector over a window of each angle's video, with its ball paths."""
    paths: dict[str, list[dict[str, object]]] = {}

    def rows_for(angle: dict[str, Any], at: float) -> np.ndarray:
        frames = frames_at(angles_dir / f"{angle['videoId']}.mp4", at, detector)
        if paths_dir is not None and angle["videoId"] not in paths:
            paths[angle["videoId"]] = read_paths(paths_dir / f"{angle['videoId']}.jsonl")
        return angle_features(window(frames, at), paths=paths.get(angle["videoId"], []), at_sec=at)

    return rows_for


def cached_rows(
    rows_for: Callable[[dict[str, Any], float], np.ndarray], cache: Path
) -> Callable[[dict[str, Any], float], np.ndarray]:
    """The same rows, kept on disk so a rerun of training does not re-detect."""
    cache.mkdir(parents=True, exist_ok=True)

    def cached(angle: dict[str, Any], at: float) -> np.ndarray:
        path = cache / f"{angle['videoId']}-{round(at * 1000)}.npy"
        if path.exists():
            return np.load(path)
        row = rows_for(angle, at)
        np.save(path, row)
        return row

    return cached


def warm(moments: list[dict[str, Any]], manifest: dict[str, Any], rows_for: Callable[[dict[str, Any], float], np.ndarray], workers: int = 6) -> int:
    """Makes every moment's rows in parallel decodes, so training reads them from the cache."""
    angles = {angle["videoId"]: angle for game in manifest["games"] for angle in game["angles"]}
    jobs = [(angles[video], media_sec(angles[video], moment["wallMs"])) for moment in moments for video in moment["angles"] if video in angles]
    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(lambda job: rows_for(*job), jobs))
    return len(jobs)


def train_yolo(data_yaml: Path, out: Path) -> dict[str, Any]:  # pragma: no cover - GPU training
    from ultralytics import YOLO

    model = YOLO(YOLO_BASE)
    model.train(
        data=str(data_yaml), imgsz=IMGSZ, epochs=EPOCHS, patience=PATIENCE, batch=8, device=0, workers=6,
        project=str(out), name="yolo", exist_ok=True, plots=True, seed=20261128,
    )  # fmt: skip
    best = out / "yolo" / "weights" / "best.pt"
    metrics = YOLO(str(best)).val(data=str(data_yaml), imgsz=IMGSZ, device=0, split="val")
    return {"weights": str(best), "map50": float(metrics.box.map50), "map50_95": float(metrics.box.map),
            "perClassMap50_95": {name: float(v) for name, v in zip(metrics.names.values(), metrics.box.maps)}}  # fmt: skip


def export_engine(weights: Path) -> str:  # pragma: no cover - GPU export
    from ultralytics import YOLO

    return str(YOLO(str(weights)).export(format="engine", half=True, imgsz=IMGSZ, device=0, batch=24, dynamic=True))


def train_rfdetr(coco_dir: Path, out: Path) -> dict[str, Any]:  # pragma: no cover - GPU training
    from rfdetr import RFDETRBase

    model = RFDETRBase()
    model.train(dataset_dir=str(coco_dir), epochs=40, batch_size=4, grad_accum_steps=4, lr=1e-4, output_dir=str(out / "rfdetr"), resolution=1232)
    results = json.loads((out / "rfdetr" / "results.json").read_text()) if (out / "rfdetr" / "results.json").exists() else {}
    return {"weights": str(out / "rfdetr" / "checkpoint_best_total.pth"), "results": results}
