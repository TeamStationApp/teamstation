"""Ball paths around the labeled moments, their pictures, the play relabel's batches, and review clips.

``paths --windows`` tracks every angle in a window around each labeled moment
(``direct`` tracks whole games itself). Moments the first labeling pass called
a pitch or a play, and every dense moment in Paul's gold subset, are relabeled
from a path picture by the ``plays`` labeling kind. The gold subset also gets
a short clip per item for the review page.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any, Iterable, Sequence

from PIL import Image

from . import ballpath, clips
from .images import angle_headers
from .media import save_frame
from .pack import write_batches
from .timing import media_sec

WINDOW_SEC = 3.0  # either side of a moment
PLAY_STATES = {"pitch", "inPlay", "playAtBase"}
PLAY_BATCH = 20


def merge_windows(spans: Iterable[tuple[float, float]]) -> list[tuple[float, float]]:
    """Overlapping (start, end) spans as one, in order, never before 0."""
    merged: list[list[float]] = []
    for start, end in sorted((max(0.0, a), b) for a, b in spans):
        if merged and start <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    return [(a, b) for a, b in merged]


def path_windows(manifest: dict[str, Any], moments: Sequence[dict[str, Any]], half: float = WINDOW_SEC) -> dict[str, list[tuple[float, float]]]:
    """Per video id, the merged media-time spans around every moment of its game."""
    games = {game["gameId"]: game for game in manifest["games"]}
    spans: dict[str, list[tuple[float, float]]] = {}
    for moment in moments:
        for angle in games[moment["game_id"]]["angles"]:
            at = media_sec(angle, moment["wall_ms"])
            spans.setdefault(angle["videoId"], []).append((at - half, at + half))
    return {video: merge_windows(found) for video, found in spans.items()}


def first_pass(labels: Path) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for file in sorted(labels.glob("moments-*.json")):
        for label in json.loads(file.read_text())["labels"]:
            out[label["id"]] = label
    return out


def play_moments(moments: Sequence[dict[str, Any]], labels: dict[str, dict[str, Any]], gold_cuts: Iterable[str] = ()) -> list[dict[str, Any]]:
    """Moments to relabel from path pictures: a first-pass pitch or play, or one in the gold subset."""
    gold = set(gold_cuts)
    return [m for m in moments if m["id"] in gold or labels.get(m["id"], {}).get("state") in PLAY_STATES]


def play_item(moment: dict[str, Any], angles: Sequence[dict[str, Any]], path_counts: Sequence[int]) -> dict[str, Any]:
    return {
        "id": moment["id"],
        "image": f"{moment['id']}.jpg",
        "angles": [
            {"letter": chr(ord("A") + i), "videoId": angle["videoId"], "slot": angle["slot"], "paths": count}
            for i, (angle, count) in enumerate(zip(angles, path_counts))
        ],
        "split": moment["split"],
        "gameId": moment["game_id"],
        "wallMs": moment["wall_ms"],
    }


def write_play_batches(items: Sequence[dict[str, Any]], pictures: Path, batches: Path, first: int = 1) -> list[Path]:
    """The play batches, numbered from ``first`` so games added later follow the batches already labeled."""
    return write_batches("plays", items, pictures, batches, size=PLAY_BATCH, first=first)


def probe(video: Path) -> tuple[float, int, int]:  # pragma: no cover - runs ffprobe
    """(fps, width, height) of an angle."""
    answer = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=avg_frame_rate,width,height", "-of", "json", str(video)],
        check=True, capture_output=True, text=True,
    )  # fmt: skip
    stream = json.loads(answer.stdout)["streams"][0]
    top, bottom = stream["avg_frame_rate"].split("/")
    return float(top) / float(bottom or 1), int(stream["width"]), int(stream["height"])


def run_paths(windows: dict[str, list[tuple[float, float]]], angles_dir: Path, out: Path) -> dict[str, int]:  # pragma: no cover - GPU
    out.mkdir(parents=True, exist_ok=True)
    counts = {}
    for video, spans in windows.items():
        file = out / f"{video}.jsonl"
        if file.exists():
            counts[video] = -1
            continue
        source = angles_dir / f"{video}.mp4"
        fps, width, height = probe(source)
        lines = [json.dumps(path) for start, end in spans for path in ballpath.track_video(source, start, end - start, fps, width, height)]
        file.write_text("\n".join(lines) + ("\n" if lines else ""))
        counts[video] = len(lines)
    return counts


def run_path_pictures(manifest: dict[str, Any], plays: Sequence[dict[str, Any]], angles_dir: Path, paths_dir: Path, work: Path) -> list[dict[str, Any]]:  # pragma: no cover - ffmpeg
    """A path picture per play moment, and its batch item; the item keeps each angle's media time."""
    games = {game["gameId"]: game for game in manifest["games"]}
    pictures = work / "pathpics"
    pictures.mkdir(parents=True, exist_ok=True)
    scratch = work / "pathpics-frames"
    scratch.mkdir(parents=True, exist_ok=True)
    items = []
    for moment in plays:
        angles = games[moment["game_id"]]["angles"]
        frames, near = [], []
        for angle in angles:
            at = media_sec(angle, moment["wall_ms"])
            still = scratch / f"{moment['id']}-{angle['videoId']}.jpg"
            save_frame(angles_dir / f"{angle['videoId']}.mp4", at, still)
            frames.append(Image.open(still))
            near.append(clips.near_paths(ballpath.read_paths(paths_dir / f"{angle['videoId']}.jsonl"), at))
        fps = probe(angles_dir / f"{angles[0]['videoId']}.mp4")[0]
        clips.path_picture(frames, near, angle_headers([a["slot"] for a in angles]), fps).save(pictures / f"{moment['id']}.jpg", quality=90)
        item = play_item(moment, angles, [len(one) for one in near])
        for entry, angle in zip(item["angles"], angles):
            entry["mediaSec"] = round(media_sec(angle, moment["wall_ms"]), 3)
        items.append(item)
    return items


def run_clips(manifest: dict[str, Any], roles: Sequence[dict[str, Any]], cuts: Sequence[dict[str, Any]], angles_dir: Path, paths_dir: Path, out: Path) -> int:  # pragma: no cover - ffmpeg
    """A clip per gold-subset item: the role frame's angle, or every angle of a cut moment with its trails."""
    games = {game["gameId"]: game for game in manifest["games"]}
    angle_of = {angle["videoId"]: angle for game in manifest["games"] for angle in game["angles"]}
    out.mkdir(parents=True, exist_ok=True)
    made = 0
    for frame in roles:
        target = out / f"{frame['id']}.mp4"
        if not target.exists():
            subprocess.run(clips.clip_command([(angles_dir / f"{frame['video_id']}.mp4", frame["sec"])], [None], target), check=True)
            made += 1
    for moment in cuts:
        target = out / f"{moment['id']}.mp4"
        if target.exists():
            continue
        inputs, overlays = [], []
        for angle in games[moment["game_id"]]["angles"]:
            video = angles_dir / f"{angle['videoId']}.mp4"
            at = media_sec(angle_of[angle["videoId"]], moment["wall_ms"])
            fps, width, height = probe(video)
            trail = out / f"{moment['id']}-{angle['videoId']}.png"
            clips.trail_overlay(clips.near_paths(ballpath.read_paths(paths_dir / f"{angle['videoId']}.jsonl"), at), width, height, fps).save(trail)
            inputs.append((video, at))
            overlays.append(trail)
        subprocess.run(clips.clip_command(inputs, overlays, target), check=True)
        made += 1
    return made
