"""The labeling preparation, end to end on the Droplet's volume.

``sample`` measures motion on every angle and chooses the role frames and the
moments. ``prelabel`` cuts each role frame at full size, finds its boxes and
draws the numbered overlay, and builds each moment's composite. ``pack`` puts
them in batches of forty. Each step writes beside the corpus, so a step that
is run again picks up where the files say it stopped.
"""

from __future__ import annotations

import json
import os
import random
from concurrent.futures import Executor, ThreadPoolExecutor
from dataclasses import asdict
from pathlib import Path
from typing import Any, Callable, Sequence

from PIL import Image

from . import sample
from .fetch import ANGLES_DIR, MOUNT
from .images import angle_headers, composite, overlay
from .pack import moment_item, role_item, write_batches
from .prelabel import Detector, detect_frame

# Tens of thousands of small pictures: on the Droplet's own disk where one is
# named (AUTODIRECTOR_WORK), for the same reason as the angles.
WORK = Path(os.environ.get("AUTODIRECTOR_WORK", str(MOUNT / "work")))
SEED = 20261128
FRAME_WIDTH = 1920
TILE_WIDTH = 640


def motion_for(
    angles: list[dict[str, Any]],
    keyframes: Callable[[Path], list[tuple[float, bytes]]],
    cache: Path,
    pool: Executor,
) -> dict[str, sample.Motion]:
    cache.mkdir(parents=True, exist_ok=True)

    def one(angle: dict[str, Any]) -> tuple[str, sample.Motion]:
        path = cache / f"{angle['videoId']}.json"
        if path.exists():
            data = json.loads(path.read_text())
            return angle["videoId"], sample.Motion(data["times"], data["energy"])
        motion = sample.keyframe_motion(keyframes(ANGLES_DIR / f"{angle['videoId']}.mp4"))
        path.write_text(json.dumps(asdict(motion)))
        return angle["videoId"], motion

    return dict(pool.map(one, angles))


def run_sample(
    manifest: dict[str, Any],
    keyframes: Callable[[Path], list[tuple[float, bytes]]],
    work: Path = WORK,
    pool: Executor | None = None,
    seed: int = SEED,
    role_total: int = sample.ROLE_TOTAL,
    role_test: int = sample.ROLE_TEST,
    moment_total: int = sample.MOMENTS_TOTAL,
    dense_minutes: int = sample.DENSE_MINUTES,
) -> dict[str, int]:
    angles = [angle for game in manifest["games"] for angle in game["angles"]]
    with pool or ThreadPoolExecutor(max_workers=8) as executor:
        motions = motion_for(angles, keyframes, work / "motion", executor)
    rng = random.Random(seed)
    frames = sample.role_frames(manifest, motions, rng, role_total, role_test)
    moments = sample.moments(manifest, motions, rng, moment_total)
    dense = sample.dense_moments(manifest, motions, minutes=dense_minutes)
    (work / "samples.json").write_text(
        json.dumps(
            {
                "roles": [asdict(one) for one in frames],
                "moments": [asdict(one) for one in moments + dense],
            }
        )
    )
    return {"roles": len(frames), "moments": len(moments), "dense": len(dense)}


