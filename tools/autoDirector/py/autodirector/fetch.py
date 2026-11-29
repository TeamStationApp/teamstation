"""Download each corpus angle from the Space onto the Droplet's volume.

An angle is stored one of two ways. A newer one is a single ``video.mp4``
(played through a byte-range ``video.m3u8``), which is downloaded as it is. An
older one is fragmented HLS — ``init.mp4`` and ``seg*.m4s`` listed by
``index.m3u8`` — whose pieces are downloaded and joined into one MP4 with
``ffmpeg -c copy``, so every later step reads one file per angle either way.

Nothing is re-encoded: the angles are already about 1.2 GB an hour, and
keeping them native keeps the ball as large as the camera saw it.

The prefix of a video with a secret is the read capability for its media, so
no message here names one; each angle is named by its video id.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from threading import Lock
from typing import Any, Callable, Iterable, Protocol

MOUNT = Path("/mnt/autodirector-corpus")
# The volume keeps the corpus between Droplets; a Droplet works from a copy on
# its own disk (AUTODIRECTOR_ANGLES), because the network volume answers reads
# in hundreds of milliseconds once anything is writing to it.
ANGLES_DIR = Path(os.environ.get("AUTODIRECTOR_ANGLES", str(MOUNT / "angles")))
STAGE = Path("/root/autodirector-stage")
SECRET_IN_TEXT = re.compile(r"(videos/[^/\s]+?-)([0-9a-f]{4})[0-9a-f]{28}(?=/)")


def without_secrets(text: str) -> str:
    """Text with each secret path cut to its first four characters."""
    return SECRET_IN_TEXT.sub(r"\1\2…", text)


class Store(Protocol):
    """The few S3 calls fetch makes, so tests can stand in for the Space."""

    def list(self, prefix: str) -> list[dict[str, Any]]: ...

    def read_text(self, key: str) -> str: ...

    def download(self, key: str, path: Path) -> None: ...


@dataclass(frozen=True)
class Plan:
    """How one angle is put together from its objects."""

    video_id: str
    kind: str  # "mp4" or "hls"
    keys: list[str]
    tag: str  # changes whenever the source objects change


def playlist_entries(text: str) -> list[str]:
    """The URIs a media playlist lists, in order: its init map, then segments."""
    entries: list[str] = []
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("#EXT-X-MAP:"):
            match = re.search(r'URI="([^"]+)"', line)
            if match is not None:
                entries.append(match.group(1))
        elif line != "" and not line.startswith("#"):
            entries.append(line)
    return entries


def variant_of(master: str) -> str:
    """The one variant a master playlist names (TeamStation writes one)."""
    variants = [entry for entry in playlist_entries(master) if entry.endswith(".m3u8")]
    if len(variants) != 1:
        raise ValueError(f"expected one variant, found {len(variants)}")
    return variants[0]


def plan_angle(store: Store, video_id: str, prefix: str) -> Plan:
    objects = store.list(prefix)
    names = {item["Key"][len(prefix) :]: item for item in objects}
    tag = "|".join(sorted(f"{name}:{item.get('ETag', '')}" for name, item in names.items() if "/" not in name))
    if "video.mp4" in names:
        return Plan(video_id, "mp4", [prefix + "video.mp4"], tag)
    if "master.m3u8" not in names:
        raise ValueError(f"{video_id} has neither video.mp4 nor master.m3u8")
    variant = variant_of(store.read_text(prefix + "master.m3u8"))
    entries = playlist_entries(store.read_text(prefix + variant))
    if len(entries) < 2:
        raise ValueError(f"{video_id}'s playlist lists {len(entries)} pieces")
    missing = [entry for entry in entries if entry not in names]
    if missing:
        raise ValueError(f"{video_id}'s playlist lists {len(missing)} pieces the Space lacks")
    return Plan(video_id, "hls", [prefix + entry for entry in entries], tag)


def join_command(playlist: Path, out: Path) -> list[str]:
    return [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-allowed_extensions",
        "ALL",
        "-i",
        str(playlist),
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        str(out),
    ]


def local_playlist(entries: Iterable[str]) -> str:
    """A playlist over downloaded pieces, init first, as ffmpeg's HLS demuxer reads it."""
    entries = list(entries)
    lines = ["#EXTM3U", "#EXT-X-VERSION:7", "#EXT-X-TARGETDURATION:10", f'#EXT-X-MAP:URI="{entries[0]}"']
    for entry in entries[1:]:
        lines += ["#EXTINF:6.0,", entry]
    lines.append("#EXT-X-ENDLIST")
    return "\n".join(lines) + "\n"


def done_file(out: Path) -> Path:
    return out.with_suffix(".done.json")


