"""The scorebook's state of a game at any wall-clock moment.

Every labeled frame is told what the scorekeeper's record says was happening:
the inning and half, outs, the count, the runners on base, the score, the last
play and how long ago it was, and the pitches either side. The labeler reads
the scene with that in mind (``scene-context.md``, section 0).

Every time in the record is a scorekeeper's tap, and a tap comes ``lagSec``
after what it records. A play happened at ``(endTime ?? startTime) +
timeNudgeSec - lagSec``, as the server's ``computeHighlights`` reckons it; a
pitch's tap is corrected the same way, with its play's nudge. The per-type
lead the highlights use is a clip's run-up, not a correction, so it is not
used here.

A half-inning is over once a play leaves three outs. From then until the next
half's first pitch, the game is between innings; a game whose record has no
pitch times ends the break 30 s before the next half's first play. Before the
first pitch the game is between innings too, which is when teams warm up.
"""

from __future__ import annotations

import bisect
import json
import os
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Iterable

DEFAULT_LAG_SEC = 8.0
NO_PITCH_BREAK_SEC = 30.0
# How far outside its first and last play a game's record still speaks for it.
MARGIN_SEC = 600.0
BASES = ("1B", "2B", "3B")


def _ms(text: str | None) -> float | None:
    if not text:
        return None
    return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp() * 1000


def corrected_ms(tapped: str | None, ended: str | None, nudge_sec: float, lag_sec: float) -> float | None:
    """When a tapped play or pitch happened: ``(ended ?? tapped) + nudge - lag``."""
    at = _ms(ended) if ended else _ms(tapped)
    return None if at is None else at + (nudge_sec - lag_sec) * 1000


def runners_after(before: Iterable[str], moves: Iterable[dict[str, Any]]) -> list[str]:
    """The occupied bases after a play's runner moves, in order 1B, 2B, 3B."""
    on = set(before)
    for move in moves:
        if move.get("start") in BASES:
            on.discard(move["start"])
        if move.get("end") in BASES and not move.get("isOut"):
            on.add(move["end"])
    return [base for base in BASES if base in on]


@dataclass
class Play:
    at_ms: float
    index: int
    event_type: str | None
    inning: int
    half: str
    outs: int
    away: int
    home: int
    runners: list[str]
    # (time, balls, strikes) of this play's timed pitches, in time order.
    pitches: list[tuple[float, int | None, int | None]] = field(default_factory=list)

    @property
    def ends_half(self) -> bool:
        return self.outs >= 3


@dataclass
class Game:
    plays: list[Play]
    pitch_ms: list[float]

    @property
    def pitch_times(self) -> bool:
        return len(self.pitch_ms) > 0


def build_game(rows: list[dict[str, Any]], lag_sec: float, overlay: dict[str, list[dict[str, Any]]] | None = None) -> Game:
    """One game's plays, in order, each with the state it leaves.

    ``overlay`` replaces a play's pitches by its ``atBatIndex`` (as a string),
    for games whose pitch times are only in GameChanger's archive.
    """
    plays: list[Play] = []
    runners: list[str] = []
    half_key: tuple[int, str] | None = None
    for row in sorted(rows, key=lambda one: one["atBatIndex"]):
        nudge = float(row.get("timeNudgeSec") or 0)
        at = corrected_ms(row.get("startTime"), row.get("endTime"), nudge, lag_sec)
        if at is None:
            continue
        inning, half = int(row.get("inning") or 1), str(row.get("halfInning") or "top")
        if (inning, half) != half_key:
            runners, half_key = [], (inning, half)
        runners = runners_after(runners, row.get("runners") or [])
        outs = int(row.get("outs") or 0)
        pitch_rows = (overlay or {}).get(str(row["atBatIndex"]), row.get("pitches") or [])
        pitches = sorted(
            (ms, pitch.get("balls"), pitch.get("strikes"))
            for pitch in pitch_rows
            if (ms := corrected_ms(pitch.get("startTime"), pitch.get("endTime"), nudge, lag_sec)) is not None
        )
        plays.append(
            Play(at, row["atBatIndex"], row.get("eventType"), inning, half, outs,
                 int(row.get("awayScore") or 0), int(row.get("homeScore") or 0),
                 [] if outs >= 3 else list(runners), pitches)
        )  # fmt: skip
    plays.sort(key=lambda play: play.at_ms)
    return Game(plays, sorted(ms for play in plays for ms, _, _ in play.pitches))


def _break_ends(game: Game, nxt: Play) -> float:
    """When a break before ``nxt`` ends: its first pitch, else 30 s before it."""
    if game.pitch_times and nxt.pitches:
        return nxt.pitches[0][0]
    return nxt.at_ms - NO_PITCH_BREAK_SEC * 1000


