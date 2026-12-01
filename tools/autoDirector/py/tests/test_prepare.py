import json
import random
from pathlib import Path

import pytest
from PIL import Image

from autodirector import cli, images, media, pack, pipeline, prelabel, sample, timing

START = "2026-05-19T23:43:46.000Z"


def angle(video_id, slot, offset=0.0, duration=3600.0, start=START):
    return {"videoId": video_id, "slot": slot, "startAt": start, "syncOffsetSec": offset, "durationSec": duration, "prefix": "p/"}


def manifest():
    def game(gid, split, slots):
        return {"gameId": gid, "split": split, "angles": [angle(f"{gid}_{s}", s) for s in slots]}

    return {
        "games": [
            game("t3", "test", ["first", "third", "home"]),
            game("t2", "test", ["first", "home"]),
            game("v1", "validation", ["first", "third", "home"]),
            game("a1", "train", ["first", "third", "home"]),
            game("a2", "train", ["first", "home"]),
        ]
    }


def motions(manifest, duration=3600, busy_from=600):
    out = {}
    for game in manifest["games"]:
        for one in game["angles"]:
            times = [float(t) for t in range(0, duration, 2)]
            energy = [10.0 if busy_from <= t < busy_from + 1500 else (5.0 if t % 120 == 0 else 1.0) for t in times]
            out[one["videoId"]] = sample.Motion(times, energy)
    return out


# --- timing -----------------------------------------------------------------


def test_wall_and_media_time_match_the_player_mapping():
    one = angle("v", "home", offset=1.5)
    assert timing.wall_ms(one, 10.0) == timing.start_ms(one) + 8500
    assert timing.media_sec(one, timing.wall_ms(one, 10.0)) == pytest.approx(10.0)
    assert timing.iso(timing.start_ms(one) + 250) == "2026-05-19T23:43:46.250Z"
    assert timing.iso(timing.start_ms(one)) == "2026-05-19T23:43:46.000Z"


def test_overlap_is_the_span_every_angle_covers():
    a = angle("a", "first", duration=100)
    b = angle("b", "home", offset=-10, duration=100)
    span = timing.overlap([a, b])
    assert span == (timing.start_ms(a) + 10000, timing.start_ms(a) + 100000)
    assert timing.overlap([a, angle("c", "third", offset=-500, duration=10)]) is None


# --- sampling ---------------------------------------------------------------


def test_uniform_and_peak_times():
    assert sample.uniform_times(40) == [5.0, 15.0, 25.0, 35.0]
    motion = sample.Motion([0, 2, 4, 10, 12], [1, 9, 8, 7, 1])
    assert sample.motion_peaks(motion, top_fraction=0.6, gap=5) == [2, 10]
    assert sample.motion_peaks(sample.Motion([], [])) == []


def test_role_frames_are_spread_over_every_angle_half_at_peaks():
    m = manifest()
    frames = sample.role_frames(m, motions(m), random.Random(1), train_total=110, test_total=50)
    train = [f for f in frames if f.split != "test"]
    test = [f for f in frames if f.split == "test"]
    assert len(train) == 110 and len(test) == 50
    per_angle = {}
    for f in train:
        per_angle[f.video_id] = per_angle.get(f.video_id, 0) + 1
    assert sorted(per_angle.values()) == [13, 13, 14, 14, 14, 14, 14, 14]
    assert all(f.id == f"r-{f.video_id}-{round(f.sec * 1000)}" for f in frames)
    assert len({f.id for f in frames}) == len(frames)
    busy = [f for f in train if 600 <= f.sec < 2100]
    assert len(busy) >= len(train) * 0.45


def test_moments_lean_toward_play_and_carry_each_angle_time():
    m = manifest()
    chosen = sample.moments(m, motions(m), random.Random(2), total=60)
    assert len(chosen) == 60
    assert {one.split for one in chosen} == {"train", "validation"}
    game = m["games"][3]
    first = next(one for one in chosen if one.game_id == "a1")
    assert set(first.media) == {a["videoId"] for a in game["angles"]}
    assert first.media["a1_first"] == pytest.approx(timing.media_sec(game["angles"][0], first.wall_ms))
    start = timing.start_ms(game["angles"][0])
    busy = [one for one in chosen if 600_000 <= one.wall_ms - start < 2_100_000]
    assert len(busy) >= len(chosen) * 0.6
    assert sample.moments({"games": []}, {}, random.Random(1)) == []


