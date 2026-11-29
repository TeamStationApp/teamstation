"""Who has the ball: the ball's paths matched to the players the detector tracks.

The rule, with no model of its own:

- **Catch.** A ball path that ends inside the frame, at a pitcher's, catcher's
  or fielder's box (widened by ``REACH`` of its height for the glove), makes that
  player the holder from the path's end.
- **Release.** A path in flight means nobody holds the ball. A later path that
  ends with nobody near it, or leaves the frame, means nobody does either.
- **Between pitches.** When no path has moved for ``QUIET_SEC``, the pitcher in
  view holds the ball.

The holder is followed from the catch to the moment by its ByteTrack id, or by
the nearest player of the same role when the tracker lost it. The director's
features get the holder's role, where the holder is, and how long ago the catch
was.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import TYPE_CHECKING, Sequence

import numpy as np

from .export import CLASSES

if TYPE_CHECKING:  # pragma: no cover
    from .features import Detection, Frame

PITCHER, CATCHER, FIELDER = (CLASSES.index(name) for name in ("pitcher", "catcher", "fielder"))
HOLDERS = (PITCHER, CATCHER, FIELDER)
REACH = 0.25  # of a box's height, around the box, for a glove held out
NEAR_SEC = 1.0  # a catch is matched in the frame nearest its end, when one is this close
QUIET_SEC = 3.0


@dataclass(frozen=True)
class Holder:
    cls: int
    cx: float
    cy: float
    since: float  # seconds since the catch; NaN when the pitcher holds between pitches


def possession_names() -> list[str]:
    return ["held", "inFlight", "holder_pitcher", "holder_catcher", "holder_fielder", "holderX", "holderY", "sinceCatch"]


def _nearest(frames: Sequence[Frame], sec: float) -> Frame | None:
    best = min(frames, key=lambda frame: abs(frame.sec - sec), default=None)
    return best if best is not None and abs(best.sec - sec) <= NEAR_SEC else None


def _end(path: dict[str, object]) -> tuple[float, float]:
    width, height = path["frame"]  # type: ignore[misc]
    last = path["points"][-1]  # type: ignore[index]
    return float(last[1]) / width, float(last[2]) / height  # type: ignore[index]


def holder_at(frame: Frame, point: tuple[float, float]) -> Detection | None:
    """The pitcher, catcher or fielder whose widened box holds the point, nearest first."""
    x, y = point
    near = [
        d
        for d in frame.detections
        if d.cls in HOLDERS and abs(x - d.cx) <= d.w / 2 + REACH * d.h and abs(y - d.cy) <= d.h / 2 + REACH * d.h
    ]
    return min(near, key=lambda d: math.dist((d.cx, d.cy), point), default=None)


def follow(frames: Sequence[Frame], caught: Detection, from_sec: float, to_sec: float) -> Detection:
    """The caught player at ``to_sec``: same track id, else the nearest of the same role, else as caught."""
    frame = _nearest(frames, to_sec)
    if frame is None or to_sec <= from_sec:
        return caught
    if caught.track >= 0:
        same = [d for d in frame.detections if d.track == caught.track]
        if same:
            return same[0]
    role = [d for d in frame.detections if d.cls == caught.cls]
    return min(role, key=lambda d: math.dist((d.cx, d.cy), (caught.cx, caught.cy)), default=caught)


def holder(frames: Sequence[Frame], paths: Sequence[dict[str, object]], at_sec: float) -> Holder | None | str:
    """Who holds the ball at ``at_sec``: a ``Holder``, ``"inFlight"``, or None when nobody can be named."""
    if any(float(p["startSec"]) <= at_sec < float(p["endSec"]) for p in paths):  # type: ignore[arg-type]
        return "inFlight"
    ended = sorted((p for p in paths if float(p["endSec"]) <= at_sec), key=lambda p: float(p["endSec"]))  # type: ignore[arg-type]
    if ended and at_sec - float(ended[-1]["endSec"]) < QUIET_SEC:  # type: ignore[arg-type]
        last = ended[-1]
        end_sec = float(last["endSec"])  # type: ignore[arg-type]
        frame = _nearest(frames, end_sec)
        caught = holder_at(frame, _end(last)) if frame is not None and last["exit"] is None else None
        if caught is None:
            return None
        now = follow(frames, caught, end_sec, at_sec)
        return Holder(now.cls, now.cx, now.cy, at_sec - end_sec)
    frame = _nearest(frames, at_sec)
    pitcher = max((d for d in frame.detections if d.cls == PITCHER), key=lambda d: d.conf, default=None) if frame else None
    return Holder(PITCHER, pitcher.cx, pitcher.cy, math.nan) if pitcher is not None else None


def possession_features(frames: Sequence[Frame], paths: Sequence[dict[str, object]], at_sec: float) -> np.ndarray:
    """The holder as numbers: held, in flight, the holder's role one-hot, position and seconds since the catch."""
    found = holder(frames, paths, at_sec)
    if not isinstance(found, Holder):
        return np.asarray([0.0, float(found == "inFlight"), 0.0, 0.0, 0.0, math.nan, math.nan, math.nan], dtype=float)
    return np.asarray([1.0, 0.0] + [float(found.cls == cls) for cls in HOLDERS] + [found.cx, found.cy, found.since], dtype=float)
