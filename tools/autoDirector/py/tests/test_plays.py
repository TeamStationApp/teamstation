import json

from autodirector import export, plays

from test_export import setup, write

ANGLES = [
    {"videoId": "vid_1", "slot": "first", "startAt": "2026-05-01T18:00:00.000Z", "syncOffsetSec": 0.0, "durationSec": 3600},
    {"videoId": "vid_2", "slot": "home", "startAt": "2026-05-01T18:00:10.000Z", "syncOffsetSec": 0.5, "durationSec": 3600},
]
START_MS = 1777658400000  # 2026-05-01T18:00:00Z


def test_windows_merge_around_every_moment_of_each_angle():
    assert plays.merge_windows([(5, 8), (-2, 1), (7, 12), (20, 21)]) == [(0.0, 1), (5, 12), (20, 21)]
    manifest = {"games": [{"gameId": "g", "angles": ANGLES}]}
    moments = [{"game_id": "g", "wall_ms": START_MS + 60_000}, {"game_id": "g", "wall_ms": START_MS + 62_000}]
    windows = plays.path_windows(manifest, moments)
    assert windows["vid_1"] == [(57.0, 65.0)]
    assert windows["vid_2"] == [(47.5, 55.5)]


def test_play_moments_are_first_pass_plays_and_the_gold_subset(tmp_path):
    write(tmp_path / "moments-0001.json", {"labels": [{"id": "a", "state": "inPlay"}, {"id": "b", "state": "between"}, {"id": "c", "state": "pitch"}]})
    labels = plays.first_pass(tmp_path)
    moments = [{"id": one} for one in ("a", "b", "c", "d")]
    assert [m["id"] for m in plays.play_moments(moments, labels, gold_cuts=["d"])] == ["a", "c", "d"]


def test_play_items_and_their_batches(tmp_path):
    moment = {"id": "m-g-1", "game_id": "g", "wall_ms": 5, "split": "train"}
    item = plays.play_item(moment, ANGLES, [3, 0])
    assert item == {
        "id": "m-g-1", "image": "m-g-1.jpg", "split": "train", "gameId": "g", "wallMs": 5,
        "angles": [{"letter": "A", "videoId": "vid_1", "slot": "first", "paths": 3}, {"letter": "B", "videoId": "vid_2", "slot": "home", "paths": 0}],
    }  # fmt: skip
    pictures = tmp_path / "pathpics"
    pictures.mkdir()
    (pictures / "m-g-1.jpg").write_bytes(b"jpeg")
    written = plays.write_play_batches([item], pictures, tmp_path / "batches")
    assert [folder.name for folder in written] == ["plays-0001"]
    assert json.loads((written[0] / "batch.json").read_text())["kind"] == "plays"
    later = plays.write_play_batches([item], pictures, tmp_path / "batches", first=70)
    assert [folder.name for folder in later] == ["plays-0070"]
    assert (tmp_path / "batches" / "plays-0001" / "batch.json").exists()


def test_a_play_label_replaces_the_first_pass_in_the_export(tmp_path):
    batches, labels, _, _ = setup(tmp_path)
    angles = [{"letter": "A", "videoId": "vid_1", "slot": "first", "paths": 2}, {"letter": "B", "videoId": "vid_2", "slot": "home", "paths": 1}]
    write(batches / "plays-0001" / "batch.json", {"batch": "plays-0001", "kind": "plays", "items": [{"id": "m-2", "image": "m-2.jpg", "angles": angles}]})
    play = {"id": "m-2", "state": "inPlay", "ballZone": "outfieldL", "ballPath": {"A": 2, "B": None}, "pick": "A", "rule": "ballZone", "confidence": 0.7}
    write(labels / "plays-0001.json", {"batch": "plays-0001", "kind": "plays", "labels": [play]})
    counts = export.export_moments(batches, labels, tmp_path / "dataset")
    assert counts["relabeledFromPaths"] == 1
    lines = [json.loads(line) for line in (tmp_path / "dataset" / "moments.jsonl").read_text().splitlines()]
    relabeled = next(line for line in lines if line["id"] == "m-2")
    assert relabeled["state"] == "inPlay" and relabeled["ballZone"] == "outfieldL"
    assert relabeled["pick"] == "vid_1" and relabeled["actionAngles"] == ["vid_1", "vid_2"]
    assert next(line for line in lines if line["id"] == "m-1")["state"] == "set"
