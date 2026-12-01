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

Role labels are the scene-first pass's, with every box the Opus panel voted on
taking the vote (``labels/votes.json``, from ``labeling vote``). Every real
ball is a ``ball``, game ball or not, because the detector cannot see context;
whether it is the game ball is counted but not a class. A frame where the
first pass, or two of the panel's three methods, saw a real ball with no box
is left out.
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


INSIDE = 0.8


def _inside(small: list[float], large: list[float]) -> float:
    """How much of ``small`` lies within ``large``, from 0 to 1."""
    w = min(small[2], large[2]) - max(small[0], large[0])
    h = min(small[3], large[3]) - max(small[1], large[1])
    area = (small[2] - small[0]) * (small[3] - small[1])
    return 0.0 if w <= 0 or h <= 0 or area <= 0 else w * h / area


def role_boxes(item: dict[str, Any], label: dict[str, Any]) -> list[tuple[int, list[float]]]:
    """The labeled boxes, with rejected ones dropped and doubles merged.

    The detector sometimes boxes one person twice, a part inside the whole, and
    the labeler rightly names both the same. A box mostly inside a larger box
    of the same class is the same thing, so only the larger is kept.
    """
    prior = {box["n"]: box for box in item["boxes"]}
    kept: list[tuple[int, list[float]]] = []
    boxes = [(LABEL_CLASS[box["label"]], prior[box["n"]]["xyxy"]) for box in label["boxes"] if box["label"] not in DROPPED]
    area = lambda xyxy: (xyxy[2] - xyxy[0]) * (xyxy[3] - xyxy[1])  # noqa: E731
    for cls, xyxy in sorted(boxes, key=lambda one: area(one[1]), reverse=True):
        if any(other == cls and _inside(xyxy, larger) >= INSIDE for other, larger in kept):
            continue
        kept.append((cls, xyxy))
    order = {tuple(xyxy): index for index, (_, xyxy) in enumerate(boxes)}
    return sorted(kept, key=lambda one: order[tuple(one[1])])


def yolo_line(cls: int, xyxy: list[float], width: int, height: int) -> str:
    x1, y1, x2, y2 = xyxy
    cx, cy = (x1 + x2) / 2 / width, (y1 + y2) / 2 / height
    return f"{cls} {cx:.6f} {cy:.6f} {(x2 - x1) / width:.6f} {(y2 - y1) / height:.6f}"


def _link(source: Path, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists() or target.is_symlink():
        target.unlink()
    os.symlink(source, target)


def with_votes(label: dict[str, Any], frame_vote: dict[str, Any] | None) -> tuple[dict[str, Any], int]:
    """A first-pass role label with the panel's voted boxes laid over it, and how many boxes the vote set."""
    if not frame_vote:
        return label, 0
    voted = frame_vote["boxes"]
    boxes = []
    for box in label["boxes"]:
        won = voted.get(str(box["n"]))
        if won is None:
            boxes.append(box)
            continue
        boxes.append({"n": box["n"], "label": won["label"], "confidence": won["confidence"],
                      **({"gameBall": won["gameBall"]} if "gameBall" in won else {})})  # fmt: skip
    unboxed = label["ballsUnboxed"] or ([{"fromVote": True}] if frame_vote.get("ballsUnboxed") else [])
    return {**label, "boxes": boxes, "ballsUnboxed": unboxed}, sum(str(box["n"]) in voted for box in label["boxes"])


def export_roles(
    batches: Path, labels: Path, frames: Path, sizes: dict[str, list[int]], out: Path, gold_roles: dict[str, dict[str, str]] | None = None,
    games: set[str] | None = None, votes: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """The YOLO and COCO datasets, and the test frames' boxes for scoring the detector.

    A box the panel voted on takes the vote. A test frame Paul decided in the gold review
    is scored against his answer per box, which wins over the vote and may rename a box
    (a "bat" that is a glove); the rest keep the labels.
    """
    yolo, coco_root, gold = out / "yolo", out / "coco", out / "gold"
    counts: Counter[str] = Counter()
    per_class: Counter[str] = Counter()
    coco: dict[str, dict[str, Any]] = {
        split: {"images": [], "annotations": [], "categories": [{"id": i, "name": name} for i, name in enumerate(CLASSES)]}
        for split in COCO_DIR
    }
    gold_items = []
    for item, label in _batches(batches, labels, "roles"):
        if games is not None and item["gameId"] not in games:
            counts["leftOutGameDropped"] += 1
            continue
        width, height = sizes[item["id"]]
        label, voted = with_votes(label, (votes or {}).get(item["id"]))
        if voted:
            counts["boxesFromVote"] += voted
        for box in label["boxes"]:
            if box["label"] == "ball":
                counts["gameBall" if box.get("gameBall") else "otherBall"] += 1
        if item["split"] == "test" and gold_roles and item["id"] in gold_roles:
            label = {**label, "boxes": [{"n": int(n), "label": value} for n, value in gold_roles[item["id"]].items()]}
            counts["goldFromPaul"] += 1
        boxes = role_boxes(item, label)
        if item["split"] == "test":
            gold_items.append({"id": item["id"], "boxes": [{"cls": CLASSES[c], "xyxy": b} for c, b in boxes]})
            counts["gold"] += 1
            continue
        if label["ballsUnboxed"]:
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


def export_moments(batches: Path, labels: Path, out: Path, games: set[str] | None = None) -> dict[str, int]:
    """Moments with letters mapped back to video ids.

    A moment relabeled from its ball-path picture (kind ``plays``) takes that label's state, zone,
    pick and rule, with the pick put first among the angles that show the action.
    """
    counts: Counter[str] = Counter()
    lines = []
    plays = {item["id"]: label for item, label in _batches(batches, labels, "plays")}
    for item, label in _batches(batches, labels, "moments"):
        if games is not None and item["gameId"] not in games:
            counts["leftOutGameDropped"] += 1
            continue
        video = {angle["letter"]: angle["videoId"] for angle in item["angles"]}
        if item["id"] in plays:
            play = plays[item["id"]]
            action = [play["pick"]] + [letter for letter in label["actionAngles"] if letter != play["pick"]]
            label = {**label, **{key: play[key] for key in ("state", "ballZone", "pick", "rule", "confidence")}, "actionAngles": action}
            counts["relabeledFromPaths"] += 1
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
