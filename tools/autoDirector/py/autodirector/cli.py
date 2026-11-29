"""``uv run autodirector <command>`` on a GPU Droplet."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Callable, Sequence

from . import export, fetch, pipeline

KEY_FILE = Path("/root/.spaces-read")
MANIFEST = fetch.MOUNT / "manifest.json"


def _fetch(args: argparse.Namespace) -> int:  # pragma: no cover - needs the Space
    manifest = json.loads(Path(args.manifest).read_text())
    splits = set(args.split) if args.split else None
    log = lambda line: print(line, flush=True)  # noqa: E731
    counts = fetch.fetch_all(fetch.SpaceStore(Path(args.key_file)), manifest, splits=splits, log=log)
    print(json.dumps({"fetch": counts}), flush=True)
    return 1 if counts["failed"] else 0


def _manifest(args: argparse.Namespace) -> dict:
    return json.loads(Path(args.manifest).read_text())


def _sample(args: argparse.Namespace) -> int:  # pragma: no cover - runs ffmpeg on the corpus
    from .media import grey_keyframes

    if args.games:
        print(json.dumps({"sample": pipeline.run_add_games(_manifest(args), args.games.split(","), grey_keyframes, Path(args.work))}))
        return 0
    print(json.dumps({"sample": pipeline.run_sample(_manifest(args), grey_keyframes)}))
    return 0


def _prelabel(args: argparse.Namespace) -> int:  # pragma: no cover - needs the GPU
    from .media import save_frame
    from .prelabel import YoloDetector

    print(json.dumps({"prelabel": pipeline.run_prelabel(_manifest(args), YoloDetector(), save_frame)}))
    return 0


def _pack(args: argparse.Namespace) -> int:
    games = args.games.split(",") if args.games else None
    print(json.dumps({"pack": pipeline.run_pack(_manifest(args), Path(args.work), games)}))
    return 0


def _export(args: argparse.Namespace) -> int:
    work, labels = Path(args.work), Path(args.labels)
    detections = json.loads((work / "detections.json").read_text())
    sizes = {frame_id: found["size"] for frame_id, found in detections.items()}
    out = work / "dataset"
    gold_roles = json.loads(Path(args.gold).read_text())["roles"] if args.gold and Path(args.gold).exists() else None
    # Frames of games the manifest no longer lists leave every split; with no manifest, nothing is left out.
    games = {game["gameId"] for game in _manifest(args)["games"]} if Path(args.manifest).exists() else None
    roles = export.export_roles(work / "batches", labels, work / "frames", sizes, out, gold_roles, games)
    moments = export.export_moments(work / "batches", labels, out, games)
    print(json.dumps({"export": {"roles": roles, "moments": moments}}))
    return 0


def _samples(work: Path) -> dict:
    return json.loads((work / "samples.json").read_text())


def _paths(args: argparse.Namespace) -> int:  # pragma: no cover - GPU
    from . import plays

    work = Path(args.work)
    windows = plays.path_windows(_manifest(args), _samples(work)["moments"])
    print(json.dumps({"paths": plays.run_paths(windows, fetch.ANGLES_DIR, work / "paths")}))
    return 0


def _path_pictures(args: argparse.Namespace) -> int:  # pragma: no cover - ffmpeg
    from . import plays

    work, labels = Path(args.work), Path(args.labels)
    gold_cuts = json.loads(Path(args.subset).read_text())["cuts"] if args.subset else []
    chosen = plays.play_moments(_samples(work)["moments"], plays.first_pass(labels), gold_cuts)
    items = plays.run_path_pictures(_manifest(args), chosen, fetch.ANGLES_DIR, work / "paths", work)
    batches = plays.write_play_batches(items, work / "pathpics", work / "batches", args.first)
    print(json.dumps({"pathPictures": len(items), "playBatches": len(batches)}))
    return 0


def _clips(args: argparse.Namespace) -> int:  # pragma: no cover - ffmpeg
    from . import plays

    work = Path(args.work)
    subset = json.loads(Path(args.subset).read_text())
    samples = _samples(work)
    roles = [frame for frame in samples["roles"] if frame["id"] in set(subset["roles"])]
    cuts = [moment for moment in samples["moments"] if moment["id"] in set(subset["cuts"])]
    made = plays.run_clips(_manifest(args), roles, cuts, fetch.ANGLES_DIR, work / "paths", work / "clips")
    print(json.dumps({"clips": made}))
    return 0


def _contact_sheet(args: argparse.Namespace) -> int:
    print(json.dumps({"sheet": str(pipeline.contact_sheet(Path(args.work), Path(args.out)))}))
    return 0


def parser() -> argparse.ArgumentParser:
    top = argparse.ArgumentParser(prog="autodirector")
    commands = top.add_subparsers(dest="command", required=True)
    one = commands.add_parser("fetch", help="download corpus angles onto the volume")
    one.add_argument("manifest", nargs="?", default=str(MANIFEST))
    one.add_argument("--key-file", default=str(KEY_FILE))
    one.add_argument("--split", action="append", choices=["train", "validation", "test"])
    one.set_defaults(run=_fetch)
    for name, run, about in (
        ("sample", _sample, "measure motion and choose role frames and moments"),
        ("prelabel", _prelabel, "cut frames, find boxes, draw overlays and composites"),
        ("pack", _pack, "put overlays and composites in batches of forty"),
    ):
        step = commands.add_parser(name, help=about)
        step.add_argument("manifest", nargs="?", default=str(MANIFEST))
        step.add_argument("--work", default=str(pipeline.WORK))
        step.add_argument("--games", help="comma-separated game ids put into an existing corpus: sample and pack only these")
        step.set_defaults(run=run)
    out = commands.add_parser("export", help="labels into the YOLO, COCO and moments datasets")
    out.add_argument("manifest", nargs="?", default=str(MANIFEST))
    out.add_argument("--work", default=str(pipeline.WORK))
    out.add_argument("--labels", required=True)
    out.add_argument("--gold", help="Paul's gold.json; its role answers replace the labeler's on the test frames")
    out.set_defaults(run=_export)
    for name, run, about in (
        ("paths", _paths, "track the ball by motion in windows around every labeled moment"),
        ("path-pictures", _path_pictures, "draw the paths for each play moment and batch them for relabeling"),
        ("clips", _clips, "a short clip per gold-review item"),
    ):
        step = commands.add_parser(name, help=about)
        step.add_argument("manifest", nargs="?", default=str(MANIFEST))
        step.add_argument("--work", default=str(pipeline.WORK))
        step.set_defaults(run=run)
        if name == "path-pictures":
            step.add_argument("--labels", required=True)
            step.add_argument("--subset")
            step.add_argument("--first", type=int, default=1, help="number of the first plays batch (after those already labeled)")
        if name == "clips":
            step.add_argument("--subset", required=True)
    sheet = commands.add_parser("contact-sheet", help="a 4×5 sheet of sample overlays and composites")
    sheet.add_argument("--work", default=str(pipeline.WORK))
    sheet.add_argument("--out", required=True)
    sheet.set_defaults(run=_contact_sheet)
    return top


def main(argv: Sequence[str] | None = None) -> int:
    args = parser().parse_args(argv)
    run: Callable[[argparse.Namespace], int] = args.run
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
