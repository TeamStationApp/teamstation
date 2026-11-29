"""Angle time and wall time, the way the multi-angle player maps them.

``src/app/player/wallClock.ts`` puts a video's second ``s`` at the wall time
``start_at + (s - sync_offset_sec)``. Everything here uses the same mapping, so
a moment the director picks lands on the frame the grid shows for it.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any


def start_ms(angle: dict[str, Any]) -> int:
    return round(datetime.fromisoformat(angle["startAt"].replace("Z", "+00:00")).timestamp() * 1000)


def wall_ms(angle: dict[str, Any], media_sec: float) -> int:
    return start_ms(angle) + round((media_sec - angle["syncOffsetSec"]) * 1000)


def media_sec(angle: dict[str, Any], wall: int) -> float:
    return (wall - start_ms(angle)) / 1000 + angle["syncOffsetSec"]


def overlap(angles: list[dict[str, Any]]) -> tuple[int, int] | None:
    """The wall span every angle covers, or None when they never all overlap."""
    begin = max(wall_ms(angle, 0) for angle in angles)
    end = min(wall_ms(angle, angle["durationSec"]) for angle in angles)
    return (begin, end) if end > begin else None


def iso(wall: int) -> str:
    """UTC ISO 8601 with exactly three fractional digits and a Z."""
    moment = datetime.fromtimestamp(wall / 1000, tz=timezone.utc)
    return moment.strftime("%Y-%m-%dT%H:%M:%S.") + f"{wall % 1000:03d}Z"
