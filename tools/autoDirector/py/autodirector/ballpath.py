"""The game ball's path, tracked by motion at the source frame rate.

A youth game's ball is 5–10 px in a 1080p wide shot and blurred, so a detector
reading one frame at a time finds it in about one frame in ten. It is plain as
a small thing moving fast across consecutive frames, so this tracks it by
motion and never samples frames:

- **Candidates.** A pixel moves when it differs from both the frame before and
  the frame after (three-frame differencing, run on the GPU). Moving pixels
  are grouped into blobs, and small, roughly round blobs are candidates.
- **Paths.** Candidates are linked frame to frame with a constant-velocity
  prediction, allowing a few missed frames. A path is kept when it is long
  enough, moves, and fits a smooth curve, as a thrown or batted ball does and
  a swinging arm mostly does not.

The subagents and Paul choose which kept path is the game ball from a picture
of the paths; the director's features use the strongest path in a window.
"""

from __future__ import annotations

import json
import math
import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterable, Iterator, Sequence

import numpy as np

DIFF = 18  # grey levels a pixel must change by, against both neighbours
MIN_AREA, MAX_AREA = 3, 150  # moving pixels in a candidate blob
MAX_POINTS = 20000  # more moving pixels than this is camera shake or a crowd, not a ball
MAX_GAP = 4  # frames a path may miss
GATE = 14.0  # px a candidate may sit from the prediction, plus half the speed
MIN_FRAMES = 8
MAX_RESIDUAL = 3.0  # px from a quadratic fit, per axis
MIN_SPEED = 2.0  # px a frame


@dataclass(frozen=True)
class Blob:
    x: float
    y: float
    area: int
    width: int
    height: int


@dataclass
class Track:
    frames: list[int] = field(default_factory=list)
    points: list[tuple[float, float]] = field(default_factory=list)

    def predict(self, frame: int) -> tuple[float, float]:
        x, y = self.points[-1]
        if len(self.points) < 2:
            return x, y
        steps = self.frames[-1] - self.frames[-2]
        vx = (self.points[-1][0] - self.points[-2][0]) / steps
        vy = (self.points[-1][1] - self.points[-2][1]) / steps
        ahead = frame - self.frames[-1]
        return x + vx * ahead, y + vy * ahead

    def speed(self) -> float:
        """Mean px a frame over the whole track."""
        if len(self.points) < 2:
            return 0.0
        (x0, y0), (x1, y1) = self.points[0], self.points[-1]
        return math.hypot(x1 - x0, y1 - y0) / (self.frames[-1] - self.frames[0])


def moving_points(previous: np.ndarray, current: np.ndarray, following: np.ndarray, threshold: int = DIFF) -> np.ndarray:
    """(row, column) of each pixel of ``current`` that differs from both neighbours."""
    now = current.astype(np.int16)
    moved = (np.abs(now - previous.astype(np.int16)) > threshold) & (np.abs(now - following.astype(np.int16)) > threshold)
    return np.argwhere(moved)


