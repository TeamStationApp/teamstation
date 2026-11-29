"""The two things read from an angle's file: grey keyframes, and one frame.

Both go through ffmpeg. Keyframes only (``-skip_frame nokey``) make the motion
pass about fifty times cheaper than decoding every frame, which is what lets it
cover every angle-hour; ``showinfo`` reports each keyframe's own time, so the
motion is placed exactly.
"""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

GREY_W, GREY_H = 96, 54
GREY_BYTES = GREY_W * GREY_H
PTS = re.compile(rb"pts_time:([0-9.]+)")


def keyframes_command(path: Path) -> list[str]:
    return [
        "ffmpeg", "-hide_banner", "-nostats", "-skip_frame", "nokey", "-i", str(path),
        "-an", "-vf", f"scale={GREY_W}:{GREY_H},format=gray,showinfo",
        "-fps_mode", "passthrough", "-f", "rawvideo", "-",
    ]  # fmt: skip


def pair_keyframes(stdout: bytes, stderr: bytes) -> list[tuple[float, bytes]]:
    """Keyframe times from showinfo matched, in order, to the raw grey frames."""
    times = [float(match) for match in PTS.findall(stderr)]
    count = min(len(times), len(stdout) // GREY_BYTES)
    return [(times[i], stdout[i * GREY_BYTES : (i + 1) * GREY_BYTES]) for i in range(count)]


def frame_command(path: Path, sec: float, out: Path, width: int | None = None) -> list[str]:
    scale = [] if width is None else ["-vf", f"scale={width}:-2"]
    return [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-ss", f"{sec:.3f}",
        "-i", str(path), "-frames:v", "1", *scale, "-q:v", "2", str(out),
    ]  # fmt: skip


def grey_keyframes(path: Path) -> list[tuple[float, bytes]]:  # pragma: no cover - runs ffmpeg
    done = subprocess.run(keyframes_command(path), capture_output=True, check=True)
    return pair_keyframes(done.stdout, done.stderr)


def save_frame(path: Path, sec: float, out: Path, width: int | None = None) -> None:  # pragma: no cover
    subprocess.run(frame_command(path, sec, out, width), check=True)