def test_dense_moments_cover_the_busiest_windows_of_a_three_and_a_two_angle_game():
    m = manifest()
    dense = sample.dense_moments(m, motions(m), minutes=5)
    assert {one.game_id for one in dense} == {"t3", "t2"}
    assert all(one.dense for one in dense)
    walls = sorted(one.wall_ms for one in dense if one.game_id == "t3")
    assert walls[1] - walls[0] == 2000
    assert len(walls) == 2 * 150
    start = timing.start_ms(m["games"][0]["angles"][0])
    assert all(600_000 - 300_000 <= wall - start < 2_100_000 + 300_000 for wall in walls)


def test_busiest_windows_do_not_overlap():
    energy = [(t * 1000, 10.0 if 100 <= t < 200 or 500 <= t < 560 else 1.0) for t in range(0, 1000)]
    first, second = sample.busiest_windows(energy, 2, 100_000)
    assert first == 100_000
    assert 460_000 <= second <= 500_000 and second - first >= 100_000
    assert sample.busiest_windows([], 2, 1000) == []


def test_keyframe_motion_is_the_mean_absolute_difference():
    a, b = bytes([0] * 4), bytes([4, 4, 0, 0])
    motion = sample.keyframe_motion([(0.0, a), (2.0, b), (4.0, bytes(3)), (6.0, bytes(3))])
    assert motion.times == [2.0, 6.0]
    assert motion.energy == [2.0, 0.0]


def test_wall_energy_is_empty_for_angles_that_never_overlap():
    game = {"gameId": "x", "split": "train", "angles": [angle("a", "first", duration=10), angle("b", "home", offset=-100, duration=10)]}
    assert sample.wall_energy(game, {}) == []


# --- media ------------------------------------------------------------------


