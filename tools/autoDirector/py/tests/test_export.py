import json

from autodirector import cli, export


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data))


def setup(tmp_path):
    batches, labels, frames = tmp_path / "batches", tmp_path / "labels", tmp_path / "frames"
    frames.mkdir()
    items = []
    for i, split in enumerate(["train", "validation", "test", "train"]):
        item_id = f"r-v{i}-1000"
        (frames / f"{item_id}.jpg").write_text("jpg")
        items.append(
            {
                "id": item_id, "image": f"{item_id}.jpg", "split": split, "gameId": f"g{i}",
                "boxes": [
                    {"n": 1, "cls": "person", "xyxy": [100, 200, 300, 600]},
                    {"n": 2, "cls": "sports ball", "xyxy": [960, 540, 970, 550]},
                    {"n": 3, "cls": "person", "xyxy": [0, 0, 10, 10]},
                ],
            }
        )  # fmt: skip
    write(batches / "roles-0001" / "batch.json", {"batch": "roles-0001", "kind": "roles", "items": items})
    write(batches / "roles-0002" / "batch.json", {"batch": "roles-0002", "kind": "roles", "items": []})
    role = lambda item_id, unboxed=False: {
        "id": item_id,
        "scene": {"phase": "set", "infield": 5, "defenders": 8, "runners": 0, "note": "x"},
        "boxes": [
            {"n": 1, "label": "coach", "confidence": 0.9},
            {"n": 2, "label": "ball", "gameBall": True, "confidence": 0.9},
            {"n": 3, "label": "notAPerson", "confidence": 0.9},
        ],
        "ballsUnboxed": [{"point": [5, 5], "gameBall": False}] if unboxed else [],
    }
    write(
        labels / "roles-0001.json",
        {"batch": "roles-0001", "kind": "roles",
         "labels": [role("r-v0-1000"), role("r-v1-1000"), role("r-v2-1000"), role("r-v3-1000", unboxed=True)]},
    )  # fmt: skip
    angles = [{"letter": "A", "videoId": "vid_1", "slot": "first"}, {"letter": "B", "videoId": "vid_2", "slot": "home"}]
    moments = [
        {"id": "m-1", "image": "m-1.jpg", "split": "train", "gameId": "g", "wallMs": 5, "dense": False, "angles": angles},
        {"id": "m-2", "image": "m-2.jpg", "split": "test", "gameId": "t", "wallMs": 6, "dense": True, "angles": angles},
    ]
    write(batches / "moments-0001" / "batch.json", {"batch": "moments-0001", "kind": "moments", "items": moments})
    label = {"state": "set", "ballZone": "home", "actionAngles": ["B", "A"], "pick": "B", "rule": "pitcherCatcher", "confidence": 0.9}
    write(
        labels / "moments-0001.json",
        {"batch": "moments-0001", "kind": "moments", "labels": [{"id": "m-1", **label}, {"id": "m-2", **label}]},
    )
    sizes = {item["id"]: [1920, 1080] for item in items}
    return batches, labels, frames, sizes


def test_roles_become_yolo_and_coco_without_test_frames_or_unboxed_balls(tmp_path):
    batches, labels, frames, sizes = setup(tmp_path)
    out = tmp_path / "dataset"
    result = export.export_roles(batches, labels, frames, sizes, out)
    assert result["frames"] == {"train": 1, "validation": 1, "gold": 1, "leftOutBallUnboxed": 1, "gameBall": 4}
    assert result["boxes"] == {"train:ball": 1, "train:otherPerson": 1, "validation:ball": 1, "validation:otherPerson": 1}
    line = (out / "yolo" / "labels" / "train" / "r-v0-1000.txt").read_text().splitlines()
    assert line == ["6 0.104167 0.370370 0.104167 0.370370", "7 0.502604 0.504630 0.005208 0.009259"]
    assert (out / "yolo" / "images" / "val" / "r-v1-1000.jpg").resolve() == (frames / "r-v1-1000.jpg").resolve()
    assert not (out / "yolo" / "images" / "train" / "r-v2-1000.jpg").exists()
    coco = json.loads((out / "coco" / "train" / "_annotations.coco.json").read_text())
    assert coco["images"] == [{"id": 0, "file_name": "r-v0-1000.jpg", "width": 1920, "height": 1080}]
    assert coco["annotations"][0]["bbox"] == [100, 200, 200, 400]
    assert "names:\n  0: pitcher\n" in (out / "yolo" / "data.yaml").read_text()
    gold = json.loads((out / "gold" / "roles.json").read_text())
    assert gold == [{"id": "r-v2-1000", "boxes": [{"cls": "otherPerson", "xyxy": [100, 200, 300, 600]}, {"cls": "ball", "xyxy": [960, 540, 970, 550]}]}]
    # A second export replaces the links rather than failing on them.
    export.export_roles(batches, labels, frames, sizes, out)


