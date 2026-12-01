"""``uv run autodirector <command>`` on a GPU Droplet."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Callable, Sequence

from . import export, fetch, gamestate, pipeline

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
    votes_file = Path(args.votes) if args.votes else labels / "votes.json"
    votes = json.loads(votes_file.read_text()) if votes_file.exists() else None
    roles = export.export_roles(work / "batches", labels, work / "frames", sizes, out, gold_roles, games, votes)
    moments = export.export_moments(work / "batches", labels, out, games)
    print(json.dumps({"export": {"roles": roles, "moments": moments}}))
    return 0


def _neighbours(args: argparse.Namespace) -> int:  # pragma: no cover - runs ffmpeg on the corpus
    from .media import save_frame

    print(json.dumps({"neighbours": pipeline.run_neighbours(_manifest(args), save_frame, Path(args.work))}))
    return 0


def _enrich(args: argparse.Namespace) -> int:
    overlay = json.loads(Path(args.overlay).read_text()) if args.overlay else None
    games = gamestate.build_games(json.loads(Path(args.scorebook).read_text()), overlay)
    counts = gamestate.enrich(Path(args.batches), Path(args.out), _manifest(args), games, args.kinds.split(","))
    print(json.dumps({"enrich": counts}))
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


MODELS = pipeline.WORK / "models"
TIMELINES = pipeline.WORK / "timelines"
DEV_SPACE_KEY = Path("/root/.dev-space")


def _train_detector(args: argparse.Namespace) -> int:  # pragma: no cover - GPU training
    from . import train

    out = MODELS / args.run
    dataset = pipeline.WORK / "dataset"
    metrics = train.train_yolo(dataset / "yolo" / "data.yaml", out) if args.model == "yolo" else train.train_rfdetr(dataset / "coco", out)
    (out / f"{args.model}-metrics.json").write_text(json.dumps(metrics, indent=1))
    print(json.dumps({"trained": args.model, **{k: v for k, v in metrics.items() if k != "perClassMap50_95"}}))
    return 0


def _export_trt(args: argparse.Namespace) -> int:  # pragma: no cover - GPU export
    from . import train

    print(json.dumps({"engine": train.export_engine(MODELS / args.run / "yolo" / "weights" / "best.pt")}))
    return 0


def _engine(run: str) -> str:
    return str(MODELS / run / "yolo" / "weights" / "best.engine")


def _frames_for(game: dict, run: str) -> dict:  # pragma: no cover - GPU decode and detection
    import pickle

    from .frames import TunedDetector, whole_frames

    detector = TunedDetector(_engine(run))
    out = {}
    for angle in game["angles"]:
        cache = pipeline.WORK / "frames-cache" / run / f"{angle['videoId']}.pkl"
        cache.parent.mkdir(parents=True, exist_ok=True)
        if not cache.exists():
            cache.write_bytes(pickle.dumps(whole_frames(fetch.ANGLES_DIR / f"{angle['videoId']}.mp4", detector)))
        out[angle["videoId"]] = pickle.loads(cache.read_bytes())
    return out


def _train_scorer(args: argparse.Namespace) -> int:  # pragma: no cover - GPU detection, lightgbm
    from . import scorer, train
    from .frames import TunedDetector, window_frames

    manifest = _manifest(args)
    moments = [m for m in train.moments_of(pipeline.WORK / "dataset" / "moments.jsonl") if m["split"] != "test"]
    rows_for = train.cached_rows(
        train.detector_rows(TunedDetector(_engine(args.run)), window_frames, fetch.ANGLES_DIR, pipeline.WORK / "paths"),
        pipeline.WORK / "rows-cache" / args.run,
    )
    print(json.dumps({"rows": train.warm(moments, manifest, rows_for)}), flush=True)
    examples = train.examples(moments, manifest, rows_for)
    fit = [e for e in examples if e.split == "train"]
    held = [e for e in examples if e.split == "validation"]
    model = scorer.train(scorer.with_dropout(fit), *scorer.lightgbm_makers())
    scorer.save(model, MODELS / args.run / "scorer")
    states = model.situation(scorer.state_matrix(held))[0] if held else None
    accuracy = sum(scorer.STATES[int(p.argmax())] == e.state for p, e in zip(states, held)) / len(held) if held else float("nan")
    picks = sum(max(s := model.scores(e), key=s.get) == e.pick for e in held) / len(held) if held else float("nan")
    result = {"trainExamples": len(fit), "validationStateAccuracy": round(accuracy, 3), "validationPickAgreement": round(picks, 3)}
    (MODELS / args.run / "scorer-metrics.json").write_text(json.dumps(result))
    print(json.dumps(result))
    return 0


def _direct(args: argparse.Namespace) -> int:  # pragma: no cover - GPU
    import time
    import uuid

    from . import scorer, timeline_file
    from .direct import direct_game

    manifest = _manifest(args)
    game = next(g for g in manifest["games"] if g["gameId"] == args.game)
    only = args.only.split(",") if args.only else None
    from . import ballpath, plays

    whole = {angle["videoId"]: [(0.0, float(angle["durationSec"]))] for angle in game["angles"]}
    plays.run_paths(whole, fetch.ANGLES_DIR, pipeline.WORK / "paths-game")
    paths = {video: ballpath.read_paths(pipeline.WORK / "paths-game" / f"{video}.jsonl") for video in whole}
    cuts = direct_game(game, _frames_for(game, args.run), scorer.load(MODELS / args.run / "scorer"), only, paths)
    angles = [a for a in game["angles"] if only is None or a["slot"] in only]
    head = timeline_file.header(game["gameId"], uuid.uuid4().hex[:12], args.run, round(time.time() * 1000), angles)
    text = timeline_file.render(head, cuts)
    errors = timeline_file.check(text)
    if errors:
        raise SystemExit(f"timeline does not check: {errors[:3]}")
    TIMELINES.mkdir(parents=True, exist_ok=True)
    name = game["gameId"] + ("" if only is None else "." + "+".join(only))
    path = TIMELINES / f"{name}.jsonl"
    path.write_text(text)
    if args.upload:
        _upload(path, game["gameId"] if only is None else name, head["timelineId"])
    print(json.dumps({"timeline": str(path), "cuts": len(cuts), "uploaded": bool(args.upload)}))
    return 0


def _upload(path: Path, name: str, timeline_id: str) -> None:  # pragma: no cover - the dev Space
    import boto3

    key = json.loads(DEV_SPACE_KEY.read_text())
    client = boto3.client("s3", endpoint_url=key["endpoint"], region_name=key.get("region", "sfo3"),
                          aws_access_key_id=key["accessKey"], aws_secret_access_key=key["secretKey"])  # fmt: skip
    published = f"autoDirector/timelines/{name}.jsonl"
    try:
        client.copy_object(Bucket=key["bucket"], Key=f"autoDirector/timelines/{name}.{timeline_id}-previous.jsonl",
                           CopySource={"Bucket": key["bucket"], "Key": published})  # fmt: skip
    except client.exceptions.ClientError:
        pass
    client.upload_file(str(path), key["bucket"], published, ExtraArgs={"ContentType": "application/x-ndjson"})
    client.upload_file(str(path), key["bucket"], f"autoDirector/timelines/{name}.{timeline_id}.jsonl", ExtraArgs={"ContentType": "application/x-ndjson"})


def _evaluate(args: argparse.Namespace) -> int:  # pragma: no cover - GPU
    from . import runs, scorer
    from .direct import direct_game

    manifest = _manifest(args)
    gold = runs.gold_moments(json.loads(Path(args.gold).read_text()), pipeline.WORK / "batches", Path(args.labels))
    model = scorer.load(MODELS / args.run / "scorer")
    tests = [g for g in manifest["games"] if g["split"] == "test" and g["gameId"] in gold]
    frames = {g["gameId"]: _frames_for(g, args.run) for g in tests}
    rows = runs.evaluation(tests, gold, lambda game, cameras: direct_game(game, frames[game["gameId"]], model, list(cameras)))
    detector = {}
    for name in ("yolo", "rfdetr"):
        found = MODELS / args.run / f"{name}-metrics.json"
        if found.exists():
            data = json.loads(found.read_text())
            detector[name] = data.get("results", data) if name == "rfdetr" else data
    text = runs.evaluation_markdown(rows, detector)
    (MODELS / args.run / "eval.md").write_text(text)
    print(text)
    return 0


def _bench(args: argparse.Namespace) -> int:  # pragma: no cover - GPU
    from . import bench
    from .frames import TunedDetector

    manifest = _manifest(args)
    paths = [str(fetch.ANGLES_DIR / f"{a['videoId']}.mp4") for g in manifest["games"] if g["split"] == "test" for a in g["angles"]]
    detector = TunedDetector(_engine(args.run), track=False)
    results = []
    for streams in (int(n) for n in args.streams.split(",")):
        result = bench.run_step(paths, streams, detector, args.seconds)
        results.append(result)
        print(json.dumps({"streams": streams, "keptUp": result.kept_up, "slowest": min(result.delivered), "expected": result.expected_frames}), flush=True)
    print(bench.table(results))
    print(json.dumps({"streamsWithHeadroom": bench.answer(results)}))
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
    out.add_argument("--votes", help="the panel's votes.json (default: votes.json in --labels, when there)")
    out.set_defaults(run=_export)
    for name, run, about in (
        ("train-detector", _train_detector, "fine-tune YOLO or RF-DETR on the role labels"),
        ("export-trt", _export_trt, "export the fine-tuned YOLO to TensorRT FP16"),
        ("train-scorer", _train_scorer, "train the state and action models on the moments"),
        ("evaluate", _evaluate, "score the director against Paul's gold set"),
        ("direct", _direct, "direct one game into its timeline"),
        ("bench", _bench, "measure real-time 1080p60 streams per GPU"),
    ):
        step = commands.add_parser(name, help=about)
        step.add_argument("manifest", nargs="?", default=str(MANIFEST))
        step.add_argument("--run", default="run1")
        step.set_defaults(run_fn=run)
        if name == "train-detector":
            step.add_argument("--model", choices=["yolo", "rfdetr"], required=True)
        if name == "evaluate":
            step.add_argument("--gold", required=True)
            step.add_argument("--labels", required=True)
        if name == "direct":
            step.add_argument("--game", required=True)
            step.add_argument("--only")
            step.add_argument("--upload", action="store_true")
        if name == "bench":
            step.add_argument("--streams", default="2,4,6,8,10,12,16,20,24")
            step.add_argument("--seconds", type=int, default=120)
    for name, run, about in (
        ("paths", _paths, "track the ball by motion in windows around every labeled moment"),
        ("path-pictures", _path_pictures, "draw the paths for each play moment and batch them for relabeling"),
        ("clips", _clips, "a short clip per gold-review item"),
        ("neighbours", _neighbours, "frames 0.5 s either side of every role frame, for the panel"),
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
    rich = commands.add_parser("enrich", help="copy batches for the scene-first labelers, with each item's game state")
    rich.add_argument("--batches", required=True)
    rich.add_argument("--out", required=True)
    rich.add_argument("--manifest", required=True)
    rich.add_argument("--scorebook", required=True, help="the file `corpus events` wrote")
    rich.add_argument("--overlay", help="GameChanger pitch times by game and atBatIndex")
    rich.add_argument("--kinds", default="roles,plays", help="which kinds of batch to copy")
    rich.set_defaults(run=_enrich)
    sheet = commands.add_parser("contact-sheet", help="a 4×5 sheet of sample overlays and composites")
    sheet.add_argument("--work", default=str(pipeline.WORK))
    sheet.add_argument("--out", required=True)
    sheet.set_defaults(run=_contact_sheet)
    return top


def main(argv: Sequence[str] | None = None) -> int:
    args = parser().parse_args(argv)
    run: Callable[[argparse.Namespace], int] = getattr(args, "run_fn", None) or args.run
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
