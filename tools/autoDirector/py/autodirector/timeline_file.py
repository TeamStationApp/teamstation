"""A game's director timeline, as JSON Lines.

One complete JSON object per line, ``\\n`` after every line, appended and never
rewritten. The first line is the header; every later line is a cut::

    {"type":"timeline","v":1,"gameId":"…","timelineId":"…","modelVersion":"…",
     "policyVersion":"…","createdAt":"2026-12-05T18:02:11.000Z",
     "angles":[{"videoId":"…","role":"home"},…]}
    {"type":"cut","at":"2026-05-19T23:43:51.250Z","videoId":"…","rule":"ballZone","confidence":0.82}

``at`` is UTC ISO 8601 with exactly three fractional digits and ``Z``, so the
text sorts in time order and a person can read it; it is the wall-clock moment
the multi-angle grid lines angles up by. A reader that already holds some of
the file asks for ``Range: bytes=<what it has>-`` and gets only new lines.
"""

from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Any, Iterable, Sequence

from .policy import MIN_SHOT_SEC, Cut
from .timing import iso

ISO_MS = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$")
POLICY_VERSION = "rules-1"


def header(game_id: str, timeline_id: str, model_version: str, created_ms: int, angles: Sequence[dict[str, Any]]) -> dict[str, Any]:
    return {
        "type": "timeline",
        "v": 1,
        "gameId": game_id,
        "timelineId": timeline_id,
        "modelVersion": model_version,
        "policyVersion": POLICY_VERSION,
        "createdAt": iso(created_ms),
        "angles": [{"videoId": angle["videoId"], "role": angle["slot"]} for angle in angles],
    }


def cut_line(cut: Cut) -> dict[str, Any]:
    return {"type": "cut", "at": iso(cut.wall_ms), "videoId": cut.video_id, "rule": cut.rule, "confidence": cut.confidence}


def render(head: dict[str, Any], cuts: Iterable[Cut]) -> str:
    lines = [head, *(cut_line(cut) for cut in cuts)]
    return "".join(json.dumps(line, separators=(",", ":")) + "\n" for line in lines)


def check(text: str) -> list[str]:
    """Every way the text breaks the format; empty when it does not."""
    errors: list[str] = []
    if not text.endswith("\n"):
        errors.append("the last line has no newline")
    lines = [line for line in text.split("\n")[:-1]] if text else []
    if not lines:
        return errors + ["no header"]
    try:
        head = json.loads(lines[0])
    except json.JSONDecodeError:
        return errors + ["the header is not JSON"]
    if head.get("type") != "timeline" or head.get("v") != 1:
        errors.append("line 1 is not a v1 timeline header")
    angles = {angle.get("videoId") for angle in head.get("angles", [])}
    previous: str | None = None
    previous_ms: int | None = None
    for number, line in enumerate(lines[1:], start=2):
        try:
            cut = json.loads(line)
        except json.JSONDecodeError:
            errors.append(f"line {number} is not JSON")
            continue
        if cut.get("type") != "cut":
            errors.append(f"line {number} is not a cut")
            continue
        at = str(cut.get("at"))
        if not ISO_MS.match(at):
            errors.append(f"line {number}: at {at!r} is not YYYY-MM-DDTHH:MM:SS.mmmZ")
            continue
        if cut.get("videoId") not in angles:
            errors.append(f"line {number}: {cut.get('videoId')} is not one of the header's angles")
        ms = round(datetime.fromisoformat(at.replace("Z", "+00:00")).timestamp() * 1000)
        if previous is not None and at <= previous:
            errors.append(f"line {number} is not after the cut before it")
        elif previous_ms is not None and ms - previous_ms < MIN_SHOT_SEC * 1000:
            errors.append(f"line {number} is within {MIN_SHOT_SEC} s of the cut before it")
        previous, previous_ms = at, ms
    return errors
