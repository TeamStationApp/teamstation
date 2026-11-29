import math

import numpy as np
import pytest

from autodirector import features, possession
from autodirector.features import Detection, Frame


def det(cls, cx, cy, track=-1, w=0.04, h=0.12, conf=0.9):
    return Detection(cls, conf, cx, cy, w, h, track)


def path(start, end, x_end, y_end, exit=None, width=1920, height=1080):
    return {
        "startSec": start,
        "endSec": end,
        "speed": 900.0,
        "direction": 0.0,
        "exit": exit,
        "frame": [width, height],
        "points": [[0, 10.0, 10.0], [1, x_end * width, y_end * height]],
    }


def frames(at, seconds=6.0, fps=6):
    return [Frame(round(i / fps, 3), tuple(at(i / fps)), 1.0) for i in range(int(seconds * fps))]


def field(sec):
    # The pitcher stands still; the shortstop (track 7) runs right; the catcher squats.
    return [
        det(features.PITCHER, 0.5, 0.45, track=1),
        det(features.CATCHER, 0.5, 0.85, track=2),
        det(features.FIELDER, 0.3 + 0.02 * sec, 0.4, track=7),
        det(possession.CLASSES.index("batter"), 0.45, 0.8, track=3),
    ]


def named(row):
    return dict(zip(possession.possession_names(), row))


def test_a_path_ending_at_a_glove_makes_that_fielder_the_holder_and_follows_their_track():
    found = possession.holder(frames(field), [path(1.0, 2.0, 0.34, 0.42)], 3.0)
    assert isinstance(found, possession.Holder)
    assert found.cls == features.FIELDER
    assert found.cx == pytest.approx(0.36)  # where track 7 is at 3 s, not where it caught
    assert found.since == pytest.approx(1.0)


def test_a_lost_track_falls_back_to_the_nearest_player_of_the_same_role():
    def untracked(sec):
        return [det(features.FIELDER, 0.3 + 0.02 * sec, 0.4), det(features.FIELDER, 0.9, 0.4)]

    found = possession.holder(frames(untracked), [path(1.0, 2.0, 0.34, 0.42)], 3.0)
    assert isinstance(found, possession.Holder) and found.cx == pytest.approx(0.36)
    # With no frame near the moment, the holder stays where they caught.
    late = possession.holder(frames(untracked, seconds=2.5), [path(1.0, 2.0, 0.34, 0.42)], 4.0)
    assert isinstance(late, possession.Holder) and late.cx == pytest.approx(0.34)


def test_a_ball_in_flight_or_lost_has_no_holder():
    shown = frames(field)
    assert possession.holder(shown, [path(1.0, 2.0, 0.34, 0.42)], 1.5) == "inFlight"
    assert possession.holder(shown, [path(1.0, 2.0, 0.99, 0.5, exit="right")], 3.0) is None
    assert possession.holder(shown, [path(1.0, 2.0, 0.8, 0.1)], 3.0) is None  # landed by nobody
    assert possession.holder(frames(field, seconds=0.5), [path(1.0, 2.0, 0.34, 0.42)], 3.0) is None  # no frame at the catch


def test_the_pitcher_holds_between_pitches_and_a_later_path_wins():
    shown = frames(field)
    quiet = possession.holder(shown, [], 2.0)
    assert isinstance(quiet, possession.Holder) and quiet.cls == features.PITCHER and math.isnan(quiet.since)
    assert possession.holder(frames(lambda sec: []), [], 2.0) is None
    # Pitch to the catcher, then the throw back: the catch is followed by the release to the pitcher.
    thrown = [path(0.5, 1.0, 0.5, 0.86), path(2.0, 3.0, 0.5, 0.46)]
    assert possession.holder(shown, thrown, 1.5).cls == features.CATCHER  # type: ignore[union-attr]
    back = possession.holder(shown, thrown, 3.5)
    assert back.cls == features.PITCHER and back.since == pytest.approx(0.5)  # type: ignore[union-attr]


def test_possession_features_and_their_place_in_the_angle_row():
    shown = frames(field)
    held = named(possession.possession_features(shown, [path(1.0, 2.0, 0.34, 0.42)], 3.0))
    assert held["held"] == 1 and held["holder_fielder"] == 1 and held["holder_pitcher"] == 0
    assert held["holderY"] == pytest.approx(0.4) and held["sinceCatch"] == pytest.approx(1.0)
    flying = named(possession.possession_features(shown, [path(1.0, 2.0, 0.34, 0.42)], 1.5))
    assert flying["held"] == 0 and flying["inFlight"] == 1 and math.isnan(flying["holderX"])
    row = dict(zip(features.feature_names(), features.angle_features(shown, paths=[path(1.0, 2.0, 0.34, 0.42)], at_sec=3.0)))
    assert row["holder_fielder"] == 1 and row["pathSeen"] == 1
    assert len(features.feature_names()) == len(features.angle_features(shown))
    assert np.isnan(features.angle_features([])).all()


def test_a_tracking_detector_is_reset_for_each_angle():
    from autodirector import frames as decoded

    class Tracking:
        def __init__(self):
            self.resets = 0

        def reset(self):
            self.resets += 1

        def detect_batch(self, images):
            return [[] for _ in images]

    detector = Tracking()
    image = np.zeros((2, 2, 3), dtype=np.uint8)
    decoded.detect(iter([image, image]), detector, 0.0)
    decoded.detect(iter([image]), detector, 0.0)
    assert detector.resets == 2