def test_panel_votes_replace_the_boxes_they_settled(tmp_path):
    batches, labels, frames, sizes = setup(tmp_path)
    out = tmp_path / "dataset"
    vote = lambda label, **extra: {"label": label, "confidence": 0.8, "agree": 2, "answers": {}, **extra}  # noqa: E731
    votes = {
        "r-v0-1000": {"boxes": {"1": vote("pitcher"), "2": vote("ball", gameBall=False)}, "ballsUnboxed": False},
        "r-v1-1000": {"boxes": {}, "ballsUnboxed": True},
        "r-v2-1000": {"boxes": {"3": vote("umpire")}, "ballsUnboxed": False},
    }
    result = export.export_roles(batches, labels, frames, sizes, out, votes=votes)
    assert result["frames"] == {"train": 1, "gold": 1, "leftOutBallUnboxed": 2, "boxesFromVote": 3, "gameBall": 3, "otherBall": 1}
    assert result["boxes"] == {"train:ball": 1, "train:pitcher": 1}
    gold = json.loads((out / "gold" / "roles.json").read_text())
    assert [box["cls"] for box in gold[0]["boxes"]] == ["otherPerson", "ball", "umpire"]
    # Paul's answer wins over the vote.
    result = export.export_roles(batches, labels, frames, sizes, out, {"r-v2-1000": {"3": "notAPerson"}}, votes=votes)
    assert json.loads((out / "gold" / "roles.json").read_text())[0]["boxes"] == []
    assert export.with_votes({"boxes": [], "ballsUnboxed": []}, None) == ({"boxes": [], "ballsUnboxed": []}, 0)


def test_pauls_gold_answers_replace_the_labelers_on_test_frames(tmp_path):
    batches, labels, frames, sizes = setup(tmp_path)
    out = tmp_path / "dataset"
    gold_roles = {"r-v2-1000": {"1": "pitcher", "2": "glove", "3": "notAPerson"}, "r-v0-1000": {"1": "umpire"}}
    result = export.export_roles(batches, labels, frames, sizes, out, gold_roles)
    assert result["frames"]["goldFromPaul"] == 1
    gold = json.loads((out / "gold" / "roles.json").read_text())
    assert gold == [{"id": "r-v2-1000", "boxes": [{"cls": "pitcher", "xyxy": [100, 200, 300, 600]}, {"cls": "glove", "xyxy": [960, 540, 970, 550]}]}]
    # A train frame keeps the labeler's answer even if a gold entry names it.
    assert (out / "yolo" / "labels" / "train" / "r-v0-1000.txt").read_text().startswith("6 ")


def test_moments_carry_video_ids_not_letters(tmp_path):
    batches, labels, _, _ = setup(tmp_path)
    counts = export.export_moments(batches, labels, tmp_path / "dataset")
    assert counts == {"train": 1, "test:dense": 1}
    first = json.loads((tmp_path / "dataset" / "moments.jsonl").read_text().splitlines()[0])
    assert first["pick"] == "vid_2" and first["actionAngles"] == ["vid_2", "vid_1"]
    assert first["angles"] == ["vid_1", "vid_2"]
    empty = tmp_path / "nothing"
    assert export.export_moments(empty, empty, empty) == {}


def test_the_export_command(tmp_path):
    batches, labels, frames, sizes = setup(tmp_path)
    work = tmp_path
    detections = {item_id: {"size": size, "boxes": []} for item_id, size in sizes.items()}
    (work / "detections.json").write_text(json.dumps(detections))
    assert cli.main(["export", "--work", str(work), "--labels", str(labels)]) == 0
    assert (work / "dataset" / "moments.jsonl").exists()
    gold = work / "gold.json"
    gold.write_text(json.dumps({"roles": {"r-v2-1000": {"1": "batter"}}, "cuts": {}}))
    assert cli.main(["export", "--work", str(work), "--labels", str(labels), "--gold", str(gold)]) == 0
    assert json.loads((work / "dataset" / "gold" / "roles.json").read_text())[0]["boxes"] == [{"cls": "batter", "xyxy": [100, 200, 300, 600]}]


def test_frames_of_games_the_manifest_dropped_leave_every_split(tmp_path):
    batches, labels, frames, sizes = setup(tmp_path)
    (tmp_path / "detections.json").write_text(json.dumps({item_id: {"size": size, "boxes": []} for item_id, size in sizes.items()}))
    manifest = tmp_path / "manifest.json"
    manifest.write_text(json.dumps({"games": [{"gameId": "g0"}, {"gameId": "g2"}, {"gameId": "g"}]}))
    assert cli.main(["export", str(manifest), "--work", str(tmp_path), "--labels", str(labels)]) == 0
    assert sorted(p.name for p in (tmp_path / "dataset" / "yolo" / "labels" / "train").iterdir()) == ["r-v0-1000.txt"]
    counts = export.export_moments(batches, labels, tmp_path / "d2", {"g"})
    assert counts == {"train": 1, "leftOutGameDropped": 1}


def test_a_box_inside_a_larger_box_of_the_same_class_is_one_thing():
    item = {"boxes": [
        {"n": 1, "cls": "person", "xyxy": [100, 100, 200, 400]},
        {"n": 2, "cls": "person", "xyxy": [110, 110, 190, 300]},  # inside 1, same role
        {"n": 3, "cls": "person", "xyxy": [120, 120, 180, 200]},  # inside 1, other role
        {"n": 4, "cls": "baseball glove", "xyxy": [150, 200, 170, 220]},
    ]}  # fmt: skip
    label = {"boxes": [{"n": 1, "label": "catcher"}, {"n": 2, "label": "catcher"}, {"n": 3, "label": "umpire"}, {"n": 4, "label": "glove"}]}
    kept = export.role_boxes(item, label)
    assert [(export.CLASSES[c], box[0]) for c, box in kept] == [("catcher", 100), ("umpire", 120), ("glove", 150)]
    assert export._inside([0, 0, 10, 10], [20, 20, 30, 30]) == 0.0
