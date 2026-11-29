"""The Droplet-side runs that tie training, directing and evaluation together."""

from __future__ import annotations

import itertools
import json
from pathlib import Path
from typing import Any, Callable, Sequence

from .evaluate import GoldMoment, markdown, report_line
from .features import Frame
from .policy import Cut


def gold_moments(gold: dict[str, Any], batches: Path, labels: Path) -> dict[str, list[GoldMoment]]:
    """Paul's cut decisions by game, with letters turned into video ids."""
    out: dict[str, list[GoldMoment]] = {}
    for folder in sorted(batches.glob("moments-*")):
        items = json.loads((folder / "batch.json").read_text())["items"]
        answer = labels / f"{folder.name}.json"
        labeled = {one["id"]: one for one in json.loads(answer.read_text())["labels"]} if answer.exists() else {}
        for item in items:
            if item["id"] not in gold["cuts"]:
                continue
            video = {angle["letter"]: angle["videoId"] for angle in item["angles"]}
            action = tuple(video[letter] for letter in labeled.get(item["id"], {}).get("actionAngles", []))
            out.setdefault(item["gameId"], []).append(GoldMoment(item["wallMs"], video[gold["cuts"][item["id"]]], action))
    for moments in out.values():
        moments.sort(key=lambda moment: moment.wall_ms)
    return out


def pairs_of(game: dict[str, Any]) -> list[tuple[str, ...]]:
    """The camera sets to evaluate: the game's own, and each pair from three."""
    slots = tuple(angle["slot"] for angle in game["angles"])
    return [slots] + (list(itertools.combinations(slots, 2)) if len(slots) == 3 else [])


def evaluation(
    games: Sequence[dict[str, Any]],
    gold: dict[str, list[GoldMoment]],
    cuts_for: Callable[[dict[str, Any], tuple[str, ...]], list[Cut]],
) -> list[dict[str, Any]]:
    """One row per game and camera set. A pair is scored only on gold moments
    whose chosen angle the pair has; elsewhere it could not have agreed."""
    rows = []
    for game in games:
        moments = gold.get(game["gameId"], [])
        if not moments:
            continue
        videos = {angle["slot"]: angle["videoId"] for angle in game["angles"]}
        for cameras in pairs_of(game):
            kept = {videos[slot] for slot in cameras}
            scored = [moment for moment in moments if moment.pick in kept]
            name = f"{game['gameId']} {'+'.join(cameras)}"
            rows.append(report_line(name, cuts_for(game, cameras), scored))
    return rows


def evaluation_markdown(rows: Sequence[dict[str, Any]], detector: dict[str, Any]) -> str:
    parts = ["# Auto-director evaluation", ""]
    for name, metrics in detector.items():
        parts.append(f"- **{name}**: mAP50 {metrics.get('map50', 'n/a')}, mAP50-95 {metrics.get('map50_95', 'n/a')}")
    parts.append("")
    two = [row for row in rows if str(row["case"]).count("+") == 1]
    three = [row for row in rows if str(row["case"]).count("+") == 2]
    parts.append(markdown(three, "Three angles"))
    parts.append(markdown(two, "Two angles"))
    return "\n".join(parts)


def frames_cache(path: Path) -> dict[str, list[Frame]]:  # pragma: no cover - pickle of detections
    import pickle

    return pickle.loads(path.read_bytes()) if path.exists() else {}
