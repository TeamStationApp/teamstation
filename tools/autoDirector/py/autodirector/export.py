"""Labels into datasets: YOLO and COCO for the detector, JSON Lines for the scorer.

Each role label turns its numbered boxes back into the detector's boxes at
full size, with the role as the class. A box the labeler rejected is dropped.
A frame where the labeler saw the ball but no box was drawn round it is left
out of the detector's data altogether: kept, it would teach the model that a
ball it should find is background.

Moment labels have their angle letters turned back into video ids, so the
scorer trains on angles and never on positions in a picture.

Test-game items never reach train or validation; they are exported on their
own, for the gold set.
"""

from __future__ import annotations

import json
import os
from collections import Counter
from pathlib import Path
from typing import Any

CLASSES = ["pitcher", "catcher", "batter", "fielder", "runner", "umpire", "otherPerson", "ball", "glove", "bat"]
LABEL_CLASS = {name: index for index, name in enumerate(CLASSES)} | {"coach": CLASSES.index("otherPerson")}
DROPPED = {"notAPerson", "notBall", "wrong"}
SPLIT_DIR = {"train": "train", "validation": "val"}
COCO_DIR = {"train": "train", "validation": "valid"}


def _batches(batches: Path, labels: Path, kind: str) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    """(item, label) for every labeled item of a kind, in batch order."""
    pairs = []
    for folder in sorted(batches.glob(f"{kind}-*")):
        answer = labels / f"{folder.name}.json"
        if not answer.exists():
            continue
        items = json.loads((folder / "batch.json").read_text())["items"]
        answered = {label["id"]: label for label in json.loads(answer.read_text())["labels"]}
        pairs += [(item, answered[item["id"]]) for item in items if item["id"] in answered]
    return pairs


def role_boxes(item: dict[str, Any], label: dict[str, Any]) -> list[tuple[int, list[float]]]:
    prior = {box["n"]: box for box in item["boxes"]}
    out = []
    for box in label["boxes"]:
        name = box["label"]
        if name in DROPPED:
            continue
        out.append((LABEL_CLASS[name], prior[box["n"]]["xyxy"]))
    return out


def yolo_line(cls: int, xyxy: list[float], width: int, height: int) -> str:
    x1, y1, x2, y2 = xyxy
    cx, cy = (x1 + x2) / 2 / width, (y1 + y2) / 2 / height
    return f"{cls} {cx:.6f} {cy:.6f} {(x2 - x1) / width:.6f} {(y2 - y1) / height:.6f}"


def _link(source: Path, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists() or target.is_symlink():
        target.unlink()
    os.symlink(source, target)


def export_roles(batches: Path, labels: Path, frames: Path, sizes: dict[str, list[int]], out: Path) -> dict[str, Any]:
    yolo, coco_root, gold = out / "yolo", out / "coco", out / "gold"
    counts: Counter[str] = Counter()
    per_class: Counter[str] = Counter()
    coco: dict[str, dict[str, Any]] = {
        split: {"images": [], "annotations": [], "categories": [{"id": i, "name": name} for i, name in enumerate(CLASSES)]}
        for split in COCO_DIR
    }
    gold_items = []
    for item, label in _batches(batches, labels, "roles"):
        width, height = sizes[item["id"]]
        boxes = role_boxes(item, label)
        if item["split"] == "test":
            gold_items.append({"id": item["id"], "boxes": [{"cls": CLASSES[c], "xyxy": b} for c, b in boxes]})
            counts["gold"] += 1
            continue
        if label["ballUnboxed"]:
            counts["leftOutBallUnboxed"] += 1
            continue
        split = item["split"]
        image = frames / f"{item['id']}.jpg"
        _link(image, yolo / "images" / SPLIT_DIR[split] / image.name)
        lines = [yolo_line(cls, xyxy, width, height) for cls, xyxy in boxes]
        target = yolo / "labels" / SPLIT_DIR[split] / f"{item['id']}.txt"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text("\n".join(lines) + ("\n" if lines else ""))
        _link(image, coco_root / COCO_DIR[split] / image.name)
        book = coco[split]
        image_id = len(book["images"])
        book["images"].append({"id": image_id, "file_name": image.name, "width": width, "height": height})
        for cls, (x1, y1, x2, y2) in boxes:
            book["annotations"].append(
                {"id": len(book["annotations"]), "image_id": image_id, "category_id": cls,
                 "bbox": [x1, y1, x2 - x1, y2 - y1], "area": (x2 - x1) * (y2 - y1), "iscrowd": 0}
            )  # fmt: skip
            per_class[f"{split}:{CLASSES[cls]}"] += 1
        counts[split] += 1
    for split, book in coco.items():
        folder = coco_root / COCO_DIR[split]
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "_annotations.coco.json").write_text(json.dumps(book))
    (yolo / "data.yaml").write_text(
        f"path: {yolo}\ntrain: images/train\nval: images/val\nnames:\n"
        + "".join(f"  {i}: {name}\n" for i, name in enumerate(CLASSES))
    )
    gold.mkdir(parents=True, exist_ok=True)
    (gold / "roles.json").write_text(json.dumps(gold_items))
    return {"frames": dict(counts), "boxes": dict(sorted(per_class.items()))}


def export_moments(batches: Path, labels: Path, out: Path) -> dict[str, int]:
    counts: Counter[str] = Counter()
    lines = []
    for item, label in _batches(batches, labels, "moments"):
        video = {angle["letter"]: angle["videoId"] for angle in item["angles"]}
        lines.append(
            json.dumps(
                {
                    "id": item["id"],
                    "gameId": item["gameId"],
                    "split": item["split"],
                    "wallMs": item["wallMs"],
                    "dense": item["dense"],
                    "angles": [angle["videoId"] for angle in item["angles"]],
                    "state": label["state"],
                    "ballZone": label["ballZone"],
                    "actionAngles": [video[letter] for letter in label["actionAngles"]],
                    "pick": video[label["pick"]],
                    "rule": label["rule"],
                    "confidence": label["confidence"],
                }
            )
        )
        counts[item["split"] + (":dense" if item["dense"] else "")] += 1
    out.mkdir(parents=True, exist_ok=True)
    (out / "moments.jsonl").write_text("\n".join(lines) + ("\n" if lines else ""))
    return dict(counts)
