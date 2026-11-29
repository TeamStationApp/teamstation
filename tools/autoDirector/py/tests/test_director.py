import json
import math
from pathlib import Path

import numpy as np
import pytest

from autodirector import bench, cli, direct, evaluate, features, frames, policy, runs, scorer, timeline_file, timing, train
from autodirector.features import Detection, Frame

START = "2026-05-19T23:43:46.000Z"


def det(cls, cx=0.5, cy=0.5, w=0.05, h=0.1, conf=0.9):
    return Detection(cls, conf, cx, cy, w, h)


def frames_with(detections_at, seconds=4.0, fps=6, motion=1.0):
    return [Frame(round(i / fps, 3), tuple(detections_at(i)), motion) for i in range(int(seconds * fps))]


# --- features ---------------------------------------------------------------


def test_angle_features_count_roles_and_follow_the_ball_out_of_frame():
    def at(i):
        found = [det(features.PITCHER, 0.5, 0.4), det(features.CATCHER, 0.5, 0.8)]
        if i < 6:
            found.append(det(features.BALL, 0.5 + 0.02 * i, 0.5, 0.01, 0.01))
        return found

    row = dict(zip(features.feature_names(), features.angle_features(frames_with(at))))
    assert row["pitcher_count"] == 1 and row["catcher_max"] == 1
    assert row["pitcher_and_catcher"] == 1.0
    assert row["ball_seen"] == pytest.approx(6 / 24)
    assert row["ball_speed"] == pytest.approx(0.12)
    assert row["ball_x_end"] == pytest.approx(0.6)
    assert row["ball_left_frame"] == 1.0
    assert math.isnan(row["batter_x"])
    assert row["frames"] == 24
    assert len(features.feature_names()) == len(features.angle_features(frames_with(at)))


def test_empty_windows_and_missing_cameras_are_nan():
    assert np.isnan(features.angle_features([])).all()
    row = features.angle_features(frames_with(lambda i: []))
    names = features.feature_names()
    assert math.isnan(row[names.index("ball_speed")]) and row[names.index("ball_seen")] == 0
    state = features.state_row({"home": np.ones(len(names))})
    assert np.isnan(state[: 2 * len(names)]).all() and (state[2 * len(names) :] == 1).all()
    assert len(features.state_names()) == len(state)
    assert [f.sec for f in features.window(frames_with(lambda i: []), 2.0, 1.0)] == pytest.approx([1.5, 1.667, 1.833, 2.0, 2.167, 2.333, 2.5])


# --- scorer -----------------------------------------------------------------


class Majority:
    """A classifier that always says the commonest class it was taught."""

    def fit(self, x, y):
        self.n = int(max(y)) + 1
        self.top = int(np.bincount(y).argmax())

    def predict_proba(self, x):
        out = np.zeros((len(x), self.n))
        out[:, self.top] = 1.0
        return out


class FirstFeature:
    """A ranker that scores a row by its first feature (the role's count)."""

    def fit(self, x, y, group):
        assert sum(group) == len(x) == len(y)
        self.seen = len(x)

    def predict(self, x):
        return np.nan_to_num(x[:, 0])


def example(moment, rows, pick, action=None, state="set", zone="home"):
    slots = {"v1": "first", "v2": "third", "v3": "home"}
    return scorer.Example(moment, "g", "train", rows, {v: slots[v] for v in rows}, state, zone, action or [pick], pick)


def test_dropout_adds_each_pair_and_moves_the_pick_within_it():
    width = len(features.feature_names())
    three = example("m", {v: np.full(width, i) for i, v in enumerate(["v1", "v2", "v3"])}, "v3", ["v3", "v1"])
    out = scorer.with_dropout([three, example("two", {"v1": np.zeros(width), "v3": np.zeros(width)}, "v1")])
    names = [one.moment_id for one in out]
    assert names == ["m", "two", "m~v1+v2", "m~v1+v3", "m~v2+v3"]
    assert out[2].pick == "v1" and out[4].pick == "v3"
    nothing = example("n", {v: np.zeros(width) for v in ["v1", "v2", "v3"]}, "v3", ["v3"])
    assert [one.moment_id for one in scorer.with_dropout([nothing])] == ["n", "n~v1+v3", "n~v2+v3"]


