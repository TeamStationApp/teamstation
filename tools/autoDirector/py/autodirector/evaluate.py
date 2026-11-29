"""How well the director cuts, measured against Paul's gold set.

For each dense gold moment the director's on-air angle at that wall time is
compared with the angle Paul chose. Agreement is reported separately for the
game's own angles and for each two-angle pair cut from a three-angle game, so
the two-camera case (season one's common case) is measured on its own.

The rest describes the cut itself: how often the angle on air is one the
labeler said shows the action, how long after a gold switch the director
switches too, how many shots a minute it cuts, and how often a shot is too
short to read (flicker, under two seconds).
"""

from __future__ import annotations

import statistics
from dataclasses import dataclass
from typing import Sequence

from .policy import Cut, on_air_at

FLICKER_SEC = 2.0
MATCH_WINDOW_MS = 4000


@dataclass(frozen=True)
class GoldMoment:
    wall_ms: int
    pick: str  # video id Paul chose
    action: tuple[str, ...]  # video ids the labeler said show the action


def agreement(cuts: Sequence[Cut], gold: Sequence[GoldMoment]) -> float:
    if not gold:
        return float("nan")
    return sum(on_air_at(cuts, moment.wall_ms) == moment.pick for moment in gold) / len(gold)


def action_visible(cuts: Sequence[Cut], gold: Sequence[GoldMoment]) -> float:
    rated = [moment for moment in gold if moment.action]
    if not rated:
        return float("nan")
    return sum(on_air_at(cuts, moment.wall_ms) in moment.action for moment in rated) / len(rated)


def gold_switches(gold: Sequence[GoldMoment]) -> list[tuple[int, str]]:
    ordered = sorted(gold, key=lambda moment: moment.wall_ms)
    return [(b.wall_ms, b.pick) for a, b in zip(ordered, ordered[1:]) if b.pick != a.pick]


def cut_delay_sec(cuts: Sequence[Cut], gold: Sequence[GoldMoment]) -> float:
    """Median seconds from a gold switch to the director's cut to the same angle."""
    delays = []
    for at, video in gold_switches(gold):
        near = [cut.wall_ms - at for cut in cuts if cut.video_id == video and abs(cut.wall_ms - at) <= MATCH_WINDOW_MS]
        if near:
            delays.append(min(near, key=abs) / 1000)
    return statistics.median(delays) if delays else float("nan")


def shots_per_minute(cuts: Sequence[Cut], start_ms: int, end_ms: int) -> float:
    inside = [cut for cut in cuts if start_ms <= cut.wall_ms < end_ms]
    minutes = (end_ms - start_ms) / 60000
    return len(inside) / minutes if minutes > 0 else float("nan")


def flicker(cuts: Sequence[Cut]) -> float:
    shots = [(b.wall_ms - a.wall_ms) / 1000 for a, b in zip(cuts, cuts[1:])]
    if not shots:
        return 0.0
    return sum(shot < FLICKER_SEC for shot in shots) / len(shots)


def report_line(name: str, cuts: Sequence[Cut], gold: Sequence[GoldMoment]) -> dict[str, float | str | int]:
    walls = [moment.wall_ms for moment in gold]
    span = (min(walls), max(walls) + 2000) if walls else (0, 0)
    return {
        "case": name,
        "moments": len(gold),
        "agreement": round(agreement(cuts, gold), 3),
        "actionVisible": round(action_visible(cuts, gold), 3),
        "cutDelaySec": round(cut_delay_sec(cuts, gold), 2),
        "shotsPerMinute": round(shots_per_minute(cuts, *span), 2),
        "flicker": round(flicker([cut for cut in cuts if span[0] <= cut.wall_ms < span[1]]), 3),
    }


def markdown(rows: Sequence[dict[str, float | str | int]], title: str) -> str:
    if not rows:
        return f"## {title}\n\n(no rows)\n"
    keys = list(rows[0])
    lines = [f"## {title}", "", "| " + " | ".join(keys) + " |", "|" + "---|" * len(keys)]
    lines += ["| " + " | ".join(str(row[key]) for key in keys) + " |" for row in rows]
    return "\n".join(lines) + "\n"
