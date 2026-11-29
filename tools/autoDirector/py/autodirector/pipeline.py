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
from typing import Any, Callable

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


def run_pack(manifest: dict[str, Any], work: Path = WORK) -> dict[str, int]:
    samples = json.loads((work / "samples.json").read_text())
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
    role_batches = write_batches("roles", roles, work / "overlays", batches)
    moment_batches = write_batches("moments", moments, work / "composites", batches)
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
