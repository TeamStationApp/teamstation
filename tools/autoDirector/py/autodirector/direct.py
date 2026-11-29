"""Directing a whole game into its timeline.

Each angle is decoded once at the feature rate and detected; then, every
``STEP_MS`` of wall time where every angle has picture, each angle's window
becomes a feature row, the scorer says what is happening and how each angle
shows it, and the policy turns the series into cuts.
"""

from __future__ import annotations

from typing import Any, Sequence

from .features import Frame, angle_features, window
from .policy import Cut, Step, direct
from .scorer import STATES, ZONES, Example, Scorer
from .timing import media_sec, overlap

STEP_MS = 500


def steps(
    game: dict[str, Any], frames: dict[str, Sequence[Frame]], scorer: Scorer, step_ms: int = STEP_MS, paths: dict[str, Sequence[dict[str, object]]] | None = None
) -> list[Step]:
    span = overlap(game["angles"])
    if span is None:
        return []
    out: list[Step] = []
    wall = span[0] + 2000
    slots = {angle["videoId"]: angle["slot"] for angle in game["angles"]}
    while wall <= span[1] - 2000:
        rows = {}
        for angle in game["angles"]:
            at = media_sec(angle, wall)
            rows[angle["videoId"]] = angle_features(window(frames[angle["videoId"]], at), paths=(paths or {}).get(angle["videoId"], ()), at_sec=at)
        example = Example("", game["gameId"], "", rows, slots, "between", "unknown", [], next(iter(rows)))
        state_probs, zone_probs = scorer.situation_one(example)
        out.append(
            Step(
                wall_ms=wall,
                state=STATES[int(state_probs.argmax())],
                zone=ZONES[int(zone_probs.argmax())],
                scores=scorer.scores(example),
            )
        )
        wall += step_ms
    return out


def direct_game(
    game: dict[str, Any],
    frames: dict[str, Sequence[Frame]],
    scorer: Scorer,
    only: Sequence[str] | None = None,
    paths: dict[str, Sequence[dict[str, object]]] | None = None,
) -> list[Cut]:
    """The game's cuts; ``only`` keeps just those cameras (a two-angle variant)."""
    if only is not None:
        game = {**game, "angles": [angle for angle in game["angles"] if angle["slot"] in only]}
    slots = {angle["videoId"]: angle["slot"] for angle in game["angles"]}
    return direct(steps(game, frames, scorer, paths=paths), slots)