def is_done(out: Path, plan: Plan) -> bool:
    marker = done_file(out)
    if not out.exists() or not marker.exists():
        return False
    recorded = json.loads(marker.read_text())
    return recorded.get("tag") == plan.tag and recorded.get("bytes") == out.stat().st_size


def fetch_angle(
    store: Store,
    plan: Plan,
    out: Path,
    run: Callable[[list[str]], int] = lambda command: subprocess.run(command).returncode,
    workers: int = 16,
    stage: Path = STAGE,
) -> str:
    """Puts one angle at ``out``; ``skipped`` when it is already there unchanged.

    Everything is put together on the Droplet's own disk and only the finished
    file is moved onto the volume. The volume is network storage that a few
    hundred small writes at once bring to a standstill; one sequential copy of
    the result is what it is good at.
    """
    if is_done(out, plan):
        return "skipped"
    out.parent.mkdir(parents=True, exist_ok=True)
    stage.mkdir(parents=True, exist_ok=True)
    partial = stage / f"{plan.video_id}.partial.mp4"
    if plan.kind == "mp4":
        store.download(plan.keys[0], partial)
    else:
        pieces = stage / f"{plan.video_id}.pieces"
        pieces.mkdir(exist_ok=True)
        names = [key.rsplit("/", 1)[1] for key in plan.keys]
        with ThreadPoolExecutor(max_workers=workers) as pool:
            list(pool.map(lambda pair: store.download(pair[0], pieces / pair[1]), zip(plan.keys, names)))
        playlist = pieces / "local.m3u8"
        playlist.write_text(local_playlist(names))
        if run(join_command(playlist, partial)) != 0:
            raise RuntimeError(f"ffmpeg could not join {plan.video_id}")
        shutil.rmtree(pieces)
    shutil.move(partial, out)
    done_file(out).write_text(json.dumps({"tag": plan.tag, "bytes": out.stat().st_size}))
    return "fetched"


def angles_of(manifest: dict[str, Any], splits: set[str] | None = None) -> list[dict[str, Any]]:
    return [
        angle
        for game in manifest["games"]
        if splits is None or game["split"] in splits
        for angle in game["angles"]
    ]


def fetch_all(
    store: Store,
    manifest: dict[str, Any],
    root: Path = ANGLES_DIR,
    splits: set[str] | None = None,
    log: Callable[[str], None] = print,
    fetch: Callable[[Store, Plan, Path], str] = fetch_angle,
    angle_workers: int = 4,
) -> dict[str, int]:
    """Several angles at once: the Space serves one object at about 26 MB/s
    however many parts are asked for, so the gain is in parallel objects."""
    counts = {"fetched": 0, "skipped": 0, "failed": 0}
    lock = Lock()

    def one(angle: dict[str, Any]) -> None:
        video_id = angle["videoId"]
        try:
            plan = plan_angle(store, video_id, angle["prefix"])
            result = fetch(store, plan, root / f"{video_id}.mp4")
        except Exception as error:  # one bad angle must not stop the rest
            with lock:
                counts["failed"] += 1
                log(json.dumps({"video": video_id, "failed": without_secrets(str(error))}, ensure_ascii=False))
            return
        with lock:
            counts[result] += 1
            log(json.dumps({"video": video_id, "slot": angle["slot"], result: True}))

    with ThreadPoolExecutor(max_workers=angle_workers) as pool:
        list(pool.map(one, angles_of(manifest, splits)))
    return counts


class SpaceStore:  # pragma: no cover - the real Space; tests use a fake
    def __init__(self, key_file: Path, endpoint: str = "https://sfo3.digitaloceanspaces.com"):
        import boto3
        from boto3.s3.transfer import TransferConfig

        key = json.loads(key_file.read_text())
        self.bucket = key["bucket"]
        self.client = boto3.client(
            "s3",
            endpoint_url=endpoint,
            region_name="sfo3",
            aws_access_key_id=key["accessKey"],
            aws_secret_access_key=key["secretKey"],
        )
        self.transfer = TransferConfig(max_concurrency=16, multipart_chunksize=64 * 1024 * 1024)

    def list(self, prefix: str) -> list[dict[str, Any]]:
        pages = self.client.get_paginator("list_objects_v2").paginate(Bucket=self.bucket, Prefix=prefix)
        return [item for page in pages for item in page.get("Contents", [])]

    def read_text(self, key: str) -> str:
        return self.client.get_object(Bucket=self.bucket, Key=key)["Body"].read().decode()

    def download(self, key: str, path: Path) -> None:
        self.client.download_file(self.bucket, key, str(path), Config=self.transfer)
