import json

from autodirector import cli, gamestate

T0 = "2026-05-19T20:00:00.000Z"
T0_MS = gamestate._ms(T0)


def at(sec):
    """An ISO time ``sec`` seconds after T0, as a tap would be written."""
    from datetime import datetime, timezone

    return datetime.fromtimestamp(T0_MS / 1000 + sec, tz=timezone.utc).isoformat()


def play(index, sec, **fields):
    row = {
        "gameId": "gam_a", "atBatIndex": index, "eventType": "single", "startTime": at(sec), "endTime": None,
        "timeNudgeSec": 0, "inning": 1, "halfInning": "top", "awayScore": 0, "homeScore": 0, "outs": 0,
        "runners": [], "pitches": [],
    }  # fmt: skip
    row.update(fields)
    return row


def pitch(sec, balls, strikes):
    return {"startTime": at(sec), "endTime": None, "balls": balls, "strikes": strikes}


def book(lag=5):
    """Top 1st: single, then three outs; bottom 1st starts with a pitch 150 s later."""
    return {
        "lagSec": lag,
        "plays": [
            play(0, 20, runners=[{"start": None, "end": "1B", "isOut": False}],
                 pitches=[pitch(10, 1, 0), pitch(20, 1, 0)]),
            play(1, 50, eventType="double", awayScore=1, endTime=at(52),
                 runners=[{"start": None, "end": "2B", "isOut": False}, {"start": "1B", "end": "score", "isOut": False}],
                 pitches=[pitch(40, 0, 1), pitch(52, 0, 1)]),
            play(2, 70, eventType="strikeout", outs=1, awayScore=1, pitches=[pitch(70, 0, 3)]),
            play(3, 80, eventType="double_play", outs=3, awayScore=1,
                 runners=[{"start": "2B", "end": None, "isOut": True}], pitches=[pitch(80, 0, 0)]),
            play(4, 260, eventType="walk", halfInning="bottom", awayScore=1, timeNudgeSec=-10,
                 runners=[{"start": None, "end": "1B", "isOut": False}],
                 pitches=[pitch(240, 1, 0), pitch(260, 4, 0)]),
            play(5, 300, eventType="single", halfInning="bottom", startTime=None),
        ],
    }  # fmt: skip


def game(lag=5):
    return gamestate.build_games(book(lag))["gam_a"]


def state(sec, lag=5):
    return gamestate.state_at(game(lag), T0_MS + sec * 1000)


def test_corrects_taps_by_end_time_nudge_and_lag():
    assert gamestate.corrected_ms(at(10), None, 0, 5) == T0_MS + 5000
    assert gamestate.corrected_ms(at(10), at(12), -2, 5) == T0_MS + 5000
    assert gamestate.corrected_ms(None, None, 0, 5) is None
    plays = game().plays
    assert [p.index for p in plays] == [0, 1, 2, 3, 4]  # the untimed play is left out
    assert plays[1].at_ms == T0_MS + 47000  # endTime 52 - lag 5
    assert plays[4].at_ms == T0_MS + 245000  # 260 - nudge 10 - lag 5
    assert plays[4].pitches[0][0] == T0_MS + 225000  # a pitch takes its play's nudge too


def test_runners_move_score_and_go_out():
    assert gamestate.runners_after([], [{"start": None, "end": "1B", "isOut": False}]) == ["1B"]
    assert gamestate.runners_after(["1B"], [{"start": "1B", "end": "score"}, {"start": None, "end": "2B"}]) == ["2B"]
    assert gamestate.runners_after(["2B", "3B"], [{"start": "2B", "end": "3B", "isOut": True}]) == ["3B"]


def test_before_the_first_pitch_is_a_break_and_the_count_follows_the_pitches():
    s = state(0)
    assert s["betweenInnings"] is True and s["lastPlay"] is None and s["nextPitchInSec"] == 5.0
    assert s["lastPitchSecondsAgo"] is None
    s = state(7)
    assert s["betweenInnings"] is False and (s["balls"], s["strikes"]) == (1, 0)
    assert s["lastPitchSecondsAgo"] == 2.0


