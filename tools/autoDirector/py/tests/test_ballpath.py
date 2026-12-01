import pytest
import math

import numpy as np

from autodirector import ballpath
from autodirector.ballpath import Blob, Track

W, H = 320, 180


def flight(frames=24, start=(20.0, 150.0), velocity=(9.0, -8.0), gravity=0.6):
    """A 3×3 ball flying a parabola over a still, slightly noisy field, plus a jittering patch."""
    rng = np.random.default_rng(7)
    out, truth = [], []
    for t in range(frames):
        frame = np.full((H, W), 90, dtype=np.uint8) + rng.integers(0, 4, (H, W), dtype=np.uint8)
        x = start[0] + velocity[0] * t
        y = start[1] + velocity[1] * t + 0.5 * gravity * t * t
        r, c = int(round(y)), int(round(x))
        frame[r - 1 : r + 2, c - 1 : c + 2] = 240
        # Something that flickers in place: moving pixels, but never a moving path.
        if t % 2:
            frame[20:24, 280:284] = 200
        out.append(frame)
        truth.append((x, y))
    return out, truth


def test_a_ball_in_flight_is_one_kept_path_and_a_flicker_is_none():
    frames, truth = flight()
    tracks = ballpath.track_frames(frames)
    assert len(tracks) == 1
    track = tracks[0]
    assert len(track.frames) >= 20
    x, y = track.points[0]
    tx, ty = truth[track.frames[0]]
    assert math.hypot(x - tx, y - ty) < 1.5
    assert ballpath.residual(track) < 1.0


def test_blobs_group_8_connected_pixels_and_give_up_on_a_moving_frame():
    points = np.array([[10, 10], [11, 11], [11, 12], [40, 40]])
    found = sorted(ballpath.blobs(points), key=lambda blob: blob.x)
    assert [(blob.area, blob.width, blob.height) for blob in found] == [(3, 3, 2), (1, 1, 1)]
    assert ballpath.blobs(np.zeros((0, 2), dtype=int)) == []
    assert ballpath.blobs(np.zeros((ballpath.MAX_POINTS + 1, 2), dtype=int)) == []