def test_the_scorer_trains_and_scores_every_present_angle():
    width = len(features.feature_names())
    data = [example(f"m{i}", {"v1": np.full(width, 1.0), "v3": np.full(width, 3.0)}, "v3") for i in range(4)]
    model = scorer.train(data, Majority, FirstFeature)
    assert model.state_seen == ["set"] and model.zone_seen == ["home"]
    assert model.action.seen == 8
    scores = model.scores(data[0])
    assert set(scores) == {"v1", "v3"} and scores["v3"] > scores["v1"]
    states, zones = model.situation_one(data[0])
    assert scorer.STATES[int(states.argmax())] == "set" and scorer.ZONES[int(zones.argmax())] == "home"
    assert scorer.relevance(example("x", {}, "v1", ["v3", "v2"]), "v3") == 2
    assert scorer.relevance(example("x", {}, "v1", ["v3", "v2"]), "v2") == 1
    assert scorer.relevance(example("x", {}, "v1", ["v3"]), "v2") == 0


# --- policy -----------------------------------------------------------------

SLOTS = {"F": "first", "T": "third", "H": "home"}


def step(sec, state, zone="unknown", **scores):
    return policy.Step(int(sec * 1000), state, zone, scores or {"F": 0.2, "T": 0.1, "H": 0.3})


def test_pitcher_and_catcher_means_home_when_the_game_has_it():
    assert policy.wanted(step(0, "set", F=0.9, T=0.1, H=0.2), SLOTS, None) == ("H", "pitcherCatcher")
    assert policy.wanted(step(0, "pitch", F=0.9, T=0.1), {"F": "first", "T": "third"}, None) == ("F", "pitcherCatcher")


def test_a_ball_to_right_field_goes_to_the_third_base_camera_across_the_diamond():
    assert policy.wanted(step(0, "inPlay", "outfieldR", F=0.2, T=0.1, H=0.9), SLOTS, "H") == ("T", "ballZone")
    assert policy.wanted(step(0, "inPlay", "outfieldL", F=0.2, H=0.9), {"F": "first", "H": "home"}, "H") == ("F", "ballZone")
    assert policy.wanted(step(0, "inPlay", "home", F=0.9, H=0.2), {"F": "first", "H": "home"}, "F") == ("H", "ballZone")
    assert policy.wanted(step(0, "inPlay", "unknown", F=0.2, T=0.8, H=0.1), SLOTS, "H") == ("T", "ballZone")
    assert policy.wanted(step(0, "playAtBase", F=0.2, T=0.8, H=0.1), SLOTS, "H") == ("T", "runnerAtBase")


def test_hold_keeps_the_angle_unless_another_clearly_leads():
    assert policy.wanted(step(0, "between", F=0.3, T=0.1, H=0.4), SLOTS, "F") == ("F", "hold")
    assert policy.wanted(step(0, "between", F=0.3, T=0.1, H=0.5), SLOTS, "F") == ("H", "hold")
    assert policy.wanted(step(0, "dead", F=0.3, T=0.1, H=0.5), SLOTS, None) == ("H", "hold")


def test_cuts_last_two_and_a_half_seconds_and_never_cut_straight_back():
    series = [
        step(0, "set", F=0.1, T=0.1, H=0.5),
        step(1, "inPlay", "outfieldR"),  # too soon after the first cut
        step(3, "inPlay", "outfieldR"),  # cut to third, across the diamond
        step(5, "set", F=0.1, T=0.1, H=0.5),  # back to home within 4 s of leaving it? left at 3, so no
        step(7.5, "set", F=0.1, T=0.1, H=0.5),  # now allowed
        step(8, "inPlay", "outfieldL"),  # too soon
        step(10.5, "inPlay", "outfieldL"),
    ]
    cuts = policy.direct(series, SLOTS)
    assert [(c.wall_ms, c.video_id, c.rule) for c in cuts] == [
        (0, "H", "pitcherCatcher"),
        (3000, "T", "ballZone"),
        (7500, "H", "pitcherCatcher"),
        (10500, "F", "ballZone"),
    ]
    assert policy.on_air_at(cuts, 2999) == "H" and policy.on_air_at(cuts, 3000) == "T" and policy.on_air_at(cuts, -1) is None
    assert 0 <= cuts[1].confidence <= 1
    assert policy.confidence(policy.Step(0, "set", "home", {"H": 1.0}), "H") == 1.0