def test_state_after_plays_has_runners_score_outs_and_last_play():
    s = state(16)
    assert s["runnersOn"] == [1] and s["lastPlay"] == {"type": "single", "secondsAgo": 1}
    assert (s["balls"], s["strikes"]) == (0, 0)
    s = state(48)
    assert s["runnersOn"] == [2] and s["away"] == 1 and s["lastPlay"]["type"] == "double"
    s = state(66)
    assert s["outs"] == 1 and s["inning"] == 1 and s["half"] == "top"


def test_a_third_out_starts_a_break_until_the_next_half_pitches():
    s = state(80)
    assert s["betweenInnings"] is True and s["half"] == "bottom" and s["outs"] == 0 and s["runnersOn"] == []
    assert state(224)["betweenInnings"] is True
    s = state(226)
    assert s["betweenInnings"] is False and (s["balls"], s["strikes"]) == (1, 0)


def test_without_pitch_times_the_break_ends_30_s_before_the_next_play():
    data = book()
    for row in data["plays"]:
        row["pitches"] = []
    g = gamestate.build_games(data)["gam_a"]
    assert g.pitch_times is False
    s = gamestate.state_at(g, T0_MS + 214 * 1000)
    assert s["betweenInnings"] is True and s["balls"] is None and "nextPitchInSec" not in s
    assert gamestate.state_at(g, T0_MS + 216 * 1000)["betweenInnings"] is False
    # Before the first play, the break also ends 30 s ahead of it.
    assert gamestate.state_at(g, T0_MS - 20 * 1000)["betweenInnings"] is True


def test_after_the_last_play_and_outside_the_record():
    data = book()
    data["plays"] = data["plays"][:4]
    g = gamestate.build_games(data)["gam_a"]
    s = gamestate.state_at(g, T0_MS + 90 * 1000)
    assert s["betweenInnings"] is True and s["outs"] == 3 and s["nextPitchInSec"] is None
    assert gamestate.state_at(g, T0_MS + 2000 * 1000) is None
    assert gamestate.state_at(g, T0_MS - 2000 * 1000) is None
    assert gamestate.state_at(gamestate.Game([], []), T0_MS) is None


def test_lag_defaults_and_an_overlay_replaces_pitches():
    data = book()
    data["lagSec"] = None
    assert gamestate.build_games(data)["gam_a"].plays[0].at_ms == T0_MS + 12000
    overlay = {"gam_a": {"0": [pitch(18, 0, 2)]}}
    g = gamestate.build_games(book(), overlay)["gam_a"]
    assert g.plays[0].pitches == [(T0_MS + 13000, 0, 2)]


def test_role_wall_time_comes_from_the_angle_start_and_offset():
    manifest = {"games": [{"gameId": "gam_a", "angles": [{"videoId": "vid_a", "startAt": T0, "syncOffsetSec": 2}]}]}
    starts = gamestate.angle_starts(manifest)
    assert gamestate.role_wall_ms({"id": "r-vid_a-30000", "videoId": "vid_a"}, starts) == T0_MS + 28000
    assert gamestate.role_wall_ms({"id": "r-vid_b-30000", "videoId": "vid_b"}, starts) is None


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data))


def corpus(tmp_path):
    batches = tmp_path / "batches"
    (batches / "frames").mkdir(parents=True)
    for suffix in (".jpg", ".before.jpg", ".after.jpg"):
        (batches / "frames" / f"r-vid_a-30000{suffix}").write_text("jpg")
    (batches / "frames" / "r-vid_a-90000.jpg").write_text("jpg")
    roles = [
        {"id": "r-vid_a-30000", "image": "r-vid_a-30000.jpg", "gameId": "gam_a", "videoId": "vid_a", "slot": "home", "boxes": []},
        {"id": "r-vid_a-90000", "image": "r-vid_a-90000.jpg", "gameId": "gam_a", "videoId": "vid_a", "slot": "home", "boxes": []},
        {"id": "r-vid_x-30000", "image": "r-vid_x-30000.jpg", "gameId": "gam_gone", "videoId": "vid_x", "slot": "home", "boxes": []},
        {"id": "r-vid_c-30000", "image": "r-vid_c-30000.jpg", "gameId": "gam_c", "videoId": "vid_c", "slot": "home", "boxes": []},
    ]  # fmt: skip
    write(batches / "roles-0001" / "batch.json", {"batch": "roles-0001", "kind": "roles", "items": roles})
    write(batches / "roles-0002" / "batch.json", {"batch": "roles-0002", "kind": "roles", "items": [roles[2]]})
    plays = [{"id": "m-gam_a-1", "image": "m-gam_a-1.jpg", "gameId": "gam_a", "wallMs": T0_MS + 48000, "angles": []}]
    write(batches / "plays-0001" / "batch.json", {"batch": "plays-0001", "kind": "plays", "items": plays})
    for item in roles + plays:
        (batches / ("roles-0001" if item["id"].startswith("r-") else "plays-0001") / item["image"]).write_text("jpg")
    (batches / "roles-0002" / "r-vid_x-30000.jpg").write_text("jpg")
    manifest = {"games": [
        {"gameId": "gam_a", "angles": [{"videoId": "vid_a", "startAt": T0, "syncOffsetSec": 0}]},
        {"gameId": "gam_c", "angles": [{"videoId": "vid_c", "startAt": T0, "syncOffsetSec": 0}]},
    ]}  # fmt: skip
    return batches, manifest


