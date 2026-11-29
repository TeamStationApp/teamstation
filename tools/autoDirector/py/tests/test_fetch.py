import json
from pathlib import Path

import pytest

from autodirector import cli, fetch

SECRET = "0123456789abcdef0123456789abcdef"
MP4_PREFIX = f"videos/vid_new-{SECRET}/"
HLS_PREFIX = "videos/vid_old/"


class FakeStore:
    def __init__(self) -> None:
        self.objects = {
            MP4_PREFIX + "master.m3u8": "#EXTM3U\nvideo.m3u8\n",
            MP4_PREFIX + "video.m3u8": "#EXTM3U\n",
            MP4_PREFIX + "video.mp4": "MP4BYTES",
            MP4_PREFIX + "stills/0001.jpg": "jpg",
            HLS_PREFIX + "master.m3u8": "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nindex.m3u8\n",
            HLS_PREFIX + "index.m3u8": (
                '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:6.0,\nseg000000.m4s\n#EXTINF:6.0,\nseg000001.m4s\n'
            ),
            HLS_PREFIX + "init.mp4": "I",
            HLS_PREFIX + "seg000000.m4s": "A",
            HLS_PREFIX + "seg000001.m4s": "B",
        }
        self.downloads: list[str] = []

    def list(self, prefix):
        return [{"Key": key, "ETag": f'"{len(value)}"'} for key, value in self.objects.items() if key.startswith(prefix)]

    def read_text(self, key):
        return self.objects[key]

    def download(self, key, path: Path):
        self.downloads.append(key)
        path.write_text(self.objects[key])


def joined(command):
    """Stands in for ffmpeg: concatenates the playlist's pieces into the output."""
    playlist = Path(command[command.index("-i") + 1])
    pieces = fetch.playlist_entries(playlist.read_text())
    Path(command[-1]).write_text("".join((playlist.parent / one).read_text() for one in pieces))
    return 0


def manifest():
    return {
        "games": [
            {"gameId": "g1", "split": "test", "angles": [{"videoId": "vid_new", "slot": "home", "prefix": MP4_PREFIX}]},
            {"gameId": "g2", "split": "train", "angles": [{"videoId": "vid_old", "slot": "first", "prefix": HLS_PREFIX}]},
        ]
    }


def test_plans_a_single_mp4_and_a_fragmented_angle():
    store = FakeStore()
    mp4 = fetch.plan_angle(store, "vid_new", MP4_PREFIX)
    assert (mp4.kind, mp4.keys) == ("mp4", [MP4_PREFIX + "video.mp4"])
    hls = fetch.plan_angle(store, "vid_old", HLS_PREFIX)
    assert hls.kind == "hls"
    assert hls.keys == [HLS_PREFIX + name for name in ["init.mp4", "seg000000.m4s", "seg000001.m4s"]]
    # Stills sit in a sub-folder and never change the tag.
    assert "stills" not in mp4.tag


def test_fetches_both_layouts_then_skips_them_on_a_rerun(tmp_path):
    store = FakeStore()
    logged: list[str] = []
    do = lambda s, plan, out: fetch.fetch_angle(s, plan, out, run=joined, workers=2, stage=tmp_path / "stage")
    counts = fetch.fetch_all(store, manifest(), root=tmp_path, log=logged.append, fetch=do)
    assert counts == {"fetched": 2, "skipped": 0, "failed": 0}
    assert (tmp_path / "vid_new.mp4").read_text() == "MP4BYTES"
    assert (tmp_path / "vid_old.mp4").read_text() == "IAB"
    assert not (tmp_path / "stage" / "vid_old.pieces").exists()
    assert not list((tmp_path / "stage").glob("*.partial.mp4"))

    store.downloads.clear()
    again = fetch.fetch_all(store, manifest(), root=tmp_path, log=logged.append, fetch=do)
    assert again == {"fetched": 0, "skipped": 2, "failed": 0}
    assert store.downloads == []