# --- timeline file ----------------------------------------------------------


def test_the_timeline_is_json_lines_with_readable_utc_times():
    angles = [{"videoId": "vid_1", "slot": "first"}, {"videoId": "vid_2", "slot": "home"}]
    start = timing.start_ms({"startAt": START})
    head = timeline_file.header("gam_1", "t1", "run1", start, angles)
    cuts = [policy.Cut(start + 250, "vid_2", "pitcherCatcher", 0.8), policy.Cut(start + 4000, "vid_1", "ballZone", 0.6)]
    text = timeline_file.render(head, cuts)
    lines = text.split("\n")
    assert lines[-1] == "" and len(lines) == 4
    assert json.loads(lines[0])["angles"] == [{"videoId": "vid_1", "role": "first"}, {"videoId": "vid_2", "role": "home"}]
    assert json.loads(lines[1]) == {"type": "cut", "at": "2026-05-19T23:43:46.250Z", "videoId": "vid_2", "rule": "pitcherCatcher", "confidence": 0.8}
    assert json.loads(lines[0])["createdAt"] == "2026-05-19T23:43:46.000Z"
    assert timeline_file.check(text) == []


def test_the_timeline_check_names_every_break():
    head = json.dumps({"type": "timeline", "v": 1, "angles": [{"videoId": "a"}]})
    bad = "\n".join(
        [
            head,
            "nope",
            json.dumps({"type": "other"}),
            json.dumps({"type": "cut", "at": "2026-05-19 23:43:46", "videoId": "a"}),
            json.dumps({"type": "cut", "at": "2026-05-19T23:43:50.000Z", "videoId": "b"}),
            json.dumps({"type": "cut", "at": "2026-05-19T23:43:49.000Z", "videoId": "a"}),
            json.dumps({"type": "cut", "at": "2026-05-19T23:43:51.000Z", "videoId": "a"}),
        ]
    ) + "\n"
    assert timeline_file.check(bad) == [
        "line 2 is not JSON",
        "line 3 is not a cut",
        "line 4: at '2026-05-19 23:43:46' is not YYYY-MM-DDTHH:MM:SS.mmmZ",
        "line 5: b is not one of the header's angles",
        "line 6 is not after the cut before it",
        "line 7 is within 2.5 s of the cut before it",
    ]
    # A last line still being written is not read, and is reported.
    good = head + "\n" + json.dumps({"type": "cut", "at": "2026-05-19T23:43:46.000Z", "videoId": "a"}) + "\n"
    assert timeline_file.check(good) == []
    assert timeline_file.check(good + '{"type": "cut", "at"') == ["the last line has no newline"]
    assert timeline_file.check("") == ["the last line has no newline", "no header"]
    assert timeline_file.check("{\n") == ["the header is not JSON"]
    assert timeline_file.check('{"type": "cut"}\n') == ["line 1 is not a v1 timeline header"]


# --- evaluation -------------------------------------------------------------


def test_agreement_visibility_delay_shots_and_flicker():
    cuts = [policy.Cut(0, "H", "pitcherCatcher", 1), policy.Cut(4500, "F", "ballZone", 1), policy.Cut(5500, "H", "hold", 1)]
    gold = [evaluate.GoldMoment(t, pick, action) for t, pick, action in [(0, "H", ("H",)), (2000, "H", ("H", "F")), (4000, "F", ("F",)), (6000, "H", ())]]
    assert evaluate.agreement(cuts, gold) == 0.75
    assert evaluate.action_visible(cuts, gold) == pytest.approx(2 / 3)
    assert evaluate.gold_switches(gold) == [(4000, "F"), (6000, "H")]
    assert evaluate.cut_delay_sec(cuts, gold) == pytest.approx(0)  # +0.5 s and −0.5 s
    assert evaluate.shots_per_minute(cuts, 0, 60000) == 3
    assert evaluate.flicker(cuts) == 0.5
    line = evaluate.report_line("g first+home", cuts, gold)
    assert line["moments"] == 4 and line["agreement"] == 0.75
    assert math.isnan(evaluate.agreement(cuts, [])) and math.isnan(evaluate.action_visible(cuts, gold[3:]))
    assert math.isnan(evaluate.cut_delay_sec([], gold)) and evaluate.flicker(cuts[:1]) == 0
    assert math.isnan(evaluate.shots_per_minute(cuts, 0, 0))
    assert "| case |" in evaluate.markdown([line], "Two angles") and "(no rows)" in evaluate.markdown([], "x")