def test_keyframes_pair_showinfo_times_with_raw_frames():
    frames = bytes(range(256)) * ((media.GREY_BYTES * 2) // 256 + 1)
    stderr = b"[Parsed_showinfo_2] n:0 pts:0 pts_time:0.0 \n[Parsed_showinfo_2] n:1 pts:9 pts_time:2.002 \n"
    pairs = media.pair_keyframes(frames[: media.GREY_BYTES * 2], stderr)
    assert [t for t, _ in pairs] == [0.0, 2.002]
    assert all(len(frame) == media.GREY_BYTES for _, frame in pairs)
    command = media.keyframes_command(Path("a.mp4"))
    assert command[command.index("-skip_frame") + 1] == "nokey"
    assert media.frame_command(Path("a.mp4"), 1.5, Path("o.jpg"), 640)[5:7] == ["-ss", "1.500"]
    assert "-vf" not in media.frame_command(Path("a.mp4"), 1.5, Path("o.jpg"))


# --- pre-labels -------------------------------------------------------------


class FakeDetector:
    """A person the whole frame and its top-left tile both see, a ball only the
    tiles see, and noise. The top-left tile is told apart by the frame's one
    white pixel at (0, 0)."""

    def __init__(self):
        self.calls = 0

    def detect(self, image):
        self.calls += 1
        if image.width == 1920:
            return [(0, 0.9, (100, 100, 200, 400)), (2, 0.99, (0, 0, 5, 5)), (32, 0.05, (1, 1, 2, 2))]
        found = [(32, 0.4, (500, 300, 510, 310))]
        if image.getpixel((0, 0)) == (255, 255, 255):
            found.append((0, 0.8, (101, 99, 201, 399)))
        return found


def marked_frame():
    frame = Image.new("RGB", (1920, 1080))
    frame.putpixel((0, 0), (255, 255, 255))
    return frame


def test_detect_frame_merges_tiles_and_keeps_only_the_four_classes():
    detector = FakeDetector()
    boxes = prelabel.detect_frame(marked_frame(), detector)
    assert detector.calls == 5
    people = [box for box in boxes if box.cls == "person"]
    assert len(people) == 1 and people[0].conf == 0.9
    balls = [box for box in boxes if box.cls == "sports ball"]
    assert len(balls) == 4  # one per tile, at different frame positions
    assert boxes == sorted(boxes, key=lambda one: (one.y1, one.x1))


def test_tiles_cover_the_frame_with_overlap():
    regions = prelabel.tiles(1920, 1080)
    assert regions[0][:2] == (0, 0) and regions[-1][2:] == (1920, 1080)
    assert regions[0][2] > 960
    a = prelabel.Box("person", 1, 0, 0, 10, 10)
    assert prelabel.iou(a, prelabel.Box("person", 1, 20, 20, 30, 30)) == 0
    assert prelabel.iou(a, a) == 1


# --- pictures ---------------------------------------------------------------


def test_overlay_scales_to_1280_and_numbers_each_box():
    frame = Image.new("RGB", (1920, 1080), (40, 90, 40))
    out = images.overlay(frame, [prelabel.Box("person", 0.9, 300, 300, 600, 900), prelabel.Box("sports ball", 0.5, 900, 90, 930, 120)])
    assert out.size == (1280, 720)
    assert out.getpixel((200, 400)) == images.COLOURS["person"]


def test_composite_is_a_row_per_time_and_a_column_per_angle():
    tile = Image.new("RGB", (640, 360))
    out = images.composite([[tile] * 3] * 3, images.angle_headers(["first", "third", "home"]))
    assert out.width <= images.COMPOSITE_LONGEST and out.width > 1500
    assert images.angle_headers(["first", "home"]) == ["A · first", "B · home"]
    with pytest.raises(ValueError):
        images.composite([[tile] * 2, [tile]], ["A", "B"])


# --- batches ----------------------------------------------------------------


def test_batches_hold_forty_and_carry_prior_boxes_and_letters(tmp_path):
    pictures = tmp_path / "pics"
    pictures.mkdir()
    items = []
    for i in range(85):
        (pictures / f"{i}.jpg").write_text("x")
        items.append(pack.role_item(f"r-{i}", f"{i}.jpg", [{"cls": "person", "xyxy": [1, 2, 3, 4]}], {"split": "train"}))
    folders = pack.write_batches("roles", items, pictures, tmp_path / "batches")
    assert [one.name for one in folders] == ["roles-0001", "roles-0002", "roles-0003"]
    batch = json.loads((folders[2] / "batch.json").read_text())
    assert len(batch["items"]) == 5 and batch["kind"] == "roles"
    assert batch["items"][0]["boxes"] == [{"n": 1, "cls": "person", "xyxy": [1, 2, 3, 4]}]
    moment = pack.moment_item("m-1", "m.jpg", [angle("a", "first"), angle("b", "home")], {"dense": True})
    assert moment["angles"] == [{"letter": "A", "videoId": "a", "slot": "first"}, {"letter": "B", "videoId": "b", "slot": "home"}]
    with pytest.raises(ValueError):
        pack.write_batches("other", items, pictures, tmp_path)


# --- the pipeline -----------------------------------------------------------


def fake_save(path, sec, out, width):
    Image.new("RGB", (width or 1920, round((width or 1920) * 9 / 16)), (int(sec) % 255, 80, 80)).save(out)


def test_sample_prelabel_pack_and_sheet_end_to_end(tmp_path):
    m = manifest()
    for game in m["games"]:
        for one in game["angles"]:
            one["durationSec"] = 900.0
    def keyframes(path):
        return [(float(t), bytes([t % 7]) * media.GREY_BYTES) for t in range(0, 900, 2)]

    small = {"role_total": 40, "role_test": 10, "moment_total": 12, "dense_minutes": 1}
    counts = pipeline.run_sample(m, keyframes, work=tmp_path, **small)
    assert (counts["roles"], counts["moments"]) == (50, 12)
    # Two one-minute windows every 2 s, less any window the game's end cuts short.
    assert 100 <= counts["dense"] <= 120
    assert len(list((tmp_path / "motion").glob("*.json"))) == 13
    # A second run reads motion from the cache.
    assert pipeline.run_sample(m, lambda path: pytest.fail("re-measured"), work=tmp_path, **small) == counts

    detector = FakeDetector()
    assert pipeline.run_prelabel(m, detector, fake_save, work=tmp_path) == {"roles": 50, "moments": 12 + counts["dense"]}
    assert len(list((tmp_path / "overlays").glob("*.jpg"))) == 50
    assert len(list((tmp_path / "composites").glob("*.jpg"))) == 12 + counts["dense"]
    assert not list((tmp_path / "tiles").glob("*.jpg"))
    calls = detector.calls
    pipeline.run_prelabel(m, detector, lambda *a: pytest.fail("re-cut"), work=tmp_path)
    assert detector.calls == calls

    assert pipeline.run_pack(m, work=tmp_path) == {"roleBatches": 2, "momentBatches": 4 if 12 + counts["dense"] <= 160 else 5}
    roles = json.loads((tmp_path / "batches" / "roles-0001" / "batch.json").read_text())
    assert roles["items"][0]["boxes"][0]["n"] == 1
    sheet = pipeline.contact_sheet(tmp_path, tmp_path / "sheet.png")
    assert Image.open(sheet).size == (1920, 1500)

    assert cli.main(["pack", "--work", str(tmp_path), str(_write(tmp_path, m))]) == 0
    assert cli.main(["contact-sheet", "--work", str(tmp_path), "--out", str(tmp_path / "s2.png")]) == 0


def test_games_put_into_an_existing_corpus_leave_the_rest_untouched(tmp_path):
    m = manifest()
    for game in m["games"]:
        for one in game["angles"]:
            one["durationSec"] = 900.0

    def keyframes(path):
        return [(float(t), bytes([t % 7]) * media.GREY_BYTES) for t in range(0, 900, 2)]

    small = {"role_total": 40, "role_test": 10, "moment_total": 12, "dense_minutes": 1}
    pipeline.run_sample(m, keyframes, work=tmp_path, **small)
    pipeline.run_prelabel(m, FakeDetector(), fake_save, work=tmp_path)
    pipeline.run_pack(m, work=tmp_path)
    before = json.loads((tmp_path / "samples.json").read_text())
    assert any(one["dense"] and one["game_id"] == "t3" for one in before["moments"])

    # The three-angle test game with the dense moments and a train game leave; a train and a test game come in.
    edited = {"games": [g for g in m["games"] if g["gameId"] not in ("t3", "a2")]}
    for gid, split in (("n1", "train"), ("n3", "test")):
        edited["games"].append({"gameId": gid, "split": split, "angles": [angle(f"{gid}_{s}", s, duration=900.0) for s in ("first", "third", "home")]})
    with pytest.raises(ValueError, match="not in the manifest"):
        pipeline.run_add_games(edited, ["nope"], keyframes, work=tmp_path)
    counts = pipeline.run_add_games(edited, ["n1", "n3"], keyframes, work=tmp_path, dense_minutes=1)
    after = json.loads((tmp_path / "samples.json").read_text())
    kept = [one for one in before["roles"] if one["game_id"] not in ("t3", "a2")]
    assert after["roles"][: len(kept)] == kept
    per_angle = {split: sum(1 for one in kept if one["split"] in splits) // len({one["video_id"] for one in kept if one["split"] in splits})
                 for split, splits in (("learn", ("train", "validation")), ("test", ("test",)))}  # fmt: skip
    new_roles = after["roles"][len(kept):]
    assert sum(1 for one in new_roles if one["game_id"] == "n1") == per_angle["learn"] * 3
    assert sum(1 for one in new_roles if one["game_id"] == "n3") == per_angle["test"] * 3
    assert counts["dense"] > 0 and all(one["game_id"] == "n3" for one in after["moments"] if one["dense"] and one not in before["moments"])
    assert counts["droppedRoles"] == len(before["roles"]) - len(kept)
    assert counts["droppedMoments"] == sum(1 for one in before["moments"] if one["game_id"] in ("t3", "a2"))

    pipeline.run_prelabel(edited, FakeDetector(), fake_save, work=tmp_path)
    roles_before = len(list((tmp_path / "batches").glob("roles-*")))
    path = _write(tmp_path, edited)
    assert cli.main(["pack", "--work", str(tmp_path), "--games", "n1,n3", str(path)]) == 0
    added = sorted((tmp_path / "batches").glob("roles-*"))[roles_before:]
    assert added[0].name == f"roles-{roles_before + 1:04d}"
    games = {item["gameId"] for folder in added for item in json.loads((folder / "batch.json").read_text())["items"]}
    assert games == {"n1", "n3"}
    with pytest.raises(ValueError, match="already in batches"):
        pipeline.run_pack(edited, work=tmp_path, only=["n1"])


def _write(tmp_path: Path, m) -> Path:
    path = tmp_path / "manifest.json"
    path.write_text(json.dumps(m))
    return path