def run_add_games(
    manifest: dict[str, Any],
    games: Sequence[str],
    keyframes: Callable[[Path], list[tuple[float, bytes]]],
    work: Path = WORK,
    pool: Executor | None = None,
    seed: int = SEED,
    dense_games: int = sample.DENSE_GAMES,
    dense_minutes: int = sample.DENSE_MINUTES,
) -> dict[str, int]:
    """Samples for games put into an existing corpus, at the sizes the corpus already has.

    Every other game's samples stay exactly as they are, so their frames and labels stay
    valid; samples of a game the manifest no longer lists are dropped. A new train or
    validation angle gets the corpus's mean role frames an angle, a new game its mean
    moments a game, and a new test game the dense moments a dropped test game left.
    """
    existing = json.loads((work / "samples.json").read_text())
    wanted = set(games)
    new = [game for game in manifest["games"] if game["gameId"] in wanted]
    if len(new) != len(wanted):
        raise ValueError(f"not in the manifest: {sorted(wanted - {game['gameId'] for game in new})}")
    keep = {game["gameId"] for game in manifest["games"]} - wanted
    roles = [one for one in existing["roles"] if one["game_id"] in keep]
    kept_moments = [one for one in existing["moments"] if one["game_id"] in keep]
    with pool or ThreadPoolExecutor(max_workers=8) as executor:
        motions = motion_for([angle for game in new for angle in game["angles"]], keyframes, work / "motion", executor)
    rng = random.Random(f"{seed}:{','.join(sorted(wanted))}")

    def per_angle(splits: set[str]) -> int:
        frames = [one for one in roles if one["split"] in splits]
        videos = {one["video_id"] for one in frames}
        return round(len(frames) / len(videos)) if videos else 0

    def angles_in(splits: set[str]) -> int:
        return sum(len(game["angles"]) for game in new if game["split"] in splits)

    learn, test = {"train", "validation"}, {"test"}
    subset = {**manifest, "games": new}
    frames = sample.role_frames(subset, motions, rng, per_angle(learn) * angles_in(learn), per_angle(test) * angles_in(test))
    quiet = [one for one in kept_moments if not one["dense"] and one["split"] in learn]
    quiet_games = {one["game_id"] for one in quiet}
    each = round(len(quiet) / len(quiet_games)) if quiet_games else 0
    picked = sample.moments(subset, motions, rng, each * sum(1 for game in new if game["split"] in learn))
    dense_left = len({one["game_id"] for one in kept_moments if one["dense"]})
    dense = sample.dense_moments(subset, motions, games=max(0, dense_games - dense_left), minutes=dense_minutes)
    (work / "samples.json").write_text(
        json.dumps(
            {
                "roles": roles + [asdict(one) for one in frames],
                "moments": kept_moments + [asdict(one) for one in picked + dense],
            }
        )
    )
    return {
        "roles": len(frames),
        "moments": len(picked),
        "dense": len(dense),
        "droppedRoles": sum(1 for one in existing["roles"] if one["game_id"] not in keep | wanted),
        "droppedMoments": sum(1 for one in existing["moments"] if one["game_id"] not in keep | wanted),
    }


def run_prelabel(
    manifest: dict[str, Any],
    detector: Detector,
    save_frame: Callable[[Path, float, Path, int | None], None],
    work: Path = WORK,
    pool: Executor | None = None,
) -> dict[str, int]:
    samples = json.loads((work / "samples.json").read_text())
    games = {game["gameId"]: game for game in manifest["games"]}
    frames_dir, overlays, composites = work / "frames", work / "overlays", work / "composites"
    for folder in (frames_dir, overlays, composites):
        folder.mkdir(parents=True, exist_ok=True)
    detections: dict[str, list[dict[str, Any]]] = {}
    found_path = work / "detections.json"
    if found_path.exists():
        detections = json.loads(found_path.read_text())

    def cut_role(frame: dict[str, Any]) -> dict[str, Any]:
        full = frames_dir / f"{frame['id']}.jpg"
        if not full.exists():
            save_frame(ANGLES_DIR / f"{frame['video_id']}.mp4", frame["sec"], full, FRAME_WIDTH)
        return frame

    def cut_moment(moment: dict[str, Any]) -> None:
        out = composites / f"{moment['id']}.jpg"
        if out.exists():
            return
        game = games[moment["game_id"]]
        rows: list[list[Image.Image]] = [[], [], []]
        for angle in game["angles"]:
            at = moment["media"][angle["videoId"]]
            for r, delta in enumerate((-1.0, 0.0, 1.0)):
                tile = work / "tiles" / f"{moment['id']}-{angle['videoId']}-{r}.jpg"
                tile.parent.mkdir(parents=True, exist_ok=True)
                save_frame(ANGLES_DIR / f"{angle['videoId']}.mp4", max(0.0, at + delta), tile, TILE_WIDTH)
                rows[r].append(Image.open(tile))
        composite(rows, angle_headers([angle["slot"] for angle in game["angles"]])).save(out, quality=88)
        for row in rows:
            for picture in row:
                picture.close()
                Path(str(picture.filename)).unlink()

    with pool or ThreadPoolExecutor(max_workers=8) as executor:
        list(executor.map(cut_role, samples["roles"]))
        list(executor.map(cut_moment, samples["moments"]))

    # The detector runs one frame at a time: the GPU is shared, not the work.
    for frame in samples["roles"]:
        if frame["id"] in detections:
            continue
        image = Image.open(frames_dir / f"{frame['id']}.jpg")
        boxes = detect_frame(image, detector)
        detections[frame["id"]] = {
            "size": [image.width, image.height],
            "boxes": [
                {"cls": box.cls, "conf": round(box.conf, 3), "xyxy": [round(v, 1) for v in (box.x1, box.y1, box.x2, box.y2)]}
                for box in boxes
            ],
        }
        overlay(image, boxes).save(overlays / f"{frame['id']}.jpg", quality=88)
    found_path.write_text(json.dumps(detections))
    return {"roles": len(samples["roles"]), "moments": len(samples["moments"])}


NEIGHBOUR_SEC = 0.5