def test_the_gold_set_becomes_moments_by_game_and_rows_per_camera_set(tmp_path):
    batches, labels = tmp_path / "batches", tmp_path / "labels"
    (batches / "moments-0001").mkdir(parents=True)
    angles = [{"letter": "A", "videoId": "v1", "slot": "first"}, {"letter": "B", "videoId": "v2", "slot": "third"}, {"letter": "C", "videoId": "v3", "slot": "home"}]
    items = [{"id": f"m{i}", "gameId": "g", "wallMs": 2000 * i, "angles": angles} for i in range(4)]
    (batches / "moments-0001" / "batch.json").write_text(json.dumps({"items": items}))
    labels.mkdir()
    (labels / "moments-0001.json").write_text(json.dumps({"labels": [{"id": "m0", "actionAngles": ["C"]}]}))
    gold = runs.gold_moments({"cuts": {"m0": "C", "m1": "C", "m2": "A", "m3": "B"}}, batches, labels)
    assert [(m.wall_ms, m.pick, m.action) for m in gold["g"]] == [(0, "v3", ("v3",)), (2000, "v3", ()), (4000, "v1", ()), (6000, "v2", ())]
    game = {"gameId": "g", "angles": [{"videoId": v, "slot": s} for v, s in [("v1", "first"), ("v2", "third"), ("v3", "home")]]}
    assert runs.pairs_of(game) == [("first", "third", "home"), ("first", "third"), ("first", "home"), ("third", "home")]
    seen = []
    rows = runs.evaluation([game, {"gameId": "other", "angles": []}], gold, lambda g, cams: seen.append(cams) or [policy.Cut(0, "v3", "hold", 1)])
    assert [row["case"] for row in rows] == ["g first+third+home", "g first+third", "g first+home", "g third+home"]
    assert [row["moments"] for row in rows] == [4, 2, 3, 3]
    text = runs.evaluation_markdown(rows, {"yolo": {"map50": 0.7, "map50_95": 0.4}})
    assert "**yolo**: mAP50 0.7" in text and "## Three angles" in text and "## Two angles" in text


# --- directing a game -------------------------------------------------------


class FixedScorer:
    def situation_one(self, example):
        states = np.zeros(len(scorer.STATES))
        states[scorer.STATES.index("set")] = 1
        zones = np.zeros(len(scorer.ZONES))
        zones[scorer.ZONES.index("home")] = 1
        return states, zones

    def scores(self, example):
        return {video: float(row[0]) if not math.isnan(row[0]) else 0.0 for video, row in example.rows.items()}


def test_direct_steps_through_the_overlap_and_cuts_by_the_rules():
    angles = [
        {"videoId": "v1", "slot": "first", "startAt": START, "syncOffsetSec": 0, "durationSec": 20},
        {"videoId": "v3", "slot": "home", "startAt": START, "syncOffsetSec": 2, "durationSec": 22},
    ]
    game = {"gameId": "g", "angles": angles}
    seen = {"v1": frames_with(lambda i: [det(0)], seconds=20), "v3": frames_with(lambda i: [det(0), det(0)], seconds=22)}
    found = direct.steps(game, seen, FixedScorer())
    assert found[0].wall_ms == timing.start_ms(angles[0]) + 2000
    assert found[1].wall_ms - found[0].wall_ms == direct.STEP_MS
    assert {s.state for s in found} == {"set"}
    cuts = direct.direct_game(game, seen, FixedScorer())
    assert [c.video_id for c in cuts] == ["v3"]
    only = direct.direct_game(game, seen, FixedScorer(), ["first"])
    assert [c.video_id for c in only] == ["v1"]
    assert direct.steps({"gameId": "x", "angles": [angles[0], {**angles[1], "syncOffsetSec": -500}]}, seen, FixedScorer()) == []


# --- frames -----------------------------------------------------------------


class CountingDetector:
    def __init__(self):
        self.batches = []

    def detect_batch(self, images):
        self.batches.append(len(images))
        return [[det(0)] for _ in images]


