"""Pictures of the ball's candidate paths, and short clips for the gold review.

A path picture stands for 180 frames an angle in one image: each angle's clean
frame at the moment, one angle per row, with up to ``MAX_PATHS`` candidate paths from
``ballpath`` drawn over the three seconds around it, numbered per angle, a dot
per frame and a larger tick every quarter second. A subagent or Paul answers
"path 2 on A is the game ball" from it.

A clip is a three-second MP4, two seconds before the moment to one after, at
30 fps, encoded with NVENC: one angle for a role frame, every angle side by
side and in sync for a cut moment, each with its paths drawn as trails.
"""

from __future__ import annotations

from pathlib import Path
from typing import Sequence

from PIL import Image, ImageDraw

from .images import _font

MAX_PATHS = 8
SPAN_SEC = 1.5  # either side of the moment
PICTURE_LONGEST = 2560
PATH_COLOURS = [(255, 64, 64), (64, 200, 255), (255, 214, 0), (160, 255, 120), (255, 120, 255), (255, 160, 64), (120, 255, 255), (255, 255, 255)]
CLIP_BEFORE, CLIP_AFTER, CLIP_FPS = 2.0, 1.0, 30


def near_paths(paths: Sequence[dict[str, object]], at_sec: float, span: float = SPAN_SEC) -> list[dict[str, object]]:
    """The paths overlapping the span around the moment, longest-lived first, at most ``MAX_PATHS``."""
    near = [one for one in paths if float(one["endSec"]) >= at_sec - span and float(one["startSec"]) <= at_sec + span]  # type: ignore[arg-type]
    near.sort(key=lambda one: float(one["endSec"]) - float(one["startSec"]), reverse=True)  # type: ignore[arg-type]
    return near[:MAX_PATHS]


def draw_paths(frame: Image.Image, paths: Sequence[dict[str, object]], fps: float, scale: float = 1.0) -> Image.Image:
    """The frame with each path numbered from 1 at its start, a dot per frame and a tick every 0.25 s."""
    out = frame.copy() if frame.mode == "RGBA" else frame.convert("RGB")
    draw = ImageDraw.Draw(out)
    font = _font(max(12, round(22 * scale)))
    tick = max(1, round(fps / 4))
    for number, path in enumerate(paths, start=1):
        colour = PATH_COLOURS[(number - 1) % len(PATH_COLOURS)]
        points = [(float(x) * scale, float(y) * scale, int(f)) for f, x, y in path["points"]]  # type: ignore[union-attr]
        draw.line([(x, y) for x, y, _ in points], fill=colour, width=max(1, round(2 * scale)))
        first = points[0][2]
        for x, y, f in points:
            r = 3 * scale if (f - first) % tick == 0 else 1.2 * scale
            draw.ellipse((x - r, y - r, x + r, y + r), fill=colour)
        x0, y0, _ = points[0]
        draw.rectangle((x0 + 4, y0 - 26 * scale, x0 + 4 + 18 * scale, y0 - 4 * scale), fill=colour)
        draw.text((x0 + 7, y0 - 25 * scale), str(number), fill=(0, 0, 0), font=font)
    return out


def path_picture(frames: Sequence[Image.Image], paths: Sequence[Sequence[dict[str, object]]], headers: Sequence[str], fps: float) -> Image.Image:
    """Each angle's frame with its paths, one angle per row under its header, at most ``PICTURE_LONGEST`` tall.

    Stacked rather than side by side, so each angle stays wide enough to read on a phone.
    """
    if len(frames) != len(paths) or len(frames) != len(headers) or not frames:
        raise ValueError("one frame, one path list and one header per angle")
    header_h = 30
    aspect = frames[0].height / frames[0].width
    tile_w = min(1280, round((PICTURE_LONGEST / len(frames) - header_h) / aspect))
    scale = tile_w / frames[0].width
    tile_h = round(frames[0].height * scale)
    out = Image.new("RGB", (tile_w, (header_h + tile_h) * len(frames)), (16, 16, 16))
    draw = ImageDraw.Draw(out)
    font = _font(18)
    for r, (frame, angle_paths, header) in enumerate(zip(frames, paths, headers)):
        top = r * (header_h + tile_h)
        out.paste(draw_paths(frame.resize((tile_w, tile_h)), angle_paths, fps, scale), (0, top + header_h))
        draw.text((8, top + 5), f"{header} · {len(angle_paths)} paths", fill=(255, 255, 255), font=font)
    return out


def trail_overlay(paths: Sequence[dict[str, object]], width: int, height: int, fps: float) -> Image.Image:
    """The paths on a transparent frame, for drawing over a clip."""
    return draw_paths(Image.new("RGBA", (width, height), (0, 0, 0, 0)), paths, fps)


def clip_command(
    inputs: Sequence[tuple[Path, float]],
    overlays: Sequence[Path | None],
    out: Path,
    height: int = 360,
    encoder: str = "h264_nvenc",
) -> list[str]:
    """ffmpeg cutting each angle from ``CLIP_BEFORE`` before its moment, scaling it, laying its trail over it, side by side."""
    if len(inputs) != len(overlays) or not inputs:
        raise ValueError("one overlay (or None) per input")
    duration = CLIP_BEFORE + CLIP_AFTER
    command = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y"]
    for video, at in inputs:
        command += ["-ss", f"{max(0.0, at - CLIP_BEFORE):.3f}", "-t", f"{duration:.3f}", "-i", str(video)]
    for overlay in overlays:
        if overlay is not None:
            command += ["-i", str(overlay)]
    graph = []
    next_input = len(inputs)
    for i, overlay in enumerate(overlays):
        graph.append(f"[{i}:v]fps={CLIP_FPS},scale=-2:{height}[v{i}]")
        if overlay is not None:
            graph.append(f"[{next_input}:v]scale=-2:{height}[o{i}];[v{i}][o{i}]overlay=0:0[w{i}]")
            next_input += 1
        else:
            graph.append(f"[v{i}]null[w{i}]")
    tiles = "".join(f"[w{i}]" for i in range(len(inputs)))
    graph.append(f"{tiles}hstack=inputs={len(inputs)}[out]" if len(inputs) > 1 else f"{tiles}null[out]")
    return command + ["-filter_complex", ";".join(graph), "-map", "[out]", "-an", "-c:v", encoder, "-b:v", "3M", "-movflags", "+faststart", str(out)]
