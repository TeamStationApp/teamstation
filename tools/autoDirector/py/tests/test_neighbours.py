import json

import pytest

from autodirector import pipeline


def test_neighbours_cut_either_side_of_each_kept_role_frame_once(tmp_path):
    samples = {
        "roles": [
            {"id": "r-vid_a-10000", "video_id": "vid_a", "game_id": "gam_a", "sec": 10.0},
            {"id": "r-vid_a-200", "video_id": "vid_a", "game_id": "gam_a", "sec": 0.2},
            {"id": "r-vid_x-10000", "video_id": "vid_x", "game_id": "gam_gone", "sec": 10.0},
        ],
        "moments": [],
    }
    (tmp_path / "samples.json").write_text(json.dumps(samples))
    manifest = {"games": [{"gameId": "gam_a", "angles": []}]}
    cuts = []

    def fake_save(path, sec, out, width):
        cuts.append((path.name, round(sec, 2), out.name, width))
        out.write_text("jpg")

    counts = pipeline.run_neighbours(manifest, fake_save, work=tmp_path)
    assert counts == {"frames": 2, "written": 3, "atStart": 1}
    assert sorted(cuts) == [
        ("vid_a.mp4", 0.7, "r-vid_a-200.after.jpg", 1920),
        ("vid_a.mp4", 9.5, "r-vid_a-10000.before.jpg", 1920),
        ("vid_a.mp4", 10.5, "r-vid_a-10000.after.jpg", 1920),
    ]
    again = pipeline.run_neighbours(manifest, lambda *a: pytest.fail("re-cut"), work=tmp_path)
    assert again["written"] == 0
