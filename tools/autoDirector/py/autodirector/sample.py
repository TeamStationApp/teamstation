"""Which frames and moments get labeled.

Role frames teach the detector who is who, so they are spread evenly over
every angle of every train and validation game, half at fixed intervals (the
ordinary look of a field) and half at motion peaks (a pitch, a swing, fielders
breaking), where the hard cases are. Moments teach the scorer what to show, so
they lean toward play (70% at peaks of the angles' combined motion) without
leaving out the dead time the director must sit through calmly.

The test games are sampled differently, for Paul's gold set: their own role
frames, and dense moments every two seconds through the two busiest twenty-
minute windows of two of them, so a whole stretch of real cuts can be judged.

Motion is the mean absolute difference between consecutive keyframes, scaled
down to 96×54 grey: cheap enough to run over every angle-hour, and the busiest
keyframes are where play happens.
"""

from __future__ import annotations

import random
from dataclasses import dataclass, field
from typing import Any, Sequence

import numpy as np

from .timing import media_sec, overlap, wall_ms

ROLE_TOTAL = 4000
ROLE_TEST = 400
MOMENTS_TOTAL = 3000
PEAK_SHARE_MOMENTS = 0.7
DENSE_GAMES = 2
DENSE_WINDOWS = 2
DENSE_MINUTES = 20
DENSE_EVERY_SEC = 2
UNIFORM_EVERY_SEC = 10
PEAK_GAP_SEC = 5
EDGE_SEC = 2


@dataclass
class Motion:
    """Keyframe times (angle seconds) and the motion energy at each."""

    times: list[float]
    energy: list[float]


@dataclass
class RoleFrame:
    id: str
    game_id: str
    split: str
    video_id: str
    slot: str
    sec: float


@dataclass
class Moment:
    id: str
    game_id: str
    split: str
    wall_ms: int
    dense: bool = False
    media: dict[str, float] = field(default_factory=dict)


def uniform_times(duration: float, every: float = UNIFORM_EVERY_SEC) -> list[float]:
    times, at = [], every / 2
    while at < duration - EDGE_SEC:
        times.append(round(at, 3))
        at += every
    return times


def motion_peaks(motion: Motion, top_fraction: float = 0.1, gap: float = PEAK_GAP_SEC) -> list[float]:
    """The busiest keyframes, highest first, no two within ``gap`` seconds."""
    if not motion.times:
        return []
    order = sorted(range(len(motion.times)), key=lambda i: motion.energy[i], reverse=True)
    wanted = max(1, int(len(order) * top_fraction))
    peaks: list[float] = []
    for i in order:
        at = motion.times[i]
        if all(abs(at - one) >= gap for one in peaks):
            peaks.append(at)
        if len(peaks) >= wanted:
            break
    return peaks


def _pick(pool: Sequence[float], count: int, rng: random.Random) -> list[float]:
    if count <= 0 or not pool:
        return []
    return sorted(rng.sample(list(pool), min(count, len(pool))))