def test_refetches_an_angle_whose_objects_changed(tmp_path):
    store = FakeStore()
    do = lambda s, plan, out: fetch.fetch_angle(s, plan, out, run=joined, stage=tmp_path / "stage")
    fetch.fetch_all(store, manifest(), root=tmp_path, log=lambda _: None, fetch=do)
    store.objects[MP4_PREFIX + "video.mp4"] = "NEWER-BYTES"
    counts = fetch.fetch_all(store, manifest(), root=tmp_path, log=lambda _: None, fetch=do)
    assert counts["fetched"] == 1
    assert (tmp_path / "vid_new.mp4").read_text() == "NEWER-BYTES"


def test_limits_to_the_named_splits(tmp_path):
    store = FakeStore()
    counts = fetch.fetch_all(
        store, manifest(), root=tmp_path, splits={"test"}, log=lambda _: None,
        fetch=lambda s, p, o: fetch.fetch_angle(s, p, o, run=joined, stage=tmp_path / "stage"),
    )
    assert counts["fetched"] == 1
    assert [one["videoId"] for one in fetch.angles_of(manifest(), {"train"})] == ["vid_old"]


def test_a_failed_angle_is_counted_and_logged_without_its_secret(tmp_path):
    store = FakeStore()
    del store.objects[MP4_PREFIX + "video.mp4"]
    del store.objects[MP4_PREFIX + "master.m3u8"]
    logged: list[str] = []

    def failing(s, plan, out):
        raise RuntimeError(f"cannot read {MP4_PREFIX}x")

    counts = fetch.fetch_all(store, manifest(), root=tmp_path, log=logged.append, fetch=failing)
    assert counts == {"fetched": 0, "skipped": 0, "failed": 2}
    assert all(SECRET not in line for line in logged)
    # Angles run in parallel, so the two lines can come in either order.
    assert any("neither video.mp4 nor master.m3u8" in line for line in logged)
    assert any("videos/vid_new-0123…/x" in line for line in logged)


def test_a_failed_join_raises(tmp_path):
    store = FakeStore()
    plan = fetch.plan_angle(store, "vid_old", HLS_PREFIX)
    with pytest.raises(RuntimeError, match="ffmpeg could not join vid_old"):
        fetch.fetch_angle(store, plan, tmp_path / "vid_old.mp4", run=lambda command: 1, stage=tmp_path / "stage")


def test_refuses_playlists_that_do_not_add_up():
    store = FakeStore()
    store.objects[HLS_PREFIX + "master.m3u8"] = "#EXTM3U\na.m3u8\nb.m3u8\n"
    with pytest.raises(ValueError, match="expected one variant, found 2"):
        fetch.plan_angle(store, "vid_old", HLS_PREFIX)
    store.objects[HLS_PREFIX + "master.m3u8"] = "#EXTM3U\nindex.m3u8\n"
    store.objects[HLS_PREFIX + "index.m3u8"] = "#EXTM3U\nseg000000.m4s\n"
    with pytest.raises(ValueError, match="lists 1 pieces"):
        fetch.plan_angle(store, "vid_old", HLS_PREFIX)
    store.objects[HLS_PREFIX + "index.m3u8"] = '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\nseg000009.m4s\n'
    with pytest.raises(ValueError, match="1 pieces the Space lacks"):
        fetch.plan_angle(store, "vid_old", HLS_PREFIX)


def test_join_command_copies_without_re_encoding(tmp_path):
    command = fetch.join_command(tmp_path / "local.m3u8", tmp_path / "out.mp4")
    assert command[command.index("-c") + 1] == "copy"
    assert "-allowed_extensions" in command
    assert fetch.local_playlist(["init.mp4", "a.m4s"]).splitlines()[3] == '#EXT-X-MAP:URI="init.mp4"'


def test_without_secrets_cuts_every_secret_path():
    text = f"GET videos/vid_a-{SECRET}/video.mp4 and videos/vid_b-{SECRET}/x"
    assert fetch.without_secrets(text) == "GET videos/vid_a-0123…/video.mp4 and videos/vid_b-0123…/x"


def test_the_command_line_runs_fetch_with_its_defaults(monkeypatch):
    seen = []
    monkeypatch.setattr(cli, "_fetch", lambda args: seen.append(args) or 7)
    assert cli.main(["fetch", "--split", "test", "--split", "validation"]) == 7
    assert seen[0].split == ["test", "validation"]
    assert seen[0].manifest == str(cli.MANIFEST)
    assert seen[0].key_file == str(cli.KEY_FILE)