def run_neighbours(
    manifest: dict[str, Any],
    save_frame: Callable[[Path, float, Path, int | None], None],
    work: Path = WORK,
    pool: Executor | None = None,
) -> dict[str, int]:
    """``frames/<id>.before.jpg`` and ``.after.jpg``, 0.5 s either side of every role frame.

    The panel sees motion from them: a runner moves between frames and a base
    does not. Only games the manifest lists are cut, a frame too near the
    angle's start gets no ``before``, and a rerun skips what exists.
    """
    samples = json.loads((work / "samples.json").read_text())
    keep = {game["gameId"] for game in manifest["games"]}
    frames_dir = work / "frames"
    frames_dir.mkdir(parents=True, exist_ok=True)
    counts = {"frames": 0, "written": 0, "atStart": 0}

    def cut(frame: dict[str, Any]) -> None:
        counts["frames"] += 1
        for suffix, delta in ((".before.jpg", -NEIGHBOUR_SEC), (".after.jpg", NEIGHBOUR_SEC)):
            out = frames_dir / f"{frame['id']}{suffix}"
            if out.exists():
                continue
            if frame["sec"] + delta < 0:
                counts["atStart"] += 1
                continue
            save_frame(ANGLES_DIR / f"{frame['video_id']}.mp4", frame["sec"] + delta, out, FRAME_WIDTH)
            counts["written"] += 1

    with pool or ThreadPoolExecutor(max_workers=8) as executor:
        list(executor.map(cut, [one for one in samples["roles"] if one["game_id"] in keep]))
    return counts


def _batched_ids(batches: Path) -> dict[str, set[str]]:
    """The item ids already in each kind's batches."""
    out: dict[str, set[str]] = {}
    for file in sorted(batches.glob("*/batch.json")) if batches.exists() else []:
        batch = json.loads(file.read_text())
        out.setdefault(batch["kind"], set()).update(item["id"] for item in batch["items"])
    return out


def run_pack(manifest: dict[str, Any], work: Path = WORK, only: Sequence[str] | None = None) -> dict[str, int]:
    """All the batches; with ``only`` (game ids), only those games' items, numbered after the batches already there."""
    samples = json.loads((work / "samples.json").read_text())
    if only is not None:
        wanted = set(only)
        samples = {kind: [one for one in samples[kind] if one["game_id"] in wanted] for kind in ("roles", "moments")}
    detections = json.loads((work / "detections.json").read_text())
    games = {game["gameId"]: game for game in manifest["games"]}
    roles = [
        role_item(
            frame["id"],
            f"{frame['id']}.jpg",
            [{"cls": box["cls"], "xyxy": box["xyxy"]} for box in detections[frame["id"]]["boxes"]],
            {"split": frame["split"], "gameId": frame["game_id"], "videoId": frame["video_id"], "slot": frame["slot"]},
        )
        for frame in samples["roles"]
    ]
    moments = [
        moment_item(
            moment["id"],
            f"{moment['id']}.jpg",
            games[moment["game_id"]]["angles"],
            {"split": moment["split"], "gameId": moment["game_id"], "wallMs": moment["wall_ms"], "dense": moment["dense"]},
        )
        for moment in samples["moments"]
    ]
    batches = work / "batches"
    first = {"roles": 1, "moments": 1}
    if only is not None:
        already = _batched_ids(batches)
        for kind, items in (("roles", roles), ("moments", moments)):
            if any(item["id"] in already.get(kind, set()) for item in items):
                raise ValueError(f"some {kind} of {sorted(only)} are already in batches")
            first[kind] = len(list(batches.glob(f"{kind}-*/batch.json"))) + 1
    role_batches = write_batches("roles", roles, work / "overlays", batches, first=first["roles"])
    moment_batches = write_batches("moments", moments, work / "composites", batches, first=first["moments"])
    return {"roleBatches": len(role_batches), "momentBatches": len(moment_batches)}


def contact_sheet(work: Path, out: Path, count: int = 10, seed: int = SEED) -> Path:
    """Ten overlays and ten composites in a 4×5 sheet, to look at before labeling."""
    rng = random.Random(seed)
    pictures = [Image.open(path) for path in rng.sample(sorted((work / "overlays").glob("*.jpg")), count)]
    pictures += [Image.open(path) for path in rng.sample(sorted((work / "composites").glob("*.jpg")), count)]
    cell_w, cell_h = 480, 300
    sheet = Image.new("RGB", (cell_w * 4, cell_h * 5), (0, 0, 0))
    for i, picture in enumerate(pictures):
        picture.thumbnail((cell_w - 4, cell_h - 4))
        sheet.paste(picture, ((i % 4) * cell_w + 2, (i // 4) * cell_h + 2))
    sheet.save(out)
    return out