def test_raw_video_becomes_timed_detected_frames_in_batches():
    blank = bytes(frames.FRAME_BYTES)
    lit = bytes([8]) * frames.FRAME_BYTES
    images = list(frames.split_frames(iter([blank + lit[: 100], lit[100:] + blank])))
    assert len(images) == 3
    detector = CountingDetector()
    out = frames.detect(iter(images * 10), detector, 5.0, batch=24)
    assert detector.batches == [24, 6]
    assert out[0].sec == 5.0 and out[6].sec == 6.0
    assert out[0].motion == 0 and out[1].motion == 8.0
    assert list(frames.split_frames(blank))[0].shape == (720, 1280, 3)
    command = frames.decode_command(Path("a.mp4"), 1.0, 4.0)
    assert command[command.index("-ss") + 1] == "1.000" and "-re" not in command
    assert frames.decode_command(Path("a.mp4"), -1.0, realtime=True)[6:9] == ["-re", "-ss", "0.000"]


# --- training glue ----------------------------------------------------------


def test_examples_rows_and_the_row_cache(tmp_path):
    manifest = {"games": [{"gameId": "g", "angles": [{"videoId": "v1", "slot": "first", "startAt": START, "syncOffsetSec": 1, "durationSec": 9}]}]}
    path = tmp_path / "moments.jsonl"
    moment = {"id": "m", "gameId": "g", "split": "train", "wallMs": timing.start_ms({"startAt": START}) + 3000,
              "angles": ["v1", "gone"], "state": "set", "ballZone": "home", "actionAngles": ["v1"], "pick": "v1"}  # fmt: skip
    path.write_text(json.dumps(moment) + "\n\n")
    asked = []
    rows_for = train.cached_rows(lambda angle, at: asked.append(at) or np.array([at]), tmp_path / "cache")
    out = train.examples(train.moments_of(path), manifest, rows_for)
    assert asked == [4.0] and list(out[0].rows) == ["v1"] and out[0].slots == {"v1": "first"}
    assert train.warm(train.moments_of(path), manifest, rows_for) == 1 and asked == [4.0]
    detector_rows = train.detector_rows(CountingDetector(), lambda p, at, d: frames_with(lambda i: [det(0)]), tmp_path)
    assert detector_rows(manifest["games"][0]["angles"][0], 2.0)[0] == 1.0


# --- benchmark --------------------------------------------------------------


def test_the_benchmark_answer_keeps_thirty_percent_headroom():
    def result(n, ok):
        return bench.StepResult(n, 720, tuple([720 if ok else 600] * n), 50, 40, 9000)

    results = [result(2, True), result(4, True), result(6, True), result(8, True), result(10, False)]
    assert bench.answer(results) == 6  # 8 kept up, and 1.3 × 6 rounds up to 8
    assert bench.answer([result(2, False)]) == 0
    assert "| 10 | no | 5.00 | 50 | 40 | 9000 |" in bench.table(results)


def test_the_new_commands_parse():
    args = cli.parser().parse_args(["bench", "--streams", "2,4", "--run", "r2"])
    assert args.run_fn is cli._bench and args.streams == "2,4" and args.run == "r2"
    assert cli.parser().parse_args(["train-detector", "--model", "rfdetr"]).model == "rfdetr"
    assert cli._engine("r2").endswith("models/r2/yolo/weights/best.engine")


def test_feature_rows_carry_the_ball_path(tmp_path):
    path = {"startSec": 10.0, "endSec": 10.5, "speed": 960.0, "direction": 0.0, "exit": "right", "frame": [1920, 1080], "points": [[600, 1900, 540]]}
    (tmp_path / "vid_1.jsonl").write_text(json.dumps(path) + "\n")
    frames = [Frame(sec=9.0 + i / 6, detections=(), motion=0.0) for i in range(13)]
    rows_for = train.detector_rows(None, lambda *_: frames, tmp_path, paths_dir=tmp_path)  # type: ignore[arg-type]
    row = dict(zip(features.feature_names(), rows_for({"videoId": "vid_1"}, 10.0).tolist()))
    assert row["pathSeen"] == 1.0 and row["pathExit_right"] == 1.0 and abs(row["pathSpeed"] - 0.5) < 1e-6
    without = dict(zip(features.feature_names(), train.detector_rows(None, lambda *_: frames, tmp_path)({"videoId": "vid_1"}, 10.0).tolist()))  # type: ignore[arg-type]
    assert without["pathSeen"] == 0.0
    assert np.isnan(features.angle_features([])).all()
