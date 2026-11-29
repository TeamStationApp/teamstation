"""Paul's rules, applied to what the scorer says at each step of a game.

At every step the scorer gives the game state, the ball's zone, and a score
for each angle. The rule for the state picks a wanted angle:

- ``pitcherCatcher`` — in ``set`` or ``pitch``, the camera looking in at the
  plate from beyond the mound (``home``) when the game has it, else the angle
  scoring highest;
- ``ballZone`` — in ``inPlay``, the angle whose camera covers the ball's zone
  best, ties broken by score; the highest-scoring angle when the zone is
  unknown;
- ``runnerAtBase`` — in ``playAtBase``, the highest-scoring angle;
- ``hold`` — otherwise, the angle on screen, unless another outscores it by
  ``LEAD``.

Then the cuts are shaped so they look directed rather than twitchy: a shot
lasts at least ``MIN_SHOT_SEC``, and the director does not cut back to the
angle it just left within ``NO_BACK_SEC``. Each step's features reach two
seconds past it (the window is centred, and on a live game the delay puts
about thirty seconds of the future in hand), so a state is recognised as it
begins: the cut lands at contact, not once the ball has left the frame.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Sequence

MIN_SHOT_SEC = 2.5
NO_BACK_SEC = 4.0
LEAD = 0.15

COVERAGE: dict[str, dict[str, int]] = {
    # How well each camera covers each zone: 2 best, 1 usable, 0 not. The
    # names are where the rig puts the cameras: `first` and `third` behind
    # home plate on either side, looking out, so each sees the far side of the
    # field across the diamond best; `home` beyond the mound, looking in at the
    # plate, so it sees the pitcher, the batter and plays at home.
    "first": {"infieldL": 2, "outfieldL": 2, "outfieldC": 2, "foulL": 2, "infieldC": 1, "infieldR": 1, "outfieldR": 1, "foulR": 1},
    "third": {"infieldR": 2, "outfieldR": 2, "outfieldC": 2, "foulR": 2, "infieldC": 1, "infieldL": 1, "outfieldL": 1, "foulL": 1},
    "home": {"home": 2, "infieldC": 2, "infieldL": 1, "infieldR": 1},
}


@dataclass(frozen=True)
class Step:
    wall_ms: int
    state: str
    zone: str
    scores: dict[str, float]  # by video id, every angle present


@dataclass(frozen=True)
class Cut:
    wall_ms: int
    video_id: str
    rule: str
    confidence: float


def wanted(step: Step, slots: dict[str, str], on_air: str | None) -> tuple[str, str]:
    """The angle the step's rule asks for, and the rule's name."""
    best = max(step.scores, key=lambda video: step.scores[video])
    if step.state in ("set", "pitch"):
        home = [video for video in step.scores if slots[video] == "home"]
        return (home[0] if home else best), "pitcherCatcher"
    if step.state == "inPlay":
        if step.zone == "unknown":
            return best, "ballZone"
        cover = {video: COVERAGE[slots[video]].get(step.zone, 0) for video in step.scores}
        top = max(cover.values())
        return max((v for v in step.scores if cover[v] == top), key=lambda v: step.scores[v]), "ballZone"
    if step.state == "playAtBase":
        return best, "runnerAtBase"
    if on_air is None or on_air not in step.scores:
        return best, "hold"
    if step.scores[best] - step.scores[on_air] > LEAD:
        return best, "hold"
    return on_air, "hold"


def confidence(step: Step, video: str) -> float:
    """How far the chosen angle's score stands above the others, in 0–1."""
    others = [score for v, score in step.scores.items() if v != video]
    if not others:
        return 1.0
    gap = step.scores[video] - max(others)
    return round(max(0.0, min(1.0, 0.5 + gap / 2)), 2)


def direct(steps: Sequence[Step], slots: dict[str, str]) -> list[Cut]:
    """The cuts for a whole game, the first at the first step."""
    cuts: list[Cut] = []
    on_air: str | None = None
    left: tuple[str, int] | None = None  # the angle last cut away from, and when
    for step in steps:
        video, rule = wanted(step, slots, on_air)
        if video == on_air:
            continue
        if cuts and step.wall_ms - cuts[-1].wall_ms < MIN_SHOT_SEC * 1000:
            continue
        if left is not None and video == left[0] and step.wall_ms - left[1] < NO_BACK_SEC * 1000:
            continue
        if on_air is not None:
            left = (on_air, step.wall_ms)
        cuts.append(Cut(step.wall_ms, video, rule, confidence(step, video)))
        on_air = video
    return cuts


def on_air_at(cuts: Sequence[Cut], wall_ms: int) -> str | None:
    """The angle on screen at a wall time: the last cut at or before it."""
    chosen = None
    for cut in cuts:
        if cut.wall_ms > wall_ms:
            break
        chosen = cut.video_id
    return chosen
