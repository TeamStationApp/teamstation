"""Batches of forty pictures, each with what the labeler needs to answer.

A batch is a directory: the pictures, and ``batch.json`` listing each item
with its prior boxes (role) or its angles by letter (moment). The labeler
answers by box number and angle letter, which the validator can check against
this file, and the export turns back into boxes and video ids.
"""

from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import Any, Iterable, Sequence

BATCH_SIZE = 40


def chunks(items: Sequence[Any], size: int = BATCH_SIZE) -> list[Sequence[Any]]:
    return [items[i : i + size] for i in range(0, len(items), size)]


def write_batches(
    kind: str,
    items: Sequence[dict[str, Any]],
    pictures: Path,
    out: Path,
    size: int = BATCH_SIZE,
    first: int = 1,
) -> list[Path]:
    """``items[i]["image"]`` names a file in ``pictures``; each batch gets its own copies, numbered from ``first``."""
    if kind not in ("roles", "moments", "plays"):
        raise ValueError(f"unknown batch kind {kind}")
    written: list[Path] = []
    for number, group in enumerate(chunks(items, size), start=first):
        folder = out / f"{kind}-{number:04d}"
        folder.mkdir(parents=True, exist_ok=True)
        for item in group:
            shutil.copyfile(pictures / item["image"], folder / item["image"])
        (folder / "batch.json").write_text(
            json.dumps({"batch": folder.name, "kind": kind, "items": list(group)}, indent=1, ensure_ascii=False) + "\n"
        )
        written.append(folder)
    return written


def role_item(frame_id: str, image: str, boxes: Iterable[dict[str, Any]], meta: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": frame_id,
        "image": image,
        "boxes": [{"n": n, **box} for n, box in enumerate(boxes, start=1)],
        **meta,
    }


def moment_item(moment_id: str, image: str, angles: Sequence[dict[str, Any]], meta: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": moment_id,
        "image": image,
        "angles": [
            {"letter": chr(ord("A") + i), "videoId": angle["videoId"], "slot": angle["slot"]}
            for i, angle in enumerate(angles)
        ],
        **meta,
    }
