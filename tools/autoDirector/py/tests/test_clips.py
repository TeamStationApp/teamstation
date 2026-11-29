import shutil
import subprocess

import pytest
from PIL import Image

from autodirector import clips


def path(start, end, points):
    return {"startSec": start, "endSec": end, "speed": 1.0, "direction": 0.0, "exit": None, "points": points}


def test_near_paths_overlap_the_moment_longest_first_and_capped():
    paths = [path(9.0, 9.2, [[0, 1, 1]]), path(10.0, 11.0, [[0, 1, 1]]), path(20.0, 21.0, [[0, 1, 1]])]
    near = clips.near_paths(paths, 10.0)
    assert [one["startSec"] for one in near] == [10.0, 9.0]
    many = [path(10.0, 10.0 + i / 100, [[0, 1, 1]]) for i in range(12)]
    assert len(clips.near_paths(many, 10.0)) == clips.MAX_PATHS


def test_path_pictures_number_each_angles_paths_one_angle_per_row():
    frame = Image.new("RGB", (1920, 1080), (40, 90, 40))
    one = path(10.0, 10.3, [[600 + f, 100 + 20 * f, 800 - 10 * f] for f in range(20)])
    picture = clips.path_picture([frame, frame], [[one], []], ["A · first", "B · home"], fps=60)
    assert picture.size == (1280, 2 * (30 + 720))
    # Path 1 is drawn on A (red), on the first row, and nothing is drawn on B, below it.
    assert picture.getpixel((round(100 * 2 / 3), 30 + round(800 * 2 / 3))) == clips.PATH_COLOURS[0]
    assert picture.getpixel((400, 750 + 30 + 300)) == (40, 90, 40)
    three = clips.path_picture([frame] * 3, [[one], [], []], ["A", "B", "C"], fps=60)
    assert three.size == (1280, 3 * 750)
    four = clips.path_picture([frame] * 4, [[], [], [], []], list("ABCD"), fps=60)
    assert four.height <= clips.PICTURE_LONGEST and four.width < 1280
    with pytest.raises(ValueError):
        clips.path_picture([frame], [], ["A"], fps=60)
    overlay = clips.trail_overlay([one], 1920, 1080, 60)
    assert overlay.mode == "RGBA" and overlay.getpixel((0, 0))[3] == 0


def test_clip_commands_cut_scale_trail_and_stack(tmp_path):
    single = clips.clip_command([(tmp_path / "a.mp4", 1.0)], [None], tmp_path / "out.mp4")
    assert single[single.index("-ss") + 1] == "0.000"
    assert single[single.index("-filter_complex") + 1] == "[0:v]fps=30,scale=-2:360[v0];[v0]null[w0];[w0]null[out]"
    both = clips.clip_command([(tmp_path / "a.mp4", 5.0), (tmp_path / "b.mp4", 7.5)], [tmp_path / "o.png", None], tmp_path / "out.mp4")
    graph = both[both.index("-filter_complex") + 1]
    assert "[2:v]scale=-2:360[o0];[v0][o0]overlay=0:0[w0]" in graph and graph.endswith("[w0][w1]hstack=inputs=2[out]")
    assert both.count("-i") == 3 and both[both.index("-ss") + 1] == "3.000"
    with pytest.raises(ValueError):
        clips.clip_command([], [], tmp_path / "out.mp4")


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="needs ffmpeg")
def test_a_clip_really_encodes(tmp_path):
    for name in ("a", "b"):
        subprocess.run(
            ["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=60:duration=4", str(tmp_path / f"{name}.mp4")],
            check=True,
        )
    clips.trail_overlay([path(1.0, 1.2, [[60 + f, 10 + 5 * f, 40] for f in range(10)])], 160, 90, 60).save(tmp_path / "o.png")
    command = clips.clip_command(
        [(tmp_path / "a.mp4", 2.0), (tmp_path / "b.mp4", 2.0)], [tmp_path / "o.png", None], tmp_path / "out.mp4", height=90, encoder="libx264"
    )
    subprocess.run(command, check=True)
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "stream=width,height", "-of", "csv=p=0", str(tmp_path / "out.mp4")],
        check=True, capture_output=True, text=True,
    )  # fmt: skip
    assert probe.stdout.strip() == "320,90"
