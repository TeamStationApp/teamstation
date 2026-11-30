"""What the scorer knows about one angle around one moment.

The fine-tuned detector runs on each angle at ``FPS`` frames a second, and a
window of ``WINDOW_SEC`` centred on the moment becomes one row of numbers:
how many of each role are in view and where, whether the pitcher and the
catcher are both in frame, where the ball is, how fast it moves and whether it
leaves the frame within the window, who holds the ball (``possession``), how
much the fielders and runners move, and how much the picture changes.

The same function makes the rows for training (around each labeled moment)
and for directing a game (around every step), so the scorer never sees
numbers made one way and is asked about numbers made another.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Sequence

import numpy as np

from .ballpath import path_features, path_names
from .export import CLASSES
from .possession import possession_features, possession_names

FPS = 6
WINDOW_SEC = 4.0
SLOTS = ("first", "third", "home")


@dataclass(frozen=True)
class Detection:
    cls: int
    conf: float
    cx: float  # centre, as a fraction of the frame
    cy: float
    w: float
    h: float
    track: int = -1  # ByteTrack id across an angle's frames; -1 when untracked


@dataclass(frozen=True)
class Frame:
    sec: float
    detections: tuple[Detection, ...]
    motion: float  # mean absolute grey difference from the frame before


BALL = CLASSES.index("ball")
PITCHER = CLASSES.index("pitcher")
CATCHER = CLASSES.index("catcher")
FIELDER = CLASSES.index("fielder")
RUNNER = CLASSES.index("runner")


def feature_names() -> list[str]:
    names: list[str] = []
    for name in CLASSES:
        names += [f"{name}_count", f"{name}_max", f"{name}_x", f"{name}_y"]
    names += [
        "pitcher_and_catcher",
        "ball_seen",
        "ball_size",
        "ball_speed",
        "ball_x_end",
        "ball_y_end",
        "ball_left_frame",
        "fielder_motion",
        "runner_motion",
        "picture_motion",
        "frames",
    ]
    return names + path_names() + possession_names()


def _centres(frames: Sequence[Frame], cls: int) -> list[tuple[float, float] | None]:
    out: list[tuple[float, float] | None] = []
    for frame in frames:
        found = [d for d in frame.detections if d.cls == cls]
        out.append((sum(d.cx for d in found) / len(found), sum(d.cy for d in found) / len(found)) if found else None)
    return out


def _movement(centres: list[tuple[float, float] | None], fps: float) -> float:
    steps = [
        math.dist(a, b) * fps
        for a, b in zip(centres, centres[1:])
        if a is not None and b is not None
    ]
    return float(np.mean(steps)) if steps else 0.0


def angle_features(frames: Sequence[Frame], fps: float = FPS, paths: Sequence[dict[str, object]] = (), at_sec: float | None = None) -> np.ndarray:
    """One row for one angle's window; NaN where a quantity was never seen.

    Then come the strongest ball path from ``ballpath`` around ``at_sec`` (the
    window's middle when not given) and who holds the ball then, from ``possession``.
    """
    if not frames:
        return np.full(len(feature_names()), np.nan)
    middle = at_sec if at_sec is not None else (frames[0].sec + frames[-1].sec) / 2
    row: list[float] = []
    for cls in range(len(CLASSES)):
        counts = [sum(1 for d in frame.detections if d.cls == cls) for frame in frames]
        centres = [c for c in _centres(frames, cls) if c is not None]
        row += [
            float(np.mean(counts)),
            float(max(counts)),
            float(np.mean([c[0] for c in centres])) if centres else math.nan,
            float(np.mean([c[1] for c in centres])) if centres else math.nan,
        ]
    both = [
        any(d.cls == PITCHER for d in frame.detections) and any(d.cls == CATCHER for d in frame.detections)
        for frame in frames
    ]
    balls = [max((d for d in frame.detections if d.cls == BALL), key=lambda d: d.conf, default=None) for frame in frames]
    seen = [ball for ball in balls if ball is not None]
    last = next((ball for ball in reversed(balls) if ball is not None), None)
    half = len(frames) // 2
    left = bool(any(balls[:half])) and not any(balls[half:])
    ball_centres = [(b.cx, b.cy) if b is not None else None for b in balls]
    row += [
        float(np.mean(both)),
        len(seen) / len(frames),
        float(np.mean([b.w * b.h for b in seen])) if seen else math.nan,
        _movement(ball_centres, fps) if seen else math.nan,
        last.cx if last is not None else math.nan,
        last.cy if last is not None else math.nan,
        float(left),
        _movement(_centres(frames, FIELDER), fps),
        _movement(_centres(frames, RUNNER), fps),
        float(np.mean([frame.motion for frame in frames])),
        float(len(frames)),
    ]
    return np.concatenate([np.asarray(row, dtype=float), path_features(paths, middle).astype(float), possession_features(frames, paths, middle)])


def window(frames: Sequence[Frame], at_sec: float, width: float = WINDOW_SEC) -> list[Frame]:
    """The frames within ``width / 2`` either side of ``at_sec``."""
    return [frame for frame in frames if abs(frame.sec - at_sec) <= width / 2]


def state_row(per_slot: dict[str, np.ndarray]) -> np.ndarray:
    """Every angle's row side by side in camera order; NaN for a camera not there.

    Columns follow the camera's position on the field, never its place in a
    picture, so a two-angle game reads as a three-angle one with a camera off.
    """
    width = len(feature_names())
    return np.concatenate([per_slot.get(slot, np.full(width, np.nan)) for slot in SLOTS])


def state_names() -> list[str]:
    return [f"{slot}_{name}" for slot in SLOTS for name in feature_names()]
