"""Angle video into detected frames: decode, detect, and measure motion.

Decoding runs on the GPU's NVDEC through ffmpeg (``-hwaccel cuda``), thinned
to ``FPS`` and scaled to 1280×720 before it leaves ffmpeg, so only the frames
the detector needs cross the pipe. The detector sees them in batches.
"""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Callable, Iterator, Protocol, Sequence

import numpy as np

from .features import FPS, Detection, Frame

WIDTH, HEIGHT = 1280, 720
FRAME_BYTES = WIDTH * HEIGHT * 3


def decode_command(path: Path, start: float | None = None, duration: float | None = None, fps: int = FPS, realtime: bool = False) -> list[str]:
    command = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-hwaccel", "cuda"]
    if realtime:
        command.append("-re")
    if start is not None:
        command += ["-ss", f"{max(0.0, start):.3f}"]
    if duration is not None:
        command += ["-t", f"{duration:.3f}"]
    command += ["-i", str(path), "-an", "-vf", f"fps={fps},scale={WIDTH}:{HEIGHT}", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    return command


def split_frames(stream: Iterator[bytes] | bytes) -> Iterator[np.ndarray]:
    """Raw rgb24 bytes into 720×1280×3 frames, from one buffer or a stream of chunks."""
    chunks = [stream] if isinstance(stream, bytes) else stream
    pending = b""
    for chunk in chunks:
        pending += chunk
        while len(pending) >= FRAME_BYTES:
            yield np.frombuffer(pending[:FRAME_BYTES], dtype=np.uint8).reshape(HEIGHT, WIDTH, 3)
            pending = pending[FRAME_BYTES:]


def grey_motion(previous: np.ndarray | None, frame: np.ndarray) -> tuple[np.ndarray, float]:
    small = frame[::8, ::8].mean(axis=2)
    if previous is None:
        return small, 0.0
    return small, float(np.abs(small - previous).mean())


class BatchDetector(Protocol):
    def detect_batch(self, frames: Sequence[np.ndarray]) -> list[list[Detection]]: ...


def start_angle(detector: BatchDetector) -> None:
    """Forgets the tracks of the angle before, for a detector that tracks players."""
    reset = getattr(detector, "reset", None)
    if reset is not None:
        reset()


def detect(
    images: Iterator[np.ndarray],
    detector: BatchDetector,
    start_sec: float,
    fps: int = FPS,
    batch: int = 24,
) -> list[Frame]:
    """Every decoded image as a Frame, timed from ``start_sec`` at ``fps``; one call is one angle's run."""
    start_angle(detector)
    out: list[Frame] = []
    held: list[np.ndarray] = []
    motions: list[float] = []
    previous: np.ndarray | None = None

    def flush() -> None:
        for found, motion in zip(detector.detect_batch(held), motions):
            out.append(Frame(round(start_sec + len(out) / fps, 3), tuple(found), motion))
        held.clear()
        motions.clear()

    for image in images:
        previous, motion = grey_motion(previous, image)
        held.append(image)
        motions.append(motion)
        if len(held) == batch:
            flush()
    if held:
        flush()
    return out


def window_frames(path: Path, at_sec: float, detector: BatchDetector, width: float = 4.0) -> list[Frame]:  # pragma: no cover - ffmpeg
    start = max(0.0, at_sec - width / 2)
    done = subprocess.run(decode_command(path, start, width), capture_output=True, check=True)
    return detect(split_frames(done.stdout), detector, start)


def whole_frames(path: Path, detector: BatchDetector, realtime: bool = False) -> list[Frame]:  # pragma: no cover - ffmpeg
    process = subprocess.Popen(decode_command(path, realtime=realtime), stdout=subprocess.PIPE)
    assert process.stdout is not None
    chunks: Callable[[], bytes] = lambda: process.stdout.read(FRAME_BYTES * 4)  # type: ignore[union-attr]
    frames = detect(split_frames(iter(chunks, b"")), detector, 0.0)
    process.wait()
    return frames


class TunedDetector:  # pragma: no cover - needs the GPU and the trained engine
    """The fine-tuned detector, run from its TensorRT engine in batches, with ByteTrack ids on its boxes.

    One ByteTrack tracker follows the players across one angle's frames, fed the
    batch's results in order; ``reset`` starts the next angle's tracks afresh.
    The benchmark, which mixes many streams in one batch, turns tracking off.
    """

    def __init__(self, weights: str, imgsz: int = 1280, track: bool = True):
        from ultralytics import YOLO

        self.model = YOLO(weights, task="detect")
        self.imgsz = imgsz
        self.track = track
        self.tracker = None

    def reset(self) -> None:
        import yaml
        from ultralytics.trackers.byte_tracker import BYTETracker
        from ultralytics.utils import ROOT, IterableSimpleNamespace

        settings = IterableSimpleNamespace(**yaml.safe_load((ROOT / "cfg" / "trackers" / "bytetrack.yaml").read_text()))
        self.tracker = BYTETracker(settings, frame_rate=FPS) if self.track else None

    def detect_batch(self, frames: Sequence[np.ndarray]) -> list[list[Detection]]:
        if self.track and self.tracker is None:
            self.reset()
        results = self.model.predict(list(frames), imgsz=self.imgsz, conf=0.25, verbose=False, half=True)
        out = []
        for result in results:
            boxes = result.boxes
            ids = [-1] * len(boxes.cls)
            if self.tracker is not None:
                for row in self.tracker.update(boxes.cpu().numpy()):
                    ids[int(row[-1])] = int(row[4])
            out.append(
                [
                    Detection(int(c), float(p), float(x), float(y), float(w), float(h), t)
                    for c, p, (x, y, w, h), t in zip(boxes.cls, boxes.conf, boxes.xywhn, ids)
                ]
            )
        return out
