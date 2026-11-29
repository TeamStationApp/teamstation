"""Boxes a COCO-pretrained YOLO finds before anybody labels a frame.

COCO already knows ``person``, ``sports ball``, ``baseball bat`` and
``baseball glove``, so the labeler only has to say which person is the
pitcher, not draw where the pitcher is. A ball is a few pixels at 1080p, so
the frame is also run as four overlapping quarter tiles at full size, and
boxes found twice are merged by IoU.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol, Sequence

from PIL import Image

KEEP = {0: "person", 32: "sports ball", 34: "baseball bat", 35: "baseball glove"}
MIN_CONFIDENCE = {"person": 0.3, "sports ball": 0.15, "baseball bat": 0.25, "baseball glove": 0.25}
MERGE_IOU = 0.5
TILE_OVERLAP = 0.15


@dataclass(frozen=True)
class Box:
    cls: str
    conf: float
    x1: float
    y1: float
    x2: float
    y2: float

    def area(self) -> float:
        return max(0.0, self.x2 - self.x1) * max(0.0, self.y2 - self.y1)


class Detector(Protocol):
    def detect(self, image: Image.Image) -> list[tuple[int, float, tuple[float, float, float, float]]]:
        """(COCO class id, confidence, (x1, y1, x2, y2) in the image's pixels)."""
        ...


def iou(a: Box, b: Box) -> float:
    w = min(a.x2, b.x2) - max(a.x1, b.x1)
    h = min(a.y2, b.y2) - max(a.y1, b.y1)
    if w <= 0 or h <= 0:
        return 0.0
    inter = w * h
    return inter / (a.area() + b.area() - inter)


def merge(boxes: Sequence[Box], threshold: float = MERGE_IOU) -> list[Box]:
    """Per-class non-maximum suppression: the most confident of each overlap."""
    kept: list[Box] = []
    for box in sorted(boxes, key=lambda one: one.conf, reverse=True):
        if all(one.cls != box.cls or iou(one, box) < threshold for one in kept):
            kept.append(box)
    return kept


def tiles(width: int, height: int, overlap: float = TILE_OVERLAP) -> list[tuple[int, int, int, int]]:
    """Four quarter tiles, each widened by ``overlap`` so nothing straddles a seam unseen."""
    tw, th = int(width / 2 * (1 + overlap)), int(height / 2 * (1 + overlap))
    return [(x, y, x + tw, y + th) for y in (0, height - th) for x in (0, width - tw)]


def detect_frame(image: Image.Image, detector: Detector) -> list[Box]:
    found: list[Box] = []
    regions = [(0, 0, image.width, image.height), *tiles(image.width, image.height)]
    for x0, y0, x1, y1 in regions:
        view = image if (x0, y0, x1, y1) == (0, 0, image.width, image.height) else image.crop((x0, y0, x1, y1))
        for cls_id, conf, (bx1, by1, bx2, by2) in detector.detect(view):
            name = KEEP.get(cls_id)
            if name is None or conf < MIN_CONFIDENCE[name]:
                continue
            found.append(Box(name, conf, bx1 + x0, by1 + y0, bx2 + x0, by2 + y0))
    return sorted(merge(found), key=lambda one: (one.y1, one.x1))


class YoloDetector:  # pragma: no cover - needs the GPU and the weights
    def __init__(self, weights: str = "yolo11x.pt", imgsz: int = 1280):
        from ultralytics import YOLO

        self.model = YOLO(weights)
        self.imgsz = imgsz

    def detect(self, image: Image.Image) -> list[tuple[int, float, tuple[float, float, float, float]]]:
        result = self.model.predict(image, imgsz=self.imgsz, conf=0.1, classes=list(KEEP), verbose=False)[0]
        return [
            (int(cls), float(conf), tuple(float(v) for v in xyxy))
            for cls, conf, xyxy in zip(result.boxes.cls, result.boxes.conf, result.boxes.xyxy)
        ]