def blobs(points: np.ndarray) -> list[Blob]:
    """8-connected groups of moving pixels; nothing when the frame is mostly moving."""
    if len(points) == 0 or len(points) > MAX_POINTS:
        return []
    try:
        return _opencv_blobs(points)
    except ImportError:
        pass
    index = {(int(r), int(c)): i for i, (r, c) in enumerate(points)}
    parent = list(range(len(points)))

    def root(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i, (r, c) in enumerate(points):
        for dr, dc in ((-1, -1), (-1, 0), (-1, 1), (0, -1)):
            j = index.get((int(r) + dr, int(c) + dc))
            if j is not None:
                parent[root(i)] = root(j)
    groups: dict[int, list[int]] = {}
    for i in range(len(points)):
        groups.setdefault(root(i), []).append(i)
    out = []
    for members in groups.values():
        rows, cols = points[members, 0], points[members, 1]
        out.append(
            Blob(
                x=float(cols.mean()), y=float(rows.mean()), area=len(members),
                width=int(cols.max() - cols.min() + 1), height=int(rows.max() - rows.min() + 1),
            )
        )  # fmt: skip
    return out


def _opencv_blobs(points: np.ndarray) -> list[Blob]:  # pragma: no cover - OpenCV is on the GPU Droplet only
    """The same 8-connected grouping by OpenCV, over a mask the size of the points' bounding box."""
    import cv2

    top, left = points.min(axis=0)
    mask = np.zeros(tuple(points.max(axis=0) - (top, left) + 1), dtype=np.uint8)
    mask[points[:, 0] - top, points[:, 1] - left] = 1
    count, _, stats, centroids = cv2.connectedComponentsWithStats(mask, connectivity=8)
    return [
        Blob(
            x=float(centroids[label, 0]) + float(left), y=float(centroids[label, 1]) + float(top),
            area=int(stats[label, cv2.CC_STAT_AREA]), width=int(stats[label, cv2.CC_STAT_WIDTH]), height=int(stats[label, cv2.CC_STAT_HEIGHT]),
        )
        for label in range(1, count)
    ]  # fmt: skip


def candidates(found: Iterable[Blob]) -> list[tuple[float, float]]:
    """Blobs the size and shape of a ball in flight (blur stretches it to about 3:1)."""
    return [
        (blob.x, blob.y)
        for blob in found
        if MIN_AREA <= blob.area <= MAX_AREA and max(blob.width, blob.height) <= 3 * min(blob.width, blob.height) + 2
    ]


def link(
    per_frame: Iterable[Sequence[tuple[float, float]]],
    max_gap: int = MAX_GAP,
    gate: float = GATE,
    worth: Callable[[Track], bool] | None = None,
) -> list[Track]:
    """Candidates into tracks, each frame's nearest-first, a candidate joining at most one track.

    With ``worth``, a track is judged as it retires and dropped at once when it fails, so a whole
    game's worth of noise tracks never piles up in memory.
    """
    active: list[Track] = []
    done: list[Track] = []
    for frame, points in enumerate(per_frame):
        still = []
        for track in active:
            if frame - track.frames[-1] <= max_gap:
                still.append(track)
            elif worth is None or worth(track):
                done.append(track)
        active = still
        pairs: list[tuple[int, int]] = []
        if active and len(points):
            # Every track against every candidate at once, then nearest first, ties by track then candidate.
            predicted = np.asarray([track.predict(frame) for track in active])
            allowed = np.asarray([gate + 0.5 * track.speed() * (frame - track.frames[-1]) for track in active])
            distance = np.hypot(*(predicted[:, None, :] - np.asarray(points, dtype=float)[None, :, :]).transpose(2, 0, 1))
            tracks, found = np.nonzero(distance <= allowed[:, None])
            order = np.lexsort((found, tracks, distance[tracks, found]))
            pairs = [(int(tracks[i]), int(found[i])) for i in order]
        used_tracks: set[int] = set()
        used_points: set[int] = set()
        for t, c in pairs:
            if t in used_tracks or c in used_points:
                continue
            active[t].frames.append(frame)
            active[t].points.append(points[c])
            used_tracks.add(t)
            used_points.add(c)
        for c, point in enumerate(points):
            if c not in used_points:
                active.append(Track([frame], [point]))
    return done + active


def residual(track: Track) -> float:
    """The largest distance, per axis, of a point from a quadratic fit through the track."""
    t = np.asarray(track.frames, dtype=float)
    worst = 0.0
    for axis in (0, 1):
        values = np.asarray([point[axis] for point in track.points])
        fit = np.polyval(np.polyfit(t, values, 2), t)
        worst = max(worst, float(np.abs(values - fit).max()))
    return worst


def keep(track: Track) -> bool:
    return len(track.frames) >= MIN_FRAMES and track.speed() >= MIN_SPEED and residual(track) <= MAX_RESIDUAL


def exit_side(track: Track, width: int, height: int, margin: float = 24.0) -> str | None:
    """The edge a track leaves by, when its last point is near one and it is heading out."""
    x, y = track.points[-1]
    px, py = track.predict(track.frames[-1] + 4)
    if x < margin and px < x:
        return "left"
    if x > width - margin and px > x:
        return "right"
    if y < margin and py < y:
        return "top"
    if y > height - margin and py > y:
        return "bottom"
    return None


def describe(track: Track, fps: float, width: int, height: int, start_frame: int = 0) -> dict[str, object]:
    """A kept track as one JSON line: when, where and how fast, in source pixels and seconds."""
    (x0, y0), (x1, y1) = track.points[0], track.points[-1]
    return {
        "startSec": round((start_frame + track.frames[0]) / fps, 3),
        "endSec": round((start_frame + track.frames[-1]) / fps, 3),
        "speed": round(track.speed() * fps, 1),
        "direction": round(math.degrees(math.atan2(y1 - y0, x1 - x0)), 1),
        "exit": exit_side(track, width, height),
        "frame": [width, height],
        "points": [[start_frame + f, round(x, 1), round(y, 1)] for f, (x, y) in zip(track.frames, track.points)],
    }


Mover = Callable[[np.ndarray, np.ndarray, np.ndarray], np.ndarray]


def repeats(previous: np.ndarray, current: np.ndarray, threshold: int = DIFF) -> bool:
    """Whether no pixel changed by more than ``threshold``: a doubled frame (some 720p uploads repeat every frame)."""
    return not bool((np.abs(current.astype(np.int16) - previous.astype(np.int16)) > threshold).any())


def frame_candidates(frames: Iterable[np.ndarray], mover: Mover = moving_points) -> Iterator[list[tuple[float, float]]]:
    """Each frame's candidates, in frame order, as soon as they are known (the first and last frame only serve as neighbours).

    A frame that repeats the one before it gets none and is skipped, so the differencing always
    compares three distinct frames; every frame keeps its own index, so paths keep their true times.
    Only the three-frame window and the frames waiting for it are held, never the whole video.
    """
    window: list[tuple[int, np.ndarray]] = []
    ready: dict[int, list[tuple[float, float]]] = {}
    emitted = count = 0
    for index, frame in enumerate(frames):
        count = index + 1
        if window and repeats(window[-1][1], frame):
            ready[index] = []
        else:
            window.append((index, frame))
            if index == 0:
                ready[index] = []
            if len(window) == 3:
                ready[window[1][0]] = candidates(blobs(mover(*(one for _, one in window))))
                window.pop(0)
        while emitted in ready:
            yield ready.pop(emitted)
            emitted += 1
    for index in range(emitted, count):
        yield ready.pop(index, [])


def track_frames(frames: Iterable[np.ndarray], mover: Mover = moving_points) -> list[Track]:
    """Kept tracks in a run of grey frames, linked as the frames stream past."""
    return [track for track in link(frame_candidates(frames, mover), worth=keep) if keep(track)]


EXITS = ("left", "right", "top", "bottom")


def path_names() -> list[str]:
    return ["pathSeen", "pathSpeed", "pathDirX", "pathDirY", "pathSec", "pathLastX", "pathLastY"] + [f"pathExit_{side}" for side in EXITS]


def path_features(paths: Sequence[dict[str, object]], at_sec: float, window_sec: float = 4.0) -> np.ndarray:
    """The strongest path overlapping the window around ``at_sec``: the longest-lived, then the fastest.

    Speed and position are fractions of the path's own frame size, so 720p and 4K angles read alike.
    """
    half = window_sec / 2
    near = [one for one in paths if float(one["endSec"]) >= at_sec - half and float(one["startSec"]) <= at_sec + half]  # type: ignore[arg-type]
    if not near:
        return np.zeros(len(path_names()), dtype=np.float32)
    best = max(near, key=lambda one: (float(one["endSec"]) - float(one["startSec"]), float(one["speed"])))  # type: ignore[arg-type]
    width, height = best["frame"]  # type: ignore[misc]
    angle = math.radians(float(best["direction"]))  # type: ignore[arg-type]
    last = best["points"][-1]  # type: ignore[index]
    return np.asarray(
        [1.0, float(best["speed"]) / width, math.cos(angle), math.sin(angle),  # type: ignore[arg-type]
         float(best["endSec"]) - float(best["startSec"]), float(last[1]) / width, float(last[2]) / height]  # type: ignore[arg-type,index]
        + [1.0 if best["exit"] == side else 0.0 for side in EXITS],
        dtype=np.float32,
    )  # fmt: skip


def read_paths(path: Path) -> list[dict[str, object]]:
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()] if path.exists() else []