def test_a_doubled_frame_video_still_tracks_the_ball_at_its_true_times():
    # Some 720p uploads store every frame twice; three-frame differencing then sees no motion at all.
    frames, truth = flight()
    doubled = [frame for frame in frames for _ in (0, 1)]
    tracks = ballpath.track_frames(doubled)
    assert len(tracks) == 1
    track = tracks[0]
    assert all(index % 2 == 0 for index in track.frames)  # the first of each pair, in the doubled video's own frame numbers
    x, y = track.points[0]
    tx, ty = truth[track.frames[0] // 2]
    assert math.hypot(x - tx, y - ty) < 1.5
    assert ballpath.repeats(doubled[0], doubled[1]) and not ballpath.repeats(doubled[1], doubled[2])
    # One entry per frame, in order, so frame numbers (and times) never drift; repeats and the two ends get none.
    streamed = list(ballpath.frame_candidates(doubled))
    assert len(streamed) == len(doubled)
    assert streamed[0] == [] and streamed[1] == [] and streamed[-1] == [] and streamed[2] != []


def test_opencv_blobs_match_the_python_grouping(monkeypatch):
    cv2 = pytest.importorskip("cv2")
    assert cv2 is not None
    rng = np.random.default_rng(7)
    points = np.unique(rng.integers(100, 400, size=(3000, 2)), axis=0)
    key = lambda blob: (blob.x, blob.y)
    fast = sorted(ballpath.blobs(points), key=key)
    monkeypatch.setitem(__import__("sys").modules, "cv2", None)  # the pure-Python grouping
    slow = sorted(ballpath.blobs(points), key=key)
    assert [(b.area, b.width, b.height) for b in fast] == [(b.area, b.width, b.height) for b in slow]
    assert all(abs(f.x - s.x) < 1e-6 and abs(f.y - s.y) < 1e-6 for f, s in zip(fast, slow))


def test_link_drops_retired_tracks_that_are_not_worth_keeping():
    # A one-frame blip at frame 0 retires long before the end; a track still alive at the end is returned either way.
    per_frame = [[(5.0, 5.0)]] + [[] for _ in range(10)] + [[(50.0, 50.0)]]
    assert len(ballpath.link(per_frame)) == 2
    kept = ballpath.link(per_frame, worth=lambda track: len(track.frames) > 1)
    assert [track.points[0] for track in kept] == [(50.0, 50.0)]


def test_link_gives_a_contested_candidate_to_the_nearer_track():
    # Two tracks heading for the same point in frame 2; the nearer prediction takes it, the other starts nothing new.
    tracks = ballpath.link([[(0.0, 0.0), (20.0, 0.0)], [(5.0, 0.0), (15.5, 0.0)], [(10.2, 0.0)]], gate=10.0)
    owners = [track for track in tracks if 2 in track.frames]
    assert len(owners) == 1 and owners[0].points[0] == (0.0, 0.0)  # predicted 10.0, against 11.0


def test_candidates_are_ball_sized_and_roughly_round():
    found = [
        Blob(1, 1, 9, 3, 3),  # a ball
        Blob(2, 2, 2, 1, 2),  # too small
        Blob(3, 3, 400, 20, 20),  # a person
        Blob(4, 4, 30, 30, 1),  # a line
        Blob(5, 5, 24, 9, 3),  # a blurred ball, 3:1
    ]
    assert ballpath.candidates(found) == [(1, 1), (5, 5)]


def test_link_bridges_short_gaps_and_retires_lost_tracks():
    per_frame = [[(10.0 * t, 50.0)] for t in range(6)] + [[]] * 3 + [[(90.0, 50.0)]] + [[]] * 6 + [[(500.0, 5.0)]]
    tracks = ballpath.link(per_frame)
    long = max(tracks, key=lambda track: len(track.frames))
    assert long.frames == [0, 1, 2, 3, 4, 5, 9]
    assert any(track.frames == [16] for track in tracks)
    assert Track([0], [(1.0, 1.0)]).speed() == 0.0
    assert Track([3], [(4.0, 5.0)]).predict(9) == (4.0, 5.0)


def test_keep_needs_length_speed_and_a_smooth_curve():
    smooth = Track(list(range(10)), [(5.0 * t, 100 - 2.0 * t) for t in range(10)])
    assert ballpath.keep(smooth)
    assert not ballpath.keep(Track(list(range(5)), smooth.points[:5]))
    assert not ballpath.keep(Track(list(range(10)), [(50 + 0.1 * t, 50.0) for t in range(10)]))
    zigzag = Track(list(range(10)), [(5.0 * t, 100 + (12 if t % 2 else -12)) for t in range(10)])
    assert not ballpath.keep(zigzag)


def test_exit_sides_and_the_json_line():
    heading = lambda points: Track(list(range(len(points))), points)  # noqa: E731
    assert ballpath.exit_side(heading([(40.0, 90.0), (10.0, 90.0)]), W, H) == "left"
    assert ballpath.exit_side(heading([(280.0, 90.0), (310.0, 90.0)]), W, H) == "right"
    assert ballpath.exit_side(heading([(100.0, 40.0), (100.0, 10.0)]), W, H) == "top"
    assert ballpath.exit_side(heading([(100.0, 140.0), (100.0, 170.0)]), W, H) == "bottom"
    assert ballpath.exit_side(heading([(100.0, 90.0), (110.0, 90.0)]), W, H) is None
    line = ballpath.describe(heading([(0.0, 0.0), (60.0, 0.0), (120.0, 0.0)]), fps=60, width=W, height=H, start_frame=600)
    assert line == {
        "startSec": 10.0, "endSec": 10.033, "speed": 3600.0, "direction": 0.0, "exit": None, "frame": [W, H],
        "points": [[600, 0.0, 0.0], [601, 60.0, 0.0], [602, 120.0, 0.0]],
    }  # fmt: skip


def test_path_features_take_the_strongest_path_in_the_window(tmp_path):
    names = ballpath.path_names()
    assert len(names) == 11
    assert ballpath.path_features([], 10.0).tolist() == [0.0] * 11
    short = {"startSec": 9.0, "endSec": 9.2, "speed": 900.0, "direction": 0.0, "exit": None, "frame": [W, H], "points": [[0, 1, 1]]}
    long = {"startSec": 10.0, "endSec": 11.0, "speed": 320.0, "direction": -90.0, "exit": "top", "frame": [W, H], "points": [[0, 160, 18]]}
    far = {"startSec": 30.0, "endSec": 31.0, "speed": 1.0, "direction": 0.0, "exit": None, "frame": [W, H], "points": [[0, 0, 0]]}
    row = dict(zip(names, ballpath.path_features([short, long, far], 10.0).tolist()))
    assert row["pathSeen"] == 1.0 and row["pathSec"] == 1.0 and row["pathExit_top"] == 1.0
    assert abs(row["pathDirY"] + 1.0) < 1e-6 and abs(row["pathLastX"] - 0.5) < 1e-6
    file = tmp_path / "paths.jsonl"
    assert ballpath.read_paths(file) == []
    file.write_text('{"startSec": 1}\n\n')
    assert ballpath.read_paths(file) == [{"startSec": 1}]


def test_grey_frames_split_a_stream_and_the_decode_command():
    raw = bytes(range(6)) * 3
    frames = list(ballpath.grey_frames(iter([raw[:5], raw[5:]]), width=3, height=2))
    assert len(frames) == 3 and frames[1].shape == (2, 3)
    command = ballpath.grey_command(ballpath.Path("a.mp4"), -1.0, 6.0, 1920, 1080)
    assert command[command.index("-ss") + 1] == "0.000" and command[-3:] == ["-pix_fmt", "gray", "-"]