def test_enrich_adds_state_and_neighbours_and_leaves_out_dropped_games(tmp_path):
    batches, manifest = corpus(tmp_path)
    out = tmp_path / "m9"
    counts = gamestate.enrich(batches, out, manifest, gamestate.build_games(book()))
    assert counts == {"batches": 2, "items": 4, "leftOutGameDropped": 2, "noScorebook": 1, "clean": 2, "neighbours": 1}
    roles = json.loads((out / "roles-0001" / "batch.json").read_text())["items"]
    assert [item["id"] for item in roles] == ["r-vid_a-30000", "r-vid_a-90000", "r-vid_c-30000"]
    assert roles[0]["clean"] == "../frames/r-vid_a-30000.jpg" and roles[0]["after"] == "../frames/r-vid_a-30000.after.jpg"
    assert roles[0]["game"]["runnersOn"] == [1]
    assert "before" not in roles[1] and roles[1]["game"]["betweenInnings"] is True
    assert roles[2]["game"] is None  # gam_c has no scorebook
    assert not (out / "roles-0002").exists()
    text = (out / "roles-0001" / "batch.json").read_text()
    assert len(text.splitlines()) == 3 + 2  # head, one line per item (3), closing
    assert json.loads(text)["batch"] == "roles-0001"
    assert json.loads(gamestate.batch_json({"batch": "b", "kind": "roles", "items": []})) == {"batch": "b", "kind": "roles", "items": []}
    assert (out / "roles-0001" / "r-vid_a-30000.jpg").is_symlink()
    assert (out / "roles-0001" / "../frames/r-vid_a-30000.before.jpg").read_text() == "jpg"
    plays = json.loads((out / "plays-0001" / "batch.json").read_text())["items"]
    assert plays[0]["game"]["lastPlay"]["type"] == "double" and "clean" not in plays[0]
    # A rerun replaces the links.
    assert gamestate.enrich(batches, out, manifest, gamestate.build_games(book()))["items"] == 4


def test_enrich_command(tmp_path, capsys):
    batches, manifest = corpus(tmp_path)
    write(tmp_path / "manifest.json", manifest)
    write(tmp_path / "book.json", book())
    write(tmp_path / "overlay.json", {"gam_a": {"0": [pitch(18, 0, 2)]}})
    assert cli.main(["enrich", "--batches", str(batches), "--out", str(tmp_path / "m9"),
                     "--manifest", str(tmp_path / "manifest.json"), "--scorebook", str(tmp_path / "book.json"),
                     "--overlay", str(tmp_path / "overlay.json")]) == 0  # fmt: skip
    assert json.loads(capsys.readouterr().out)["enrich"]["items"] == 4
    assert cli.main(["enrich", "--batches", str(batches), "--out", str(tmp_path / "m9b"),
                     "--manifest", str(tmp_path / "manifest.json"), "--scorebook", str(tmp_path / "book.json"),
                     "--kinds", "plays"]) == 0  # fmt: skip
    assert not (tmp_path / "m9b" / "roles-0001").exists() and (tmp_path / "m9b" / "plays-0001").exists()