def grey_command(video: Path, start: float, duration: float, width: int, height: int) -> list[str]:
    """ffmpeg decoding a stretch of an angle on NVDEC into full-resolution grey frames at the source rate."""
    return [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-hwaccel", "cuda", "-ss", f"{max(0.0, start):.3f}",
        "-t", f"{duration:.3f}", "-i", str(video), "-an", "-vf", f"scale={width}:{height}", "-f", "rawvideo", "-pix_fmt", "gray", "-",
    ]  # fmt: skip


def grey_frames(stream: Iterator[bytes], width: int, height: int) -> Iterator[np.ndarray]:
    size = width * height
    pending = b""
    for chunk in stream:
        pending += chunk
        while len(pending) >= size:
            yield np.frombuffer(pending[:size], dtype=np.uint8).reshape(height, width)
            pending = pending[size:]


def gpu_mover() -> Mover:  # pragma: no cover - needs CUDA
    """The same differencing on the GPU: three uploads of a grey frame, the moving pixels back."""
    import torch

    def mover(previous: np.ndarray, current: np.ndarray, following: np.ndarray) -> np.ndarray:
        a, b, c = (torch.from_numpy(frame).cuda(non_blocking=True).to(torch.int16) for frame in (previous, current, following))
        moved = ((b - a).abs() > DIFF) & ((b - c).abs() > DIFF)
        return torch.nonzero(moved).cpu().numpy()

    return mover


def track_video(video: Path, start: float, duration: float, fps: float, width: int, height: int, mover: Mover | None = None) -> list[dict[str, object]]:  # pragma: no cover - runs ffmpeg
    process = subprocess.Popen(grey_command(video, start, duration, width, height), stdout=subprocess.PIPE)
    assert process.stdout is not None
    chunks = iter(lambda: process.stdout.read(1 << 20), b"")  # type: ignore[union-attr]
    tracks = track_frames(grey_frames(chunks, width, height), mover or gpu_mover())
    process.wait()
    first = round(max(0.0, start) * fps)
    return [describe(track, fps, width, height, first) for track in tracks]