def role_frames(
    manifest: dict[str, Any],
    motions: dict[str, Motion],
    rng: random.Random,
    train_total: int = ROLE_TOTAL,
    test_total: int = ROLE_TEST,
) -> list[RoleFrame]:
    frames: list[RoleFrame] = []
    for splits, total in (({"train", "validation"}, train_total), ({"test"}, test_total)):
        angles = [(game, angle) for game in manifest["games"] if game["split"] in splits for angle in game["angles"]]
        if not angles:
            continue
        each = total // len(angles)
        extra = total - each * len(angles)
        for index, (game, angle) in enumerate(angles):
            count = each + (1 if index < extra else 0)
            motion = motions[angle["videoId"]]
            peaks = _pick(motion_peaks(motion), count // 2, rng)
            taken = set(peaks)
            uniform = _pick([t for t in uniform_times(angle["durationSec"]) if t not in taken], count - len(peaks), rng)
            for sec in sorted(peaks + uniform):
                frames.append(
                    RoleFrame(
                        id=f"r-{angle['videoId']}-{round(sec * 1000)}",
                        game_id=game["gameId"],
                        split=game["split"],
                        video_id=angle["videoId"],
                        slot=angle["slot"],
                        sec=sec,
                    )
                )
    return frames


def wall_energy(game: dict[str, Any], motions: dict[str, Motion], step_ms: int = 1000) -> list[tuple[int, float]]:
    """The angles' motion summed onto one wall-clock axis, a bucket per second."""
    span = overlap(game["angles"])
    if span is None:
        return []
    buckets: dict[int, float] = {}
    for angle in game["angles"]:
        motion = motions[angle["videoId"]]
        for at, energy in zip(motion.times, motion.energy):
            wall = wall_ms(angle, at)
            if span[0] + EDGE_SEC * 1000 <= wall <= span[1] - EDGE_SEC * 1000:
                key = (wall - span[0]) // step_ms
                buckets[key] = buckets.get(key, 0.0) + energy
    return [(span[0] + key * step_ms, value) for key, value in sorted(buckets.items())]


def _moment(game: dict[str, Any], wall: int, dense: bool = False) -> Moment:
    return Moment(
        id=f"m-{game['gameId']}-{wall}",
        game_id=game["gameId"],
        split=game["split"],
        wall_ms=wall,
        dense=dense,
        media={angle["videoId"]: round(media_sec(angle, wall), 3) for angle in game["angles"]},
    )


def moments(
    manifest: dict[str, Any],
    motions: dict[str, Motion],
    rng: random.Random,
    total: int = MOMENTS_TOTAL,
) -> list[Moment]:
    games = [game for game in manifest["games"] if game["split"] in ("train", "validation")]
    out: list[Moment] = []
    if not games:
        return out
    each = total // len(games)
    for game in games:
        energy = wall_energy(game, motions)
        if not energy:
            continue
        ranked = sorted(energy, key=lambda pair: pair[1], reverse=True)
        busy: list[int] = []
        for wall, _ in ranked:
            if all(abs(wall - one) >= PEAK_GAP_SEC * 1000 for one in busy):
                busy.append(wall)
        wanted = min(len(busy), round(each * PEAK_SHARE_MOMENTS))
        # Drawn from the busiest twice-over, so peaks vary without leaving play.
        peaks = sorted(rng.sample(busy[: wanted * 2], wanted))
        quiet_pool = [wall for wall, _ in energy if all(abs(wall - one) >= PEAK_GAP_SEC * 1000 for one in peaks)]
        quiet = sorted(rng.sample(quiet_pool, min(len(quiet_pool), each - len(peaks))))
        out.extend(_moment(game, wall) for wall in sorted(peaks + quiet))
    return out


def busiest_windows(energy: list[tuple[int, float]], count: int, length_ms: int) -> list[int]:
    """Starts of the ``count`` non-overlapping windows with the most motion."""
    if not energy:
        return []
    walls = [wall for wall, _ in energy]
    values = [value for _, value in energy]
    scored: list[tuple[float, int]] = []
    j, total = 0, 0.0
    for i, start in enumerate(walls):
        while j < len(walls) and walls[j] < start + length_ms:
            total += values[j]
            j += 1
        scored.append((total, start))
        total -= values[i]
    starts: list[int] = []
    for _, start in sorted(scored, reverse=True):
        if all(abs(start - one) >= length_ms for one in starts):
            starts.append(start)
        if len(starts) == count:
            break
    return sorted(starts)


def dense_moments(
    manifest: dict[str, Any],
    motions: dict[str, Motion],
    games: int = DENSE_GAMES,
    windows: int = DENSE_WINDOWS,
    minutes: int = DENSE_MINUTES,
    every_sec: int = DENSE_EVERY_SEC,
) -> list[Moment]:
    """Every two seconds through the busiest windows of the first test games.

    One of each angle count where test has both, so Paul's gold covers the two-
    and the three-angle grid alike.
    """
    test = [game for game in manifest["games"] if game["split"] == "test"]
    chosen: list[dict[str, Any]] = []
    for size in (3, 2):
        chosen += [game for game in test if len(game["angles"]) == size][:1]
    chosen += [game for game in test if game not in chosen]
    out: list[Moment] = []
    length = minutes * 60 * 1000
    for game in chosen[:games]:
        for start in busiest_windows(wall_energy(game, motions), windows, length):
            span = overlap(game["angles"])
            assert span is not None
            wall = start
            while wall < min(start + length, span[1] - EDGE_SEC * 1000):
                out.append(_moment(game, wall, dense=True))
                wall += every_sec * 1000
    return out


def keyframe_motion(frames: Sequence[tuple[float, bytes]]) -> Motion:
    """Motion from consecutive grey keyframes (time, 96×54 bytes)."""
    times: list[float] = []
    energy: list[float] = []
    previous: np.ndarray | None = None
    for at, frame in frames:
        pixels = np.frombuffer(frame, dtype=np.uint8).astype(np.int16)
        if previous is not None and previous.shape == pixels.shape:
            times.append(at)
            energy.append(float(np.abs(pixels - previous).mean()))
        previous = pixels
    return Motion(times, energy)