def state_at(game: Game, wall_ms: float) -> dict[str, Any] | None:
    """The scorebook's state at ``wall_ms``, or ``None`` when the record does not reach it."""
    plays = game.plays
    if not plays or wall_ms < plays[0].at_ms - MARGIN_SEC * 1000 or wall_ms > plays[-1].at_ms + MARGIN_SEC * 1000:
        return None
    done = bisect.bisect_right([play.at_ms for play in plays], wall_ms)
    last = plays[done - 1] if done > 0 else None
    nxt = plays[done] if done < len(plays) else None
    if last is None:
        between = nxt is not None and wall_ms < _break_ends(game, nxt)
        inning, half, outs, runners, away, home = 1, "top", 0, [], 0, 0
    elif last.ends_half:
        between = nxt is None or wall_ms < _break_ends(game, nxt)
        # During the break, the half about to start; after the last play, the one that ended.
        inning, half, outs = (nxt.inning, nxt.half, 0) if nxt else (last.inning, last.half, 3)
        runners, away, home = [], last.away, last.home
    else:
        between = False
        inning, half, outs, runners, away, home = last.inning, last.half, last.outs, last.runners, last.away, last.home
    balls: int | None = None
    strikes: int | None = None
    if game.pitch_times:
        balls, strikes = 0, 0
        if nxt is not None:
            for ms, b, s in nxt.pitches:
                if ms > wall_ms:
                    break
                balls, strikes = b, s
    state: dict[str, Any] = {
        "inning": inning,
        "half": half,
        "outs": outs,
        "balls": balls,
        "strikes": strikes,
        "runnersOn": [BASES.index(base) + 1 for base in runners],
        "away": away,
        "home": home,
        "betweenInnings": between,
        "lastPlay": None if last is None else {"type": last.event_type, "secondsAgo": round((wall_ms - last.at_ms) / 1000)},
        "pitchTimes": game.pitch_times,
    }
    if game.pitch_times:
        at = bisect.bisect_right(game.pitch_ms, wall_ms)
        state["lastPitchSecondsAgo"] = round((wall_ms - game.pitch_ms[at - 1]) / 1000, 1) if at > 0 else None
        state["nextPitchInSec"] = round((game.pitch_ms[at] - wall_ms) / 1000, 1) if at < len(game.pitch_ms) else None
    return state


def build_games(book: dict[str, Any], overlay: dict[str, dict[str, list[dict[str, Any]]]] | None = None) -> dict[str, Game]:
    """Every game in a scorebook (``corpus events``), with GameChanger pitch times laid over where given."""
    lag = DEFAULT_LAG_SEC if book.get("lagSec") is None else float(book["lagSec"])
    rows: dict[str, list[dict[str, Any]]] = {}
    for play in book["plays"]:
        rows.setdefault(play["gameId"], []).append(play)
    return {game_id: build_game(found, lag, (overlay or {}).get(game_id)) for game_id, found in rows.items()}


def angle_starts(manifest: dict[str, Any]) -> dict[str, tuple[float, float]]:
    """Each angle's wall-clock start (ms) and sync offset (s), by video id."""
    return {
        angle["videoId"]: (_ms(angle["startAt"]) or 0.0, float(angle.get("syncOffsetSec") or 0))
        for game in manifest["games"]
        for angle in game["angles"]
    }


def role_wall_ms(item: dict[str, Any], starts: dict[str, tuple[float, float]]) -> float | None:
    """A role frame's wall time: ``start_at + (media seconds - sync_offset_sec)``; the id ends in media ms."""
    if item.get("videoId") not in starts:
        return None
    start, offset = starts[item["videoId"]]
    media_ms = float(item["id"].rsplit("-", 1)[1])
    return start + media_ms - offset * 1000


def batch_json(batch: dict[str, Any]) -> str:
    """A batch file with one item per line.

    Labelers read it with a tool that returns 2,000 lines at a time; indented,
    a role batch runs to about 10,000 lines and items near a page boundary were
    skipped. One line per item keeps a whole batch in one read.
    """
    head = {key: value for key, value in batch.items() if key != "items"}
    lines = [json.dumps(item, ensure_ascii=False) for item in batch["items"]]
    body = ",\n".join(lines)
    return json.dumps(head, ensure_ascii=False)[:-1] + ', "items": [\n' + body + "\n]}\n"


def _link(source: Path, target: Path) -> None:
    if target.is_symlink() or target.exists():
        target.unlink()
    os.symlink(source, target)


def enrich(batches: Path, out: Path, manifest: dict[str, Any], games: dict[str, Game], kinds: Iterable[str] = ("roles", "plays")) -> dict[str, int]:
    """Copies of the batches for the scene-first labelers, in ``out``.

    Each item gains ``game``, the scorebook's state at its moment, and a role
    frame gains ``clean``, ``before`` and ``after`` (paths from its batch
    folder) for whichever of ``frames/<id>.jpg``, ``.before.jpg`` and
    ``.after.jpg`` exist. Items of games the manifest no longer lists are left
    out, and a batch left with none is not written. Pictures are linked, not
    copied.
    """
    keep = {game["gameId"] for game in manifest["games"]}
    starts = angle_starts(manifest)
    counts = {"batches": 0, "items": 0, "leftOutGameDropped": 0, "noScorebook": 0, "clean": 0, "neighbours": 0}
    out.mkdir(parents=True, exist_ok=True)
    frames = batches / "frames"
    if frames.is_dir():
        _link(frames.resolve(), out / "frames")
    for kind in kinds:
        for folder in sorted(batches.glob(f"{kind}-*")):
            batch = json.loads((folder / "batch.json").read_text())
            items = []
            for item in batch["items"]:
                if item["gameId"] not in keep:
                    counts["leftOutGameDropped"] += 1
                    continue
                wall = item.get("wallMs") if "wallMs" in item else role_wall_ms(item, starts)
                game = games.get(item["gameId"])
                state = None if game is None or wall is None else state_at(game, float(wall))
                counts["noScorebook"] += state is None
                extra: dict[str, Any] = {"game": state}
                if kind == "roles":
                    for name, suffix in (("clean", ".jpg"), ("before", ".before.jpg"), ("after", ".after.jpg")):
                        if (frames / f"{item['id']}{suffix}").exists():
                            extra[name] = f"../frames/{item['id']}{suffix}"
                    counts["clean"] += "clean" in extra
                    counts["neighbours"] += "before" in extra and "after" in extra
                items.append({**item, **extra})
            if not items:
                continue
            target = out / folder.name
            target.mkdir(parents=True, exist_ok=True)
            for item in items:
                _link((folder / item["image"]).resolve(), target / item["image"])
            (target / "batch.json").write_text(batch_json({**batch, "items": items}))
            counts["batches"] += 1
            counts["items"] += len(items)
    return counts
