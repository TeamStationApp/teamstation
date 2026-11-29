"""``uv run autodirector <command>`` on a GPU Droplet."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Callable, Sequence

from . import fetch

KEY_FILE = Path("/root/.spaces-read")
MANIFEST = fetch.MOUNT / "manifest.json"


def _fetch(args: argparse.Namespace) -> int:  # pragma: no cover - needs the Space
    manifest = json.loads(Path(args.manifest).read_text())
    splits = set(args.split) if args.split else None
    log = lambda line: print(line, flush=True)  # noqa: E731
    counts = fetch.fetch_all(fetch.SpaceStore(Path(args.key_file)), manifest, splits=splits, log=log)
    print(json.dumps({"fetch": counts}), flush=True)
    return 1 if counts["failed"] else 0


def parser() -> argparse.ArgumentParser:
    top = argparse.ArgumentParser(prog="autodirector")
    commands = top.add_subparsers(dest="command", required=True)
    one = commands.add_parser("fetch", help="download corpus angles onto the volume")
    one.add_argument("manifest", nargs="?", default=str(MANIFEST))
    one.add_argument("--key-file", default=str(KEY_FILE))
    one.add_argument("--split", action="append", choices=["train", "validation", "test"])
    one.set_defaults(run=_fetch)
    return top


def main(argv: Sequence[str] | None = None) -> int:
    args = parser().parse_args(argv)
    run: Callable[[argparse.Namespace], int] = args.run
    return run(args)


if __name__ == "__main__":
    sys.exit(main())
