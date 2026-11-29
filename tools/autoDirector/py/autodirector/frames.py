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


def detect(
    images: Iterator[np.ndarray],
    detector: BatchDetector,
    start_sec: float,
    fps: int = FPS,
    batch: int = 24,
) -> list[Frame]:
    """Every decoded image as a Frame, timed from ``start_sec`` at ``fps``."""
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
    """The fine-tuned detector, run from its TensorRT engine."""

    def __init__(self, weights: str, imgsz: int = 1280):
        from ultralytics import YOLO

        self.model = YOLO(weights, task="detect")
        self.imgsz = imgsz

    def detect_batch(self, frames: Sequence[np.ndarray]) -> list[list[Detection]]:
        results = self.model.predict(list(frames), imgsz=self.imgsz, conf=0.25, verbose=False, half=True)
        out = []
        for result in results:
            boxes = result.boxes
            out.append(
                [
                    Detection(int(c), float(p), float(x), float(y), float(w), float(h))
                    for c, p, (x, y, w, h) in zip(boxes.cls, boxes.conf, boxes.xywhn)
                ]
            )
        return out
