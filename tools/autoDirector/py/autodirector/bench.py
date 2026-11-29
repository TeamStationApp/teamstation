"""How many 1080p60 streams one GPU Droplet can direct in real time.

Each step plays N copies of native test angles at real-time pace
(``ffmpeg -re``) through the same decode and detector path ``direct`` uses,
for ``STEP_SEC`` seconds. A stream kept up when it delivered at least
``KEPT_UP`` of the frames real time would give it. The answer leaves headroom:
the largest N such that 1.3 × N also kept up, so a busy minute or a heavier
game does not push a live game behind.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Sequence

STEP_SEC = 120
KEPT_UP = 0.97
HEADROOM = 1.3


@dataclass(frozen=True)
class StepResult:
    streams: int
    expected_frames: int
    delivered: tuple[int, ...]  # per stream
    gpu_util: float
    decoder_util: float
    memory_mb: float

    @property
    def kept_up(self) -> bool:
        return all(count >= self.expected_frames * KEPT_UP for count in self.delivered)


def answer(results: Sequence[StepResult]) -> int:
    """The largest N whose 1.3 × N (rounded up) was measured and kept up."""
    kept = {result.streams for result in results if result.kept_up}
    best = 0
    for result in results:
        if result.kept_up and any(n >= math.ceil(result.streams * HEADROOM) for n in kept):
            best = max(best, result.streams)
    return best


def table(results: Sequence[StepResult]) -> str:
    lines = ["| streams | kept up | slowest stream fps | GPU % | NVDEC % | memory MB |", "|---|---|---|---|---|---|"]
    for result in results:
        slowest = min(result.delivered) / STEP_SEC if result.delivered else 0.0
        lines.append(
            f"| {result.streams} | {'yes' if result.kept_up else 'no'} | {slowest:.2f} | "
            f"{result.gpu_util:.0f} | {result.decoder_util:.0f} | {result.memory_mb:.0f} |"
        )
    return "\n".join(lines)


def run_step(paths: Sequence[str], streams: int, detector: object, seconds: int = STEP_SEC) -> StepResult:  # pragma: no cover - GPU
    """N real-time decodes feeding one detector, as many angles of live games would."""
    import queue
    import subprocess
    import threading
    import time

    from .features import FPS
    from .frames import FRAME_BYTES, decode_command, split_frames

    pending: "queue.Queue[tuple[int, object]]" = queue.Queue(maxsize=streams * FPS * 4)
    delivered = [0] * streams
    stop = time.monotonic() + seconds
    processes = [
        subprocess.Popen(decode_command(paths[i % len(paths)], start=60.0 * (i // len(paths)), realtime=True), stdout=subprocess.PIPE)
        for i in range(streams)
    ]

    def read(index: int) -> None:
        out = processes[index].stdout
        assert out is not None
        for frame in split_frames(iter(lambda: out.read(FRAME_BYTES), b"")):
            if time.monotonic() > stop:
                break
            pending.put((index, frame))

    def infer() -> None:
        while time.monotonic() < stop or not pending.empty():
            batch = []
            try:
                batch.append(pending.get(timeout=0.5))
                while len(batch) < 24:
                    batch.append(pending.get_nowait())
            except queue.Empty:
                pass
            if batch:
                detector.detect_batch([frame for _, frame in batch])  # type: ignore[attr-defined]
                if time.monotonic() <= stop:
                    for index, _ in batch:
                        delivered[index] += 1

    samples: list[tuple[float, float, float]] = []

    def watch() -> None:
        while time.monotonic() < stop:
            line = subprocess.run(
                ["nvidia-smi", "--query-gpu=utilization.gpu,utilization.decoder,memory.used", "--format=csv,noheader,nounits"],
                capture_output=True, text=True,
            ).stdout.strip()  # fmt: skip
            gpu, dec, mem = (float(v) for v in line.split(","))
            samples.append((gpu, dec, mem))
            time.sleep(2)

    threads = [threading.Thread(target=read, args=(i,), daemon=True) for i in range(streams)]
    threads += [threading.Thread(target=infer, daemon=True), threading.Thread(target=watch, daemon=True)]
    for thread in threads:
        thread.start()
    time.sleep(seconds + 2)
    for process in processes:
        process.kill()
    mean = lambda i: sum(s[i] for s in samples) / len(samples) if samples else 0.0  # noqa: E731
    return StepResult(streams, seconds * FPS, tuple(delivered), mean(0), mean(1), max((s[2] for s in samples), default=0.0))
